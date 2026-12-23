import fs from "node:fs";
import path from "node:path";
import {
  listProviderDefinitions,
  probeWithOverrides,
  redactSecrets,
  type ProviderErrorClass,
  type ProviderId,
  type ProviderProbeResult,
} from "./registry";
import {
  getVaultEntryMeta,
  resolveSecretSource,
  resolveSecretStoreMode,
} from "./secret-vault";

export type CredentialCategory = "llm" | "tools" | "queue";
export type CredentialOrigin = "vault" | "env_file" | "os_env" | "unset";

export type ExternalCredentialId =
  | ProviderId
  | "tavily"
  | "firecrawl"
  | "inngest"
  | "trigger";

export interface CredentialDefinition {
  id: ExternalCredentialId;
  label: string;
  category: CredentialCategory;
  envVar: string;
  baseUrlEnvVar?: string;
  requiresBaseUrlOnly?: boolean;
  consoleUrl?: string;
  defaultBaseUrl?: string;
}

export interface CredentialStatus {
  id: ExternalCredentialId;
  label: string;
  category: CredentialCategory;
  envVar: string;
  baseUrlEnvVar?: string;
  requiresBaseUrlOnly?: boolean;
  consoleUrl?: string;
  configured: boolean;
  keyHint: string | null;
  baseUrlConfigured: boolean;
  baseUrlOrigin: string | null;
  source: "vault" | "env" | "unset";
  origin: CredentialOrigin;
  updatedAt: string | null;
}

const LLM_CONSOLE_URLS: Partial<Record<ProviderId, string>> = {
  openai: "https://platform.openai.com/api-keys",
  anthropic: "https://console.anthropic.com/settings/keys",
  google: "https://aistudio.google.com/app/apikey",
  openrouter: "https://openrouter.ai/keys",
  ollama: "https://ollama.com/download",
};

const NON_LLM_CREDENTIALS: readonly CredentialDefinition[] = [
  {
    id: "tavily",
    label: "Tavily Search",
    category: "tools",
    envVar: "TAVILY_API_KEY",
    consoleUrl: "https://app.tavily.com/home",
  },
  {
    id: "firecrawl",
    label: "Firecrawl Scrape",
    category: "tools",
    envVar: "FIRECRAWL_API_KEY",
    consoleUrl: "https://www.firecrawl.dev/app/api-keys",
  },
  {
    id: "inngest",
    label: "Inngest Queue",
    category: "queue",
    envVar: "INNGEST_EVENT_KEY",
    baseUrlEnvVar: "INNGEST_EVENT_URL",
    consoleUrl: "https://app.inngest.com",
    defaultBaseUrl: "https://inn.gs/e",
  },
  {
    id: "trigger",
    label: "Trigger.dev Queue",
    category: "queue",
    envVar: "TRIGGER_SECRET_KEY",
    baseUrlEnvVar: "TRIGGER_API_URL",
    consoleUrl: "https://cloud.trigger.dev",
    defaultBaseUrl: "https://api.trigger.dev",
  },
];

export function listCredentialDefinitions(): readonly CredentialDefinition[] {
  const llmDefs: CredentialDefinition[] = listProviderDefinitions().map((def) => ({
    id: def.id,
    label: def.label,
    category: "llm",
    envVar: def.envVar,
    baseUrlEnvVar: def.baseUrlEnvVar,
    requiresBaseUrlOnly: def.requiresBaseUrlOnly,
    consoleUrl: LLM_CONSOLE_URLS[def.id],
    defaultBaseUrl: def.defaultBaseUrl,
  }));
  return [...llmDefs, ...NON_LLM_CREDENTIALS];
}

export function getCredentialDefinition(
  id: string,
): CredentialDefinition | undefined {
  return listCredentialDefinitions().find((c) => c.id === id);
}

/**
 * Single allowlist covering 100% of LLM, Tool, and Queue credentials.
 */
export function getAllAllowedEnvVars(): Set<string> {
  const allowed = new Set<string>();
  for (const def of listCredentialDefinitions()) {
    allowed.add(def.envVar);
    if (def.baseUrlEnvVar) {
      allowed.add(def.baseUrlEnvVar);
    }
  }
  return allowed;
}

function maskKeyHint(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function safeOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

function listEnvFileKeys(): Set<string> {
  const keys = new Set<string>();
  const envPath = path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    process.env.NURA_ENV_LOCAL_PATH ?? ".env.local",
  );
  if (!fs.existsSync(envPath)) return keys;
  try {
    const content = fs.readFileSync(envPath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/);
      if (match?.[1]) keys.add(match[1]);
    }
  } catch {
    return keys;
  }
  return keys;
}

export function resolveCredentialOrigin(
  envVar: string,
  envFileKeys?: Set<string>,
): CredentialOrigin {
  const mode = resolveSecretStoreMode();
  if (mode === "vault" && getVaultEntryMeta(envVar).exists) {
    return "vault";
  }
  const raw = process.env[envVar]?.trim();
  if (!raw) return "unset";
  const keys = envFileKeys ?? listEnvFileKeys();
  return keys.has(envVar) ? "env_file" : "os_env";
}

export function listCredentialStatuses(): CredentialStatus[] {
  const envFileKeys = listEnvFileKeys();
  return listCredentialDefinitions().map((def) => {
    const rawKey = process.env[def.envVar]?.trim();
    const rawBaseUrl = def.baseUrlEnvVar
      ? process.env[def.baseUrlEnvVar]?.trim()
      : undefined;
    const configured = def.requiresBaseUrlOnly
      ? Boolean(rawBaseUrl)
      : Boolean(rawKey);
    const targetVar =
      def.requiresBaseUrlOnly && def.baseUrlEnvVar ? def.baseUrlEnvVar : def.envVar;
    const source = def.requiresBaseUrlOnly
      ? rawBaseUrl
        ? resolveSecretSource(def.baseUrlEnvVar!)
        : "unset"
      : resolveSecretSource(def.envVar);
    const origin: CredentialOrigin = configured
      ? def.requiresBaseUrlOnly && !rawBaseUrl
        ? "unset"
        : resolveCredentialOrigin(targetVar, envFileKeys)
      : "unset";
    const vaultMeta = getVaultEntryMeta(targetVar);

    return {
      id: def.id,
      label: def.label,
      category: def.category,
      envVar: def.envVar,
      baseUrlEnvVar: def.baseUrlEnvVar,
      requiresBaseUrlOnly: def.requiresBaseUrlOnly,
      consoleUrl: def.consoleUrl,
      configured,
      keyHint: def.requiresBaseUrlOnly ? null : maskKeyHint(rawKey),
      baseUrlConfigured: Boolean(rawBaseUrl),
      baseUrlOrigin: safeOrigin(rawBaseUrl ?? def.defaultBaseUrl),
      source: source === "vault" ? "vault" : configured ? "env" : "unset",
      origin,
      updatedAt: vaultMeta.updatedAt,
    };
  });
}

function validateProbeBaseUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Unified zero-side-effect dry-run probe across all 10/10 credentials
 * (6 LLM providers + 2 search/scrape tools + 2 background queues).
 * Never mutates `process.env`, `.env.local`, vault, or circuit breakers,
 * and scrubs all draft/env secrets from returned error messages.
 */
export async function probeCredentialWithOverrides(options: {
  credentialId: ExternalCredentialId;
  apiKey?: string | null;
  baseUrl?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<ProviderProbeResult> {
  const def = getCredentialDefinition(options.credentialId);
  const nowIso = new Date().toISOString();
  if (!def) {
    return {
      providerId: options.credentialId as ProviderId,
      status: "unhealthy",
      httpStatus: null,
      latencyMs: null,
      errorClass: "invalid_request",
      errorMessage: `Unknown credential: ${options.credentialId}`,
      checkedAt: nowIso,
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
  }

  if (def.category === "llm") {
    return probeWithOverrides({
      providerId: def.id as ProviderId,
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
  }

  const draftKey = options.apiKey?.trim() ?? "";
  const draftBaseUrl = options.baseUrl?.trim() ?? "";
  const effectiveKey = draftKey || process.env[def.envVar]?.trim() || "";
  const effectiveBaseUrl =
    draftBaseUrl ||
    (def.baseUrlEnvVar ? process.env[def.baseUrlEnvVar]?.trim() : "") ||
    def.defaultBaseUrl ||
    "";
  const extraSecrets = draftKey ? [draftKey] : [];

  if (/[\r\n\0]/.test(draftKey) || /[\r\n\0]/.test(draftBaseUrl)) {
    return {
      providerId: def.id as ProviderId,
      status: "unhealthy",
      httpStatus: null,
      latencyMs: null,
      errorClass: "invalid_request",
      errorMessage: "Input contains invalid control characters.",
      checkedAt: nowIso,
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
  }

  if (!effectiveKey) {
    return {
      providerId: def.id as ProviderId,
      status: "unconfigured",
      httpStatus: null,
      latencyMs: null,
      errorClass: null,
      errorMessage: `Missing ${def.envVar}`,
      checkedAt: nowIso,
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
  }

  let targetUrl = "";
  let method: "GET" | "POST" = "GET";
  let body: string | undefined;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${effectiveKey}`,
    Accept: "application/json",
  };

  if (def.id === "tavily") {
    targetUrl = "https://api.tavily.com/search";
    method = "POST";
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ query: "", max_results: 1 });
  } else if (def.id === "firecrawl") {
    targetUrl = "https://api.firecrawl.dev/v1/team/credit-usage";
  } else if (def.id === "inngest") {
    const base = validateProbeBaseUrl(effectiveBaseUrl);
    if (!base) {
      return {
        providerId: def.id as ProviderId,
        status: "unhealthy",
        httpStatus: null,
        latencyMs: null,
        errorClass: "invalid_url",
        errorMessage: "Base URL must use http:// or https:// scheme.",
        checkedAt: nowIso,
        discoveredModels: [],
        discoverySource: "unavailable",
        cached: false,
      };
    }
    targetUrl = `${base.origin}/health`;
  } else if (def.id === "trigger") {
    const base = validateProbeBaseUrl(effectiveBaseUrl);
    if (!base) {
      return {
        providerId: def.id as ProviderId,
        status: "unhealthy",
        httpStatus: null,
        latencyMs: null,
        errorClass: "invalid_url",
        errorMessage: "Base URL must use http:// or https:// scheme.",
        checkedAt: nowIso,
        discoveredModels: [],
        discoverySource: "unavailable",
        cached: false,
      };
    }
    targetUrl = `${base.origin}/api/v1/runs?page[size]=1`;
  }

  const timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? 5_000, 15_000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  const fetchFn = options.fetchImpl ?? fetch;

  try {
    const res = await fetchFn(targetUrl, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const httpStatus = res.status;

    if (res.ok || (def.id === "tavily" && (httpStatus === 400 || httpStatus === 422))) {
      return {
        providerId: def.id as ProviderId,
        status: "healthy",
        httpStatus,
        latencyMs,
        errorClass: null,
        errorMessage: null,
        checkedAt: new Date().toISOString(),
        discoveredModels: [],
        discoverySource: "unavailable",
        cached: false,
      };
    }

    let errorClass: ProviderErrorClass = "server";
    if (httpStatus === 401 || httpStatus === 403) errorClass = "auth";
    else if (httpStatus === 429) errorClass = "rate_limit";
    else if (httpStatus >= 400 && httpStatus < 500) errorClass = "invalid_request";

    return {
      providerId: def.id as ProviderId,
      status: "unhealthy",
      httpStatus,
      latencyMs,
      errorClass,
      errorMessage: redactSecrets(`HTTP ${httpStatus} from ${def.label}`, extraSecrets),
      checkedAt: new Date().toISOString(),
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const isTimeout =
      err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      providerId: def.id as ProviderId,
      status: "unhealthy",
      httpStatus: null,
      latencyMs,
      errorClass: isTimeout ? "timeout" : "network",
      errorMessage: redactSecrets(rawMsg, extraSecrets).slice(0, 220),
      checkedAt: new Date().toISOString(),
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface LiveResearchReadiness {
  ready: boolean;
  hasLlm: boolean;
  hasSearch: boolean;
  missing: Array<"llm_provider" | "tavily">;
  configuredLlmIds: string[];
  message: string;
}

/**
 * Single source of truth for whether live research can run.
 * Reads from the unified credential registry (vault + .env.local + OS env)
 * and fails closed unless at least one LLM credential is explicitly configured
 * AND Tavily search is configured.
 *
 * NOTE: Providers with `requiresBaseUrlOnly` (e.g. Ollama) only count as
 * configured when the user explicitly set their base URL env var — default
 * localhost URLs must not silently pass readiness checks.
 */
export function checkLiveResearchReadiness(): LiveResearchReadiness {
  const credentials = listCredentialStatuses();
  const configuredLlmIds = credentials
    .filter((c) => {
      if (c.category !== "llm") return false;
      if (c.requiresBaseUrlOnly) {
        return c.baseUrlConfigured && c.origin !== "unset";
      }
      return c.configured && c.origin !== "unset";
    })
    .map((c) => c.id);

  const hasLlm = configuredLlmIds.length > 0;
  const hasSearch = credentials.some(
    (c) => c.id === "tavily" && c.configured && c.origin !== "unset",
  );

  const missing: Array<"llm_provider" | "tavily"> = [];
  if (!hasLlm) missing.push("llm_provider");
  if (!hasSearch) missing.push("tavily");

  const parts: string[] = [];
  if (!hasLlm) {
    parts.push("at least one LLM provider API key (OPENAI/ANTHROPIC/GOOGLE/OPENROUTER/custom base URL)");
  }
  if (!hasSearch) {
    parts.push("TAVILY_API_KEY");
  }

  return {
    ready: hasLlm && hasSearch,
    hasLlm,
    hasSearch,
    missing,
    configuredLlmIds,
    message:
      parts.length === 0
        ? "Live research credentials are configured."
        : `Live research is unavailable because required credentials are missing: ${parts.join(" and ")}.`,
  };
}
