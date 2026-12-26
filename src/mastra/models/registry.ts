import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_POLICY, loadPolicyConfig } from "@/mastra/governance/policy";
import {
  deriveCustomEnvVars,
  findCapabilityOverride,
  loadProviderExtensionsConfig,
  type CustomProviderConfig,
} from "./extensions";
import {
  getPrimaryActiveKey,
  listPublicKeyPoolStatuses,
  parseRawKeyPool,
  type PublicPoolKeyStatus,
} from "./key-pool";
import { validateProviderBaseUrl } from "./ssrf-guard";

export type BuiltinProviderId =
  | "openai"
  | "anthropic"
  | "google"
  | "openrouter"
  | "ollama"
  | "custom";

export type ProviderId = BuiltinProviderId | (string & {});

export type ProviderAuthStyle =
  | "bearer"
  | "x-api-key"
  | "google-query-key"
  | "none";

export type ProbeStatus =
  | "healthy"
  | "degraded"
  | "unhealthy"
  | "unconfigured"
  | "probe_skipped";

export type ProviderErrorClass =
  | "auth"
  | "rate_limit"
  | "timeout"
  | "server"
  | "network"
  | "invalid_request"
  | "invalid_url"
  | "invalid_output";

export type CircuitState = "closed" | "open" | "half_open";

export type MetadataSource = "override" | "live" | "static" | "unknown";

export interface ModelCapabilities {
  structuredOutput: boolean | null;
  toolCalling: boolean | null;
  reasoning: boolean | null;
  vision: boolean | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  source: MetadataSource;
}

export interface ProviderDefinition {
  id: ProviderId;
  label: string;
  envVar: string;
  baseUrlEnvVar?: string;
  defaultBaseUrl: string;
  probePath: string;
  discoveryPath: string;
  authStyle: ProviderAuthStyle;
  local?: boolean;
  allowLocal?: boolean;
  customCompatible?: boolean;
  dynamicCustom?: boolean;
  requiresBaseUrlOnly?: boolean;
  suggestedModels: string[];
}

export interface CircuitBreakerSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  lastErrorClass: ProviderErrorClass | null;
  openedAt: string | null;
  retryAfterMs: number;
}

export interface ProviderProbeResult {
  providerId: ProviderId;
  status: ProbeStatus;
  httpStatus: number | null;
  latencyMs: number | null;
  errorClass: ProviderErrorClass | null;
  errorMessage: string | null;
  checkedAt: string | null;
  discoveredModels: string[];
  discoverySource: "live" | "static" | "unavailable";
  cached: boolean;
}

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  envVar: string;
  keyHint: string | null;
  baseUrlEnvVar?: string;
  baseUrlConfigured: boolean;
  baseUrlOrigin: string | null;
  baseUrlSource: "env" | "default" | "unset";
  configured: boolean;
  local?: boolean;
  allowLocal?: boolean;
  customCompatible?: boolean;
  dynamicCustom?: boolean;
  requiresBaseUrlOnly?: boolean;
  suggestedModels: string[];
  discoveredModels: string[];
  discoverySource: "live" | "static" | "unavailable";
  keyPool?: PublicPoolKeyStatus[];
  probe: ProviderProbeResult;
  circuit: CircuitBreakerSnapshot;
}

/**
 * Single declarative source of truth for all supported LLM providers.
 * Add new OpenAI-compatible providers via `custom` (CUSTOM_LLM_BASE_URL)
 * or extend this list once — routing, probes, discovery, and UI all read from here.
 */
export const PROVIDER_DEFINITIONS: readonly ProviderDefinition[] = [
  {
    id: "openai",
    label: "OpenAI",
    envVar: "OPENAI_API_KEY",
    baseUrlEnvVar: "OPENAI_BASE_URL",
    defaultBaseUrl: "https://api.openai.com/v1",
    probePath: "/models",
    discoveryPath: "/models",
    authStyle: "bearer",
    suggestedModels: ["openai/gpt-6.2-sol", "openai/gpt-6-luna"],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    envVar: "ANTHROPIC_API_KEY",
    baseUrlEnvVar: "ANTHROPIC_BASE_URL",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    probePath: "/models",
    discoveryPath: "/models",
    authStyle: "x-api-key",
    suggestedModels: [
      "anthropic/claude-opus-5-5",
      "anthropic/claude-sonnet-5-5",
      "anthropic/claude-haiku-5-5",
    ],
  },
  {
    id: "google",
    label: "Google Gemini",
    envVar: "GOOGLE_API_KEY",
    baseUrlEnvVar: "GOOGLE_BASE_URL",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    probePath: "/models",
    discoveryPath: "/models",
    authStyle: "google-query-key",
    suggestedModels: [
      "google/gemini-3.8-flash",
      "google/gemini-3.5-flash-lite",
    ],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    envVar: "OPENROUTER_API_KEY",
    baseUrlEnvVar: "OPENROUTER_BASE_URL",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    probePath: "/models",
    discoveryPath: "/models",
    authStyle: "bearer",
    suggestedModels: ["openrouter/auto"],
  },
  {
    id: "ollama",
    label: "Ollama / Local LLM",
    envVar: "OLLAMA_BASE_URL",
    baseUrlEnvVar: "OLLAMA_BASE_URL",
    defaultBaseUrl: "http://127.0.0.1:11434",
    probePath: "/api/tags",
    discoveryPath: "/api/tags",
    authStyle: "none",
    local: true,
    allowLocal: true,
    requiresBaseUrlOnly: true,
    suggestedModels: ["ollama/qwen3:32b", "ollama/llama3.3:70b"],
  },
  {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    envVar: "CUSTOM_LLM_API_KEY",
    baseUrlEnvVar: "CUSTOM_LLM_BASE_URL",
    defaultBaseUrl: "",
    probePath: "/models",
    discoveryPath: "/models",
    authStyle: "bearer",
    allowLocal: true,
    customCompatible: true,
    suggestedModels: ["custom/default"],
  },
] as const;

function customConfigToDefinition(cfg: CustomProviderConfig): ProviderDefinition {
  const derived = deriveCustomEnvVars(cfg.id);
  return {
    id: cfg.id,
    label: cfg.label,
    envVar: cfg.envVar ?? derived.envVar,
    baseUrlEnvVar: cfg.baseUrlEnvVar ?? derived.baseUrlEnvVar,
    defaultBaseUrl: cfg.defaultBaseUrl,
    probePath: cfg.probePath,
    discoveryPath: cfg.discoveryPath,
    authStyle: cfg.authStyle,
    local: cfg.allowLocal || undefined,
    allowLocal: cfg.allowLocal,
    customCompatible: true,
    dynamicCustom: true,
    requiresBaseUrlOnly: cfg.requiresBaseUrlOnly || undefined,
    suggestedModels:
      cfg.suggestedModels.length > 0 ? cfg.suggestedModels : [`${cfg.id}/default`],
  };
}

function getAllProviderDefinitionsMap(): Map<ProviderId, ProviderDefinition> {
  const map = new Map<ProviderId, ProviderDefinition>(
    PROVIDER_DEFINITIONS.map((def) => [def.id, def]),
  );
  const ext = loadProviderExtensionsConfig();
  for (const customCfg of ext.customProviders) {
    if (!map.has(customCfg.id)) {
      map.set(customCfg.id, customConfigToDefinition(customCfg));
    }
  }
  return map;
}

const STATIC_CAPABILITIES: Array<{
  prefix: string;
  capabilities: Omit<ModelCapabilities, "source">;
}> = [
  {
    prefix: "openai/gpt-6.2-sol",
    capabilities: {
      structuredOutput: true,
      toolCalling: true,
      reasoning: true,
      vision: true,
      contextWindow: 256_000,
      maxOutputTokens: 32_768,
    },
  },
  {
    prefix: "openai/gpt-6-luna",
    capabilities: {
      structuredOutput: true,
      toolCalling: true,
      reasoning: false,
      vision: true,
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    },
  },
  {
    prefix: "anthropic/claude-opus",
    capabilities: {
      structuredOutput: true,
      toolCalling: true,
      reasoning: true,
      vision: true,
      contextWindow: 200_000,
      maxOutputTokens: 32_768,
    },
  },
  {
    prefix: "anthropic/claude-sonnet",
    capabilities: {
      structuredOutput: true,
      toolCalling: true,
      reasoning: true,
      vision: true,
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
    },
  },
  {
    prefix: "anthropic/claude-haiku",
    capabilities: {
      structuredOutput: true,
      toolCalling: true,
      reasoning: false,
      vision: true,
      contextWindow: 200_000,
      maxOutputTokens: 8_192,
    },
  },
  {
    prefix: "google/gemini",
    capabilities: {
      structuredOutput: true,
      toolCalling: true,
      reasoning: true,
      vision: true,
      contextWindow: 1_000_000,
      maxOutputTokens: 8_192,
    },
  },
  {
    prefix: "ollama/",
    capabilities: {
      structuredOutput: true,
      toolCalling: true,
      reasoning: null,
      vision: null,
      contextWindow: null,
      maxOutputTokens: null,
    },
  },
];

export const PROBE_CACHE_TTL_MS = DEFAULT_POLICY.resilience.probeCacheTtlMs;
export const PROBE_TIMEOUT_MS = DEFAULT_POLICY.resilience.probeTimeoutMs;
export const CIRCUIT_FAILURE_THRESHOLD = DEFAULT_POLICY.resilience.failureThreshold;
export const CIRCUIT_COOLDOWN_MS = DEFAULT_POLICY.resilience.cooldownMs;
const MAX_DISCOVERED_MODELS = 50;

interface MutableCircuitBreaker {
  state: CircuitState;
  consecutiveFailures: number;
  lastErrorClass: ProviderErrorClass | null;
  openedAtMs: number | null;
}

const probeCache = new Map<
  ProviderId,
  { result: ProviderProbeResult; expiresAtMs: number }
>();

const inFlightProbes = new Map<ProviderId, Promise<ProviderProbeResult>>();

const liveCapabilityCache = new Map<string, ModelCapabilities>();

const circuitBreakers = new Map<ProviderId, MutableCircuitBreaker>();

type ControlPlanePersistenceHooks = {
  onCircuitChange?: (snapshot: {
    providerId: ProviderId;
    state: CircuitState;
    consecutiveFailures: number;
    lastErrorClass: ProviderErrorClass | null;
    openedAtMs: number | null;
  }) => void;
  onProbeResult?: (probe: ProviderProbeResult) => void;
};

let persistenceHooks: ControlPlanePersistenceHooks = {};

export function setProviderControlPlaneHooks(
  hooks: ControlPlanePersistenceHooks,
): void {
  persistenceHooks = hooks;
}

export function hydrateCircuitBreaker(snapshot: {
  providerId: ProviderId;
  state: CircuitState;
  consecutiveFailures: number;
  lastErrorClass: ProviderErrorClass | null;
  openedAtMs: number | null;
}): void {
  circuitBreakers.set(snapshot.providerId, {
    state: snapshot.state,
    consecutiveFailures: snapshot.consecutiveFailures,
    lastErrorClass: snapshot.lastErrorClass,
    openedAtMs: snapshot.openedAtMs,
  });
}

export function hydrateProbeSnapshot(
  probe: ProviderProbeResult,
  cacheTtlMs: number = loadPolicyConfig().policy.resilience.probeCacheTtlMs,
): void {
  const checkedMs = probe.checkedAt ? Date.parse(probe.checkedAt) : NaN;
  const expiresAtMs = Number.isFinite(checkedMs)
    ? checkedMs + cacheTtlMs
    : Date.now() + cacheTtlMs;
  probeCache.set(probe.providerId, { result: probe, expiresAtMs });
}

export function hasEnvValue(envVar: string): boolean {
  return Boolean(process.env[envVar]?.trim());
}

export function getProviderDefinition(id: ProviderId): ProviderDefinition | null {
  return getAllProviderDefinitionsMap().get(id) ?? null;
}

export function listProviderDefinitions(): readonly ProviderDefinition[] {
  return Array.from(getAllProviderDefinitionsMap().values());
}

export function getProviderIdFromModel(model: string): ProviderId | null {
  const prefix = model.split("/")[0]?.trim().toLowerCase();
  if (!prefix) return null;
  return getAllProviderDefinitionsMap().has(prefix) ? prefix : null;
}

export function getProviderBaseUrlInfo(def: ProviderDefinition): {
  baseUrl: string | null;
  origin: string | null;
  source: "env" | "default" | "unset";
  error?: string;
} {
  const envRaw = def.baseUrlEnvVar ? process.env[def.baseUrlEnvVar]?.trim() : "";
  const candidate = envRaw || def.defaultBaseUrl;
  const source: "env" | "default" | "unset" = envRaw
    ? "env"
    : def.defaultBaseUrl
      ? "default"
      : "unset";

  if (!candidate) {
    return { baseUrl: null, origin: null, source: "unset" };
  }

  const checked = validateProviderBaseUrl(candidate, {
    allowLocal: Boolean(def.allowLocal || def.local),
  });
  if (!checked.ok) {
    return { baseUrl: null, origin: null, source, error: checked.error };
  }
  return {
    baseUrl: checked.normalized,
    origin: checked.origin,
    source,
  };
}

export function isProviderConfigured(id: ProviderId): boolean {
  const def = getProviderDefinition(id);
  if (!def) return false;
  if (def.customCompatible) {
    return Boolean(
      (def.baseUrlEnvVar && hasEnvValue(def.baseUrlEnvVar)) ||
        def.defaultBaseUrl.trim(),
    );
  }
  return hasEnvValue(def.envVar);
}

export function getMissingEnvForProvider(id: ProviderId): string | null {
  const def = getProviderDefinition(id);
  if (!def) return null;
  if (def.customCompatible) {
    const hasBaseUrl = Boolean(
      (def.baseUrlEnvVar && hasEnvValue(def.baseUrlEnvVar)) ||
        def.defaultBaseUrl.trim(),
    );
    return !hasBaseUrl && def.baseUrlEnvVar ? def.baseUrlEnvVar : null;
  }
  return hasEnvValue(def.envVar) ? null : def.envVar;
}

export function getMissingEnvForModel(model: string): string | null {
  const provider = getProviderIdFromModel(model);
  if (!provider) return null;
  return getMissingEnvForProvider(provider);
}

export function isModelConfigured(model: string): boolean {
  const provider = getProviderIdFromModel(model);
  if (!provider) return false;
  return isProviderConfigured(provider);
}

/**
 * Strips any configured provider, tool, or queue secret values (plus optional
 * extra draft secrets) and common API key token patterns so logs, probe
 * responses, and error messages never leak raw credentials.
 */
const EXTRA_SECRET_ENV_VARS = [
  "TAVILY_API_KEY",
  "FIRECRAWL_API_KEY",
  "INNGEST_EVENT_KEY",
  "TRIGGER_SECRET_KEY",
] as const;

export function redactSecrets(input: string, extraSecrets?: string[]): string {
  let out = input;
  if (extraSecrets) {
    for (const raw of extraSecrets) {
      const trimmed = raw?.trim();
      if (trimmed && trimmed.length >= 6) {
        out = out.split(trimmed).join("[REDACTED_DRAFT]");
      }
    }
  }
  for (const def of listProviderDefinitions()) {
    if (def.requiresBaseUrlOnly) continue;
    for (const raw of parseRawKeyPool(def.envVar)) {
      if (raw && raw.length >= 6) {
        out = out.split(raw).join(`[REDACTED:${def.envVar}]`);
      }
    }
  }
  for (const envVar of EXTRA_SECRET_ENV_VARS) {
    const raw = process.env[envVar]?.trim();
    if (raw && raw.length >= 6) {
      out = out.split(raw).join(`[REDACTED:${envVar}]`);
    }
  }
  out = out.replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]");
  out = out.replace(
    /\b(sk-[a-z0-9_-]{8,}|glpat-[a-z0-9_-]{16,}|ghp_[a-z0-9]{20,}|AIza[a-z0-9_-]{12,}|tvly-[a-z0-9_-]{8,}|fc-[a-z0-9_-]{8,}|tr_[a-z0-9_-]{8,})\b/gi,
    "[REDACTED_KEY]",
  );
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, "$1[REDACTED_TOKEN]");
  return out;
}

export function getModelCapabilities(model: string): ModelCapabilities {
  const normalized = model.toLowerCase();
  const override = findCapabilityOverride(normalized);
  const live = liveCapabilityCache.get(normalized);
  const match = STATIC_CAPABILITIES.find((entry) =>
    normalized.startsWith(entry.prefix),
  );

  const base: ModelCapabilities = live
    ? { ...live }
    : match
      ? { ...match.capabilities, source: "static" }
      : {
          structuredOutput: null,
          toolCalling: null,
          reasoning: null,
          vision: null,
          contextWindow: null,
          maxOutputTokens: null,
          source: "unknown",
        };

  if (!override) {
    return base;
  }

  return {
    structuredOutput:
      override.structuredOutput !== undefined
        ? override.structuredOutput
        : base.structuredOutput,
    toolCalling:
      override.toolCalling !== undefined ? override.toolCalling : base.toolCalling,
    reasoning:
      override.reasoning !== undefined ? override.reasoning : base.reasoning,
    vision: override.vision !== undefined ? override.vision : base.vision,
    contextWindow:
      override.contextWindow !== undefined
        ? override.contextWindow
        : base.contextWindow,
    maxOutputTokens:
      override.maxOutputTokens !== undefined
        ? override.maxOutputTokens
        : base.maxOutputTokens,
    source: "override",
  };
}

export function getLastProbeLatencyMs(providerId: ProviderId): number | null {
  return probeCache.get(providerId)?.result.latencyMs ?? null;
}

export function setLiveModelCapabilities(
  model: string,
  caps: Partial<Omit<ModelCapabilities, "source">>,
): void {
  const key = model.trim().toLowerCase();
  const existing = getModelCapabilities(key);
  liveCapabilityCache.set(key, {
    structuredOutput: caps.structuredOutput ?? existing.structuredOutput,
    toolCalling: caps.toolCalling ?? existing.toolCalling,
    reasoning: caps.reasoning ?? existing.reasoning,
    vision: caps.vision ?? existing.vision,
    contextWindow: caps.contextWindow ?? existing.contextWindow,
    maxOutputTokens: caps.maxOutputTokens ?? existing.maxOutputTokens,
    source: "live",
  });
}

function getOrCreateBreaker(id: ProviderId): MutableCircuitBreaker {
  let breaker = circuitBreakers.get(id);
  if (!breaker) {
    breaker = {
      state: "closed",
      consecutiveFailures: 0,
      lastErrorClass: null,
      openedAtMs: null,
    };
    circuitBreakers.set(id, breaker);
  }
  return breaker;
}

export function getCircuitBreakerState(
  id: ProviderId,
  nowMs: number = Date.now(),
  cooldownMs: number = loadPolicyConfig().policy.resilience.cooldownMs,
): CircuitBreakerSnapshot {
  const breaker = getOrCreateBreaker(id);
  if (breaker.state === "open" && breaker.openedAtMs !== null) {
    const elapsed = nowMs - breaker.openedAtMs;
    if (elapsed >= cooldownMs) {
      breaker.state = "half_open";
      return {
        state: "half_open",
        consecutiveFailures: breaker.consecutiveFailures,
        lastErrorClass: breaker.lastErrorClass,
        openedAt: new Date(breaker.openedAtMs).toISOString(),
        retryAfterMs: 0,
      };
    }
    return {
      state: "open",
      consecutiveFailures: breaker.consecutiveFailures,
      lastErrorClass: breaker.lastErrorClass,
      openedAt: new Date(breaker.openedAtMs).toISOString(),
      retryAfterMs: Math.max(0, cooldownMs - elapsed),
    };
  }

  return {
    state: breaker.state,
    consecutiveFailures: breaker.consecutiveFailures,
    lastErrorClass: breaker.lastErrorClass,
    openedAt:
      breaker.openedAtMs !== null
        ? new Date(breaker.openedAtMs).toISOString()
        : null,
    retryAfterMs: 0,
  };
}

export function recordProviderSuccess(id: ProviderId): void {
  const breaker = getOrCreateBreaker(id);
  breaker.state = "closed";
  breaker.consecutiveFailures = 0;
  breaker.lastErrorClass = null;
  breaker.openedAtMs = null;
  persistenceHooks.onCircuitChange?.({
    providerId: id,
    state: "closed",
    consecutiveFailures: 0,
    lastErrorClass: null,
    openedAtMs: null,
  });
}

export function recordProviderFailure(
  id: ProviderId,
  errorClass: ProviderErrorClass,
  options?: { nowMs?: number; failureThreshold?: number },
): CircuitBreakerSnapshot {
  const nowMs = options?.nowMs ?? Date.now();
  const threshold =
    options?.failureThreshold ??
    loadPolicyConfig().policy.resilience.failureThreshold;
  const breaker = getOrCreateBreaker(id);

  // Model-level structured output failures must not trip the provider breaker
  // because other models on the same provider may still be healthy.
  if (errorClass === "invalid_output") {
    return getCircuitBreakerState(id, nowMs);
  }

  breaker.consecutiveFailures += 1;
  breaker.lastErrorClass = errorClass;

  // Auth failures open immediately so we never hammer invalid credentials.
  if (errorClass === "auth" || breaker.consecutiveFailures >= threshold) {
    breaker.state = "open";
    breaker.openedAtMs = nowMs;
  }

  persistenceHooks.onCircuitChange?.({
    providerId: id,
    state: breaker.state,
    consecutiveFailures: breaker.consecutiveFailures,
    lastErrorClass: breaker.lastErrorClass,
    openedAtMs: breaker.openedAtMs,
  });

  return getCircuitBreakerState(id, nowMs);
}

export function resetCircuitBreaker(id: ProviderId): CircuitBreakerSnapshot {
  circuitBreakers.delete(id);
  const reset = getCircuitBreakerState(id);
  persistenceHooks.onCircuitChange?.({
    providerId: id,
    state: "closed",
    consecutiveFailures: 0,
    lastErrorClass: null,
    openedAtMs: null,
  });
  return reset;
}

export function resetCircuitBreakers(): void {
  circuitBreakers.clear();
}

export function clearProbeCache(): void {
  probeCache.clear();
  inFlightProbes.clear();
  liveCapabilityCache.clear();
}

const activeModelStore = new AsyncLocalStorage<{
  role: string;
  model: string;
  tier: string;
}>();

export function runWithActiveModel<T>(
  role: string,
  model: string,
  tier: string,
  fn: () => Promise<T>,
): Promise<T> {
  return activeModelStore.run({ role, model, tier }, fn);
}

/**
 * Returns the model pinned for the current async execution context (if running
 * inside `executeWithRoutingChain` for the given role). Safe for parallel agents.
 */
export function getActiveModelOverride(role: string): string | null {
  const ctx = activeModelStore.getStore();
  if (!ctx || ctx.role !== role) return null;
  return ctx.model;
}

function buildDefaultProbeResult(def: ProviderDefinition): ProviderProbeResult {
  if (!isProviderConfigured(def.id)) {
    return {
      providerId: def.id,
      status: "unconfigured",
      httpStatus: null,
      latencyMs: null,
      errorClass: null,
      errorMessage: null,
      checkedAt: null,
      discoveredModels: [],
      discoverySource: "static",
      cached: false,
    };
  }
  return {
    providerId: def.id,
    status: "probe_skipped",
    httpStatus: null,
    latencyMs: null,
    errorClass: null,
    errorMessage: null,
    checkedAt: null,
    discoveredModels: [],
    discoverySource: "static",
    cached: false,
  };
}

function parseDiscoveredModels(providerId: ProviderId, payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const obj = payload as Record<string, unknown>;
  const rawNames: string[] = [];

  if (providerId === "ollama" && Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (item && typeof item === "object") {
        const name = (item as Record<string, unknown>).name;
        if (typeof name === "string" && name.trim()) {
          rawNames.push(`ollama/${name.trim()}`);
        }
      }
    }
  } else if (providerId === "google" && Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (item && typeof item === "object") {
        const name = (item as Record<string, unknown>).name;
        if (typeof name === "string" && name.trim()) {
          rawNames.push(`google/${name.replace(/^models\//, "").trim()}`);
        }
      }
    }
  } else if (Array.isArray(obj.data)) {
    for (const item of obj.data) {
      if (item && typeof item === "object") {
        const id = (item as Record<string, unknown>).id;
        if (typeof id === "string" && id.trim()) {
          const clean = id.trim();
          rawNames.push(clean.includes("/") && providerId === "openrouter"
            ? `${providerId}/${clean}`
            : clean.startsWith(`${providerId}/`)
              ? clean
              : `${providerId}/${clean}`);
        }
      }
    }
  }

  return Array.from(new Set(rawNames)).slice(0, MAX_DISCOVERED_MODELS);
}

function mapHttpStatusToErrorClass(status: number): ProviderErrorClass {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "server";
  return "invalid_request";
}

export async function probeProvider(
  providerId: ProviderId,
  options?: {
    force?: boolean;
    timeoutMs?: number;
    cacheTtlMs?: number;
    fetchImpl?: typeof fetch;
    nowMs?: number;
  },
): Promise<ProviderProbeResult> {
  const def = getProviderDefinition(providerId);
  if (!def) {
    throw new Error(`Unknown provider: ${providerId}`);
  }

  const nowMs = options?.nowMs ?? Date.now();
  const force = options?.force ?? false;
  const resilience = loadPolicyConfig().policy.resilience;
  const cacheTtlMs = options?.cacheTtlMs ?? resilience.probeCacheTtlMs;
  const timeoutMs = options?.timeoutMs ?? resilience.probeTimeoutMs;
  const fetchFn = options?.fetchImpl ?? fetch;

  if (!isProviderConfigured(providerId)) {
    return buildDefaultProbeResult(def);
  }

  if (!force) {
    const cached = probeCache.get(providerId);
    if (cached && cached.expiresAtMs > nowMs) {
      return { ...cached.result, cached: true };
    }
  }

  // Single-flight deduplication: concurrent callers (including half_open probes)
  // share the same in-flight HTTP request instead of causing a probe storm.
  const existingInFlight = inFlightProbes.get(providerId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const urlInfo = getProviderBaseUrlInfo(def);
  if (!urlInfo.baseUrl) {
    const result: ProviderProbeResult = {
      providerId,
      status: "unhealthy",
      httpStatus: null,
      latencyMs: null,
      errorClass: "invalid_url",
      errorMessage:
        urlInfo.error ??
        "Configured base URL is invalid or uses an unsupported scheme.",
      checkedAt: new Date(nowMs).toISOString(),
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
    recordProviderFailure(providerId, "invalid_url", { nowMs });
    probeCache.set(providerId, { result, expiresAtMs: nowMs + cacheTtlMs });
    return result;
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  let url = `${urlInfo.baseUrl}${def.probePath}`;
  const activeKey = def.requiresBaseUrlOnly
    ? null
    : getPrimaryActiveKey(providerId, def.envVar, nowMs);
  const key = activeKey?.rawKey ?? "";

  if (def.authStyle === "bearer" && key) {
    headers.Authorization = `Bearer ${key}`;
  } else if (def.authStyle === "x-api-key" && key) {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (def.authStyle === "google-query-key" && key) {
    const sep = url.includes("?") ? "&" : "?";
    url = `${url}${sep}key=${encodeURIComponent(key)}`;
  }

  const probePromise = (async (): Promise<ProviderProbeResult> => {
    const startedAt = Date.now();
    try {
      const res = await fetchFn(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const checkedAt = new Date().toISOString();

      if (!res.ok) {
        const errorClass = mapHttpStatusToErrorClass(res.status);
        const status: ProbeStatus =
          errorClass === "rate_limit" ? "degraded" : "unhealthy";
        const result: ProviderProbeResult = {
          providerId,
          status,
          httpStatus: res.status,
          latencyMs,
          errorClass,
          errorMessage: redactSecrets(
            `HTTP ${res.status} from ${def.label} probe endpoint`,
          ),
          checkedAt,
          discoveredModels: [],
          discoverySource: "unavailable",
          cached: false,
        };
        if (errorClass === "auth" || errorClass === "server" || errorClass === "timeout") {
          recordProviderFailure(providerId, errorClass, { nowMs });
        }
        probeCache.set(providerId, { result, expiresAtMs: nowMs + cacheTtlMs });
        persistenceHooks.onProbeResult?.(result);
        return result;
      }

      let discoveredModels: string[] = [];
      let discoverySource: "live" | "static" | "unavailable" = "unavailable";
      try {
        const body = (await res.json()) as unknown;
        discoveredModels = parseDiscoveredModels(providerId, body);
        discoverySource = discoveredModels.length > 0 ? "live" : "static";
      } catch {
        discoverySource = "unavailable";
      }

      recordProviderSuccess(providerId);
      const result: ProviderProbeResult = {
        providerId,
        status: "healthy",
        httpStatus: res.status,
        latencyMs,
        errorClass: null,
        errorMessage: null,
        checkedAt,
        discoveredModels,
        discoverySource,
        cached: false,
      };
      probeCache.set(providerId, { result, expiresAtMs: nowMs + cacheTtlMs });
      persistenceHooks.onProbeResult?.(result);
      return result;
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const isTimeout =
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError");
      const errorClass: ProviderErrorClass = isTimeout ? "timeout" : "network";
      const rawMsg = err instanceof Error ? err.message : String(err);
      const result: ProviderProbeResult = {
        providerId,
        status: "unhealthy",
        httpStatus: null,
        latencyMs,
        errorClass,
        errorMessage: redactSecrets(rawMsg).slice(0, 180),
        checkedAt: new Date().toISOString(),
        discoveredModels: [],
        discoverySource: "unavailable",
        cached: false,
      };
      recordProviderFailure(providerId, errorClass, { nowMs });
      probeCache.set(providerId, { result, expiresAtMs: nowMs + cacheTtlMs });
      persistenceHooks.onProbeResult?.(result);
      return result;
    } finally {
      inFlightProbes.delete(providerId);
    }
  })();

  inFlightProbes.set(providerId, probePromise);
  return probePromise;
}

/**
 * In-memory dry-run connection probe using optional draft `apiKey` / `baseUrl`.
 * Never mutates `process.env`, `.env.local`, vault, probe cache, or circuit breakers,
 * and always redacts the draft key from any error message.
 */
export async function probeWithOverrides(options: {
  providerId: ProviderId;
  apiKey?: string | null;
  baseUrl?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ProviderProbeResult> {
  const def = getProviderDefinition(options.providerId);
  if (!def) {
    throw new Error(`Unknown provider: ${options.providerId}`);
  }

  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;
  const firstEnvKey = def.requiresBaseUrlOnly
    ? ""
    : parseRawKeyPool(def.envVar)[0] ?? "";
  const key = def.requiresBaseUrlOnly
    ? ""
    : options.apiKey?.trim() || firstEnvKey;
  const extraSecrets = key ? [key] : undefined;

  const baseUrlOverride = options.baseUrl?.trim();
  let candidateBaseUrl: string | null = null;
  let baseUrlError = "Configured base URL is invalid or uses an unsupported scheme.";
  if (baseUrlOverride) {
    const checked = validateProviderBaseUrl(baseUrlOverride, {
      allowLocal: Boolean(def.allowLocal || def.local),
    });
    if (!checked.ok) {
      return {
        providerId: options.providerId,
        status: "unhealthy",
        httpStatus: null,
        latencyMs: null,
        errorClass: "invalid_url",
        errorMessage: checked.error,
        checkedAt: new Date().toISOString(),
        discoveredModels: [],
        discoverySource: "unavailable",
        cached: false,
      };
    }
    candidateBaseUrl = checked.normalized;
  } else {
    const info = getProviderBaseUrlInfo(def);
    candidateBaseUrl = info.baseUrl;
    if (info.error) baseUrlError = info.error;
  }

  if (!candidateBaseUrl) {
    return {
      providerId: options.providerId,
      status: def.customCompatible ? "unconfigured" : "unhealthy",
      httpStatus: null,
      latencyMs: null,
      errorClass: def.customCompatible ? null : "invalid_url",
      errorMessage: def.customCompatible
        ? "Base URL is required for custom OpenAI-compatible provider."
        : baseUrlError,
      checkedAt: new Date().toISOString(),
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
  }

  if (!def.requiresBaseUrlOnly && !def.customCompatible && !key) {
    return {
      providerId: options.providerId,
      status: "unconfigured",
      httpStatus: null,
      latencyMs: null,
      errorClass: null,
      errorMessage: `Missing ${def.envVar} for ${def.label}.`,
      checkedAt: new Date().toISOString(),
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  let url = `${candidateBaseUrl}${def.probePath}`;
  if (def.authStyle === "bearer" && key) {
    headers.Authorization = `Bearer ${key}`;
  } else if (def.authStyle === "x-api-key" && key) {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (def.authStyle === "google-query-key" && key) {
    const sep = url.includes("?") ? "&" : "?";
    url = `${url}${sep}key=${encodeURIComponent(key)}`;
  }

  const startedAt = Date.now();
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const checkedAt = new Date().toISOString();

    if (!res.ok) {
      const errorClass = mapHttpStatusToErrorClass(res.status);
      const status: ProbeStatus =
        errorClass === "rate_limit" ? "degraded" : "unhealthy";
      return {
        providerId: options.providerId,
        status,
        httpStatus: res.status,
        latencyMs,
        errorClass,
        errorMessage: redactSecrets(
          `HTTP ${res.status} from ${def.label} probe endpoint`,
          extraSecrets,
        ),
        checkedAt,
        discoveredModels: [],
        discoverySource: "unavailable",
        cached: false,
      };
    }

    let discoveredModels: string[] = [];
    let discoverySource: "live" | "static" | "unavailable" = "unavailable";
    try {
      const body = (await res.json()) as unknown;
      discoveredModels = parseDiscoveredModels(options.providerId, body);
      discoverySource = discoveredModels.length > 0 ? "live" : "static";
    } catch {
      discoverySource = "unavailable";
    }

    return {
      providerId: options.providerId,
      status: "healthy",
      httpStatus: res.status,
      latencyMs,
      errorClass: null,
      errorMessage: null,
      checkedAt,
      discoveredModels,
      discoverySource,
      cached: false,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    const errorClass: ProviderErrorClass = isTimeout ? "timeout" : "network";
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      providerId: options.providerId,
      status: "unhealthy",
      httpStatus: null,
      latencyMs,
      errorClass,
      errorMessage: redactSecrets(rawMsg, extraSecrets).slice(0, 180),
      checkedAt: new Date().toISOString(),
      discoveredModels: [],
      discoverySource: "unavailable",
      cached: false,
    };
  }
}

export async function probeAllProviders(options?: {
  force?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<ProviderProbeResult[]> {
  return Promise.all(
    listProviderDefinitions().map((def) => probeProvider(def.id, options)),
  );
}

function maskSecretHint(def: ProviderDefinition): string | null {
  if (def.requiresBaseUrlOnly) return null;
  const first = parseRawKeyPool(def.envVar)[0];
  if (!first) return null;
  if (first.length <= 8) return "••••";
  return `${first.slice(0, 3)}••••${first.slice(-4)}`;
}

export function listProviderStatuses(nowMs: number = Date.now()): ProviderStatus[] {
  return listProviderDefinitions().map((def) => {
    const configured = isProviderConfigured(def.id);
    const baseUrlInfo = getProviderBaseUrlInfo(def);
    const cached = probeCache.get(def.id);
    const probe =
      configured && cached
        ? { ...cached.result, cached: cached.expiresAtMs > nowMs }
        : buildDefaultProbeResult(def);
    const keyPool = def.requiresBaseUrlOnly
      ? []
      : listPublicKeyPoolStatuses(def.id, def.envVar, nowMs);

    return {
      id: def.id,
      label: def.label,
      envVar: def.envVar,
      keyHint: maskSecretHint(def),
      ...(def.baseUrlEnvVar ? { baseUrlEnvVar: def.baseUrlEnvVar } : {}),
      baseUrlConfigured: Boolean(baseUrlInfo.baseUrl),
      baseUrlOrigin: baseUrlInfo.origin,
      baseUrlSource: baseUrlInfo.source,
      configured,
      ...(def.local ? { local: true } : {}),
      ...(def.allowLocal ? { allowLocal: true } : {}),
      ...(def.customCompatible ? { customCompatible: true } : {}),
      ...(def.dynamicCustom ? { dynamicCustom: true } : {}),
      ...(def.requiresBaseUrlOnly ? { requiresBaseUrlOnly: true } : {}),
      suggestedModels: [...def.suggestedModels],
      discoveredModels: probe.discoveredModels,
      discoverySource: probe.discoverySource,
      keyPool,
      probe,
      circuit: getCircuitBreakerState(def.id, nowMs),
    };
  });
}
