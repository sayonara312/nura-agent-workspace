import { listProviderDefinitions, type ProviderId } from "./registry";
import { getVaultEntryMeta, resolveSecretSource } from "./secret-vault";

export type CredentialCategory = "llm" | "tools" | "queue";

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

export function listCredentialStatuses(): CredentialStatus[] {
  return listCredentialDefinitions().map((def) => {
    const rawKey = process.env[def.envVar]?.trim();
    const rawBaseUrl = def.baseUrlEnvVar
      ? process.env[def.baseUrlEnvVar]?.trim()
      : undefined;
    const configured = def.requiresBaseUrlOnly
      ? Boolean(rawBaseUrl || def.defaultBaseUrl)
      : Boolean(rawKey);
    const source = def.requiresBaseUrlOnly
      ? rawBaseUrl
        ? resolveSecretSource(def.baseUrlEnvVar!)
        : "unset"
      : resolveSecretSource(def.envVar);
    const vaultMeta = getVaultEntryMeta(
      def.requiresBaseUrlOnly && def.baseUrlEnvVar ? def.baseUrlEnvVar : def.envVar,
    );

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
      updatedAt: vaultMeta.updatedAt,
    };
  });
}
