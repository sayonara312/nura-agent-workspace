export type AgentRoleKey = "orchestrator" | "researcher" | "critic" | "synthesizer";
export type ModelTier = "fast" | "standard" | "deep";
export type ModelsPageTab = "providers" | "routing" | "thresholds" | "pricing" | "telemetry";
export type CredentialCategory = "llm" | "tools" | "queue";
export type CredentialOrigin = "vault" | "env_file" | "os_env" | "unset";
export type SecretStoreMode = "env" | "vault";

export type ProbeStatus =
  | "healthy"
  | "degraded"
  | "unhealthy"
  | "unconfigured"
  | "probe_skipped";

export type CircuitState = "closed" | "open" | "half_open";

export type ModelCapabilities = {
  structuredOutput: boolean | null;
  toolCalling: boolean | null;
  reasoning: boolean | null;
  vision: boolean | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  source: "live" | "static" | "unknown";
};

export type ProbeResult = {
  providerId?: string;
  status: ProbeStatus;
  httpStatus: number | null;
  latencyMs: number | null;
  errorClass: string | null;
  errorMessage: string | null;
  checkedAt: string | null;
  discoveredModels?: string[];
  discoverySource?: "live" | "static" | "unavailable";
  cached: boolean;
};

export type Provider = {
  id: string;
  label: string;
  envVar: string;
  keyHint: string | null;
  baseUrlEnvVar?: string;
  baseUrlConfigured: boolean;
  baseUrlOrigin: string | null;
  baseUrlSource: "env" | "default" | "unset";
  configured: boolean;
  local?: boolean;
  customCompatible?: boolean;
  requiresBaseUrlOnly?: boolean;
  suggestedModels: string[];
  discoveredModels: string[];
  discoverySource: "live" | "static" | "unavailable";
  probe: ProbeResult;
  circuit: {
    state: CircuitState;
    consecutiveFailures: number;
    lastErrorClass: string | null;
    openedAt: string | null;
    retryAfterMs: number;
  };
};

export type CredentialStatusItem = {
  id: string;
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
  origin?: CredentialOrigin;
  updatedAt: string | null;
};

export type PricingEntry = {
  prefix: string;
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number | null;
  reasoningOutputPer1M: number | null;
  status: "known" | "free_local";
  source: "indicative_catalog" | "local_compute";
  updatedAt: string;
};

export type TierConfig = {
  model: string;
  maxRetries: number;
  fallback: string[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
};

export type RoutingValidationIssue = {
  severity: "error" | "warning";
  role: AgentRoleKey;
  tier: ModelTier;
  model: string;
  code: string;
  message: string;
};

export type RoutingValidationReport = {
  ok: boolean;
  checkedSlots: number;
  errors: RoutingValidationIssue[];
  warnings: RoutingValidationIssue[];
};

export type RoleRouting = {
  defaultTier: ModelTier;
  tiers: Record<ModelTier, TierConfig>;
};

export type Routing = Record<AgentRoleKey, RoleRouting>;

export type Simulation = {
  role: AgentRoleKey;
  defaultTier: ModelTier;
  startTier: ModelTier;
  candidates: Array<{
    tier: ModelTier;
    model: string;
    maxRetries: number;
    source: "primary" | "fallback";
    capabilities?: ModelCapabilities;
  }>;
  skipped: Array<{
    tier: ModelTier;
    model: string;
    reason: "missing_provider_key" | "duplicate" | "circuit_open";
    missingEnvVar?: string;
    retryAfterMs?: number;
  }>;
};

export type TelemetryEvent = {
  id: string;
  role: AgentRoleKey;
  model: string | null;
  providerId: string | null;
  startTier: ModelTier;
  finalTier: ModelTier | null;
  attempts: number;
  fallbacksUsed: number;
  latencyMs: number;
  outcome: "ok" | "exhausted" | "no_candidates";
  errorClass: string | null;
  skippedCount: number;
  timestamp: string;
};

export type UsageSummary = {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  totalEntries: number;
};

export type ModelsApiPayload = {
  secretStoreMode?: SecretStoreMode;
  providers: Provider[];
  credentials?: CredentialStatusItem[];
  pricing?: PricingEntry[];
  routing: Routing;
  routingValidation?: RoutingValidationReport;
  simulations?: Record<AgentRoleKey, Simulation>;
  telemetry?: TelemetryEvent[];
};

export const ROLES: Array<{ key: AgentRoleKey; label: string }> = [
  { key: "orchestrator", label: "Orchestrator" },
  { key: "researcher", label: "Sub-Researcher" },
  { key: "critic", label: "Critic Gate" },
  { key: "synthesizer", label: "Synthesizer" },
];

export const TIERS: ModelTier[] = ["fast", "standard", "deep"];
export const CUSTOM_OPTION_VALUE = "__custom__";

export function getProbeDotClass(status: ProbeStatus, configured: boolean): string {
  if (!configured || status === "unconfigured") return "bg-switch-off";
  if (status === "healthy") return "bg-[#10b981]";
  if (status === "degraded") return "bg-[#f59e0b]";
  if (status === "unhealthy") return "bg-[#ef4444]";
  return "bg-accent";
}

export function getCircuitBadgeClass(state: CircuitState): string {
  if (state === "open") return "bg-danger-soft text-danger-text";
  if (state === "half_open") return "bg-warn-soft text-warn-text";
  return "bg-surface-sidebar text-ink-faint";
}

export function getSourceBadgeClass(source: "vault" | "env" | "unset"): string {
  if (source === "vault") return "bg-accent-soft text-accent";
  if (source === "env") return "bg-surface-sidebar text-ink-muted";
  return "bg-surface-subtle text-ink-faint";
}

export function findPrice(model: string, table: PricingEntry[]) {
  const normalized = model.toLowerCase();
  return table.find((p) => normalized.startsWith(p.prefix)) ?? null;
}

export function formatContextWindow(tokens: number | null | undefined): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(0)}M`;
  return `${Math.round(tokens / 1_000)}k`;
}
