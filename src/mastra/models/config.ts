import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { loadPolicyConfig } from "@/mastra/governance/policy";
import {
  type ProviderStatus,
  getActiveModelOverride,
  getCircuitBreakerState,
  getLastProbeLatencyMs,
  getMissingEnvForModel,
  getModelCapabilities,
  getProviderDefinition,
  getProviderIdFromModel,
  isModelConfigured,
  listProviderStatuses,
  type ModelCapabilities,
} from "./registry";
import { getProviderKeyPool } from "./key-pool";
import { getModelPricing } from "./pricing";

export type { ProviderStatus, ModelCapabilities };
export {
  getMissingEnvForModel,
  getModelCapabilities,
  getProviderIdFromModel,
  isModelConfigured,
  listProviderStatuses,
};

export const AGENT_ROLES = [
  "orchestrator",
  "researcher",
  "critic",
  "synthesizer",
] as const;
export type AgentRoleKey = (typeof AGENT_ROLES)[number];

export const MODEL_TIERS = ["fast", "standard", "deep"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

const modelIdSchema = z
  .string()
  .min(3)
  .max(120)
  .regex(
    /^[a-z0-9_-]+\/.+$/i,
    "Use provider/model format (e.g. anthropic/claude-sonnet-5-5)",
  );

export const tierModelConfigSchema = z.object({
  model: modelIdSchema,
  maxRetries: z.number().int().min(0).max(5).default(2),
  fallback: z.array(modelIdSchema).max(4).default([]),
  temperature: z.number().finite().min(0).max(2).optional(),
  maxTokens: z.number().int().min(64).max(128_000).optional(),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
});

export const roleRoutingSchema = z.object({
  defaultTier: z.enum(MODEL_TIERS).default("standard"),
  tiers: z.object({
    fast: tierModelConfigSchema,
    standard: tierModelConfigSchema,
    deep: tierModelConfigSchema,
  }),
});

export const modelRoutingSchema = z.object({
  orchestrator: roleRoutingSchema,
  researcher: roleRoutingSchema,
  critic: roleRoutingSchema,
  synthesizer: roleRoutingSchema,
});

export type TierModelConfig = z.infer<typeof tierModelConfigSchema>;
export type RoleRoutingConfig = z.infer<typeof roleRoutingSchema>;
export type ModelRoutingConfig = z.infer<typeof modelRoutingSchema>;

// Legacy 2-field schema kept solely for zero-downtime migration.
const legacyRoleModelSchema = z.object({
  primary: modelIdSchema,
  fallback: modelIdSchema.optional().or(z.literal("")),
});

const legacyModelRoutingSchema = z.object({
  orchestrator: legacyRoleModelSchema.optional(),
  researcher: legacyRoleModelSchema.optional(),
  critic: legacyRoleModelSchema.optional(),
  synthesizer: legacyRoleModelSchema.optional(),
});

function getConfigPath(): string {
  return path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    process.env.MODEL_CONFIG_PATH ?? "models.config.json",
  );
}

export function getDefaultModelRouting(): ModelRoutingConfig {
  return {
    orchestrator: {
      defaultTier: "standard",
      tiers: {
        fast: {
          model: "google/gemini-3.8-flash",
          maxRetries: 1,
          fallback: ["anthropic/claude-haiku-5-5"],
        },
        standard: {
          model: process.env.ORCHESTRATOR_MODEL ?? "openai/gpt-6.2-sol",
          maxRetries: 2,
          fallback: ["anthropic/claude-sonnet-5-5"],
        },
        deep: {
          model: "anthropic/claude-opus-5-5",
          maxRetries: 2,
          fallback: ["openai/gpt-6.2-sol"],
        },
      },
    },
    researcher: {
      defaultTier: "fast",
      tiers: {
        fast: {
          model: process.env.RESEARCHER_MODEL ?? "google/gemini-3.8-flash",
          maxRetries: 2,
          fallback: ["anthropic/claude-haiku-5-5", "openai/gpt-6-luna"],
        },
        standard: {
          model: "anthropic/claude-haiku-5-5",
          maxRetries: 2,
          fallback: ["openai/gpt-6-luna"],
        },
        deep: {
          model: "anthropic/claude-sonnet-5-5",
          maxRetries: 2,
          fallback: ["openai/gpt-6.2-sol"],
        },
      },
    },
    critic: {
      defaultTier: "standard",
      tiers: {
        fast: {
          model: "anthropic/claude-haiku-5-5",
          maxRetries: 1,
          fallback: ["openai/gpt-6-luna"],
        },
        standard: {
          model: process.env.CRITIC_MODEL ?? "anthropic/claude-sonnet-5-5",
          maxRetries: 2,
          fallback: ["openai/gpt-6.2-sol"],
        },
        deep: {
          model: "anthropic/claude-opus-5-5",
          maxRetries: 2,
          fallback: ["openai/gpt-6.2-sol"],
        },
      },
    },
    synthesizer: {
      defaultTier: "standard",
      tiers: {
        fast: {
          model: "anthropic/claude-haiku-5-5",
          maxRetries: 1,
          fallback: ["google/gemini-3.8-flash"],
        },
        standard: {
          model: process.env.SYNTHESIZER_MODEL ?? "anthropic/claude-sonnet-5-5",
          maxRetries: 2,
          fallback: ["openai/gpt-6.2-sol"],
        },
        deep: {
          model: "anthropic/claude-opus-5-5",
          maxRetries: 2,
          fallback: ["openai/gpt-6.2-sol"],
        },
      },
    },
  };
}

/**
 * Safely migrates a legacy 2-field config (`{ primary, fallback }`) into the
 * 3-tier schema (`fast` / `standard` / `deep`) without losing user overrides.
 */
export function migrateLegacyRouting(raw: unknown): ModelRoutingConfig {
  const fullParsed = modelRoutingSchema.safeParse(raw);
  if (fullParsed.success) {
    return fullParsed.data;
  }

  const defaults = getDefaultModelRouting();
  const legacyParsed = legacyModelRoutingSchema.safeParse(raw);
  if (!legacyParsed.success) {
    return defaults;
  }

  const merged: ModelRoutingConfig = {
    orchestrator: structuredClone(defaults.orchestrator),
    researcher: structuredClone(defaults.researcher),
    critic: structuredClone(defaults.critic),
    synthesizer: structuredClone(defaults.synthesizer),
  };

  for (const role of AGENT_ROLES) {
    const entry = legacyParsed.data[role];
    if (!entry) continue;
    merged[role].defaultTier = "standard";
    merged[role].tiers.standard = {
      model: entry.primary,
      maxRetries: merged[role].tiers.standard.maxRetries,
      fallback:
        entry.fallback && entry.fallback.trim()
          ? [entry.fallback.trim()]
          : [],
    };
  }

  return merged;
}

/**
 * Loads hot-reloaded model routing from `models.config.json` (no secrets inside),
 * automatically migrating legacy 2-field configs and falling back to env defaults.
 */
export function loadModelRoutingConfig(): {
  source: "file" | "env";
  routing: ModelRoutingConfig;
} {
  const filePath = getConfigPath();
  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      const fullParsed = modelRoutingSchema.safeParse(raw);
      if (fullParsed.success) {
        return { source: "file", routing: fullParsed.data };
      }
      const legacyParsed = legacyModelRoutingSchema.safeParse(raw);
      if (legacyParsed.success) {
        return { source: "file", routing: migrateLegacyRouting(raw) };
      }
      console.warn(
        `[model-routing] Config at ${filePath} did not match 3-tier or legacy schema; falling back to env defaults.`,
      );
    } catch (err) {
      console.warn(
        `[model-routing] Failed to parse config at ${filePath}; falling back to env defaults.`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return { source: "env", routing: getDefaultModelRouting() };
}

export function saveModelRoutingConfig(
  patch: Partial<ModelRoutingConfig>,
): ModelRoutingConfig {
  const current = loadModelRoutingConfig().routing;
  const merged = modelRoutingSchema.parse({
    orchestrator: patch.orchestrator ?? current.orchestrator,
    researcher: patch.researcher ?? current.researcher,
    critic: patch.critic ?? current.critic,
    synthesizer: patch.synthesizer ?? current.synthesizer,
  });

  fs.writeFileSync(
    getConfigPath(),
    JSON.stringify(merged, null, 2) + "\n",
    "utf8",
  );
  return merged;
}

export type RoutingRankingStrategy = "order" | "latency" | "cost" | "balanced";

export interface ExecutionCandidate {
  tier: ModelTier;
  model: string;
  maxRetries: number;
  source: "primary" | "fallback";
  capabilities: ModelCapabilities;
  latencyMs?: number | null;
  estimatedInputPer1M?: number | null;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface SkippedCandidate {
  tier: ModelTier;
  model: string;
  reason:
    | "missing_provider_key"
    | "duplicate"
    | "circuit_open"
    | "all_keys_exhausted";
  missingEnvVar?: string;
  retryAfterMs?: number;
  detail?: string;
}

export interface ResolvedExecutionChain {
  role: AgentRoleKey;
  defaultTier: ModelTier;
  startTier: ModelTier;
  strategy: RoutingRankingStrategy;
  candidates: ExecutionCandidate[];
  skipped: SkippedCandidate[];
}

function scoreCandidateForStrategy(
  candidate: ExecutionCandidate,
  strategy: RoutingRankingStrategy,
): number {
  const latency = candidate.latencyMs ?? 5_000;
  const price = candidate.estimatedInputPer1M ?? 10.0;
  if (strategy === "latency") return latency;
  if (strategy === "cost") return price;
  // balanced: normalize latency (0..1 around 5s) + price (0..1 around $10/1M)
  return latency / 5_000 + price / 10.0;
}

/**
 * Resolves the real executable model chain for a role across tiers,
 * filtering out unconfigured providers, exhausted key pools, and open circuit
 * breakers so runtime never calls dead endpoints.
 */
export function resolveExecutionChain(
  role: AgentRoleKey,
  routing: ModelRoutingConfig = loadModelRoutingConfig().routing,
  options?: {
    startTier?: ModelTier;
    escalate?: boolean;
    respectCircuitBreaker?: boolean;
    strategy?: RoutingRankingStrategy;
    nowMs?: number;
  },
): ResolvedExecutionChain {
  const roleConfig = routing[role];
  const startTier = options?.startTier ?? roleConfig.defaultTier;
  const escalate = options?.escalate ?? true;
  const respectCircuitBreaker = options?.respectCircuitBreaker ?? true;
  const strategy: RoutingRankingStrategy = options?.strategy ?? "order";
  const nowMs = options?.nowMs ?? Date.now();

  const startIndex = MODEL_TIERS.indexOf(startTier);
  const orderedTiers = escalate
    ? MODEL_TIERS.slice(startIndex)
    : [startTier];

  const seen = new Set<string>();
  const candidates: ExecutionCandidate[] = [];
  const skipped: SkippedCandidate[] = [];

  for (const tier of orderedTiers) {
    const tierCfg = roleConfig.tiers[tier];
    const tierCandidates: ExecutionCandidate[] = [];
    const entries: Array<{ model: string; source: "primary" | "fallback"; maxRetries: number }> = [
      { model: tierCfg.model, source: "primary", maxRetries: tierCfg.maxRetries },
      ...tierCfg.fallback.map((fb) => ({
        model: fb,
        source: "fallback" as const,
        maxRetries: Math.min(tierCfg.maxRetries, 1),
      })),
    ];

    for (const entry of entries) {
      if (seen.has(entry.model)) {
        skipped.push({
          tier,
          model: entry.model,
          reason: "duplicate",
        });
        continue;
      }
      seen.add(entry.model);

      const missingEnvVar = getMissingEnvForModel(entry.model);
      if (missingEnvVar) {
        skipped.push({
          tier,
          model: entry.model,
          reason: "missing_provider_key",
          missingEnvVar,
        });
        continue;
      }

      if (!isModelConfigured(entry.model)) {
        skipped.push({
          tier,
          model: entry.model,
          reason: "missing_provider_key",
        });
        continue;
      }

      const providerId = getProviderIdFromModel(entry.model);
      if (providerId) {
        if (respectCircuitBreaker) {
          const circuit = getCircuitBreakerState(providerId, nowMs);
          if (circuit.state === "open") {
            skipped.push({
              tier,
              model: entry.model,
              reason: "circuit_open",
              retryAfterMs: circuit.retryAfterMs,
            });
            continue;
          }
        }

        const def = getProviderDefinition(providerId);
        if (def && !def.requiresBaseUrlOnly) {
          const pool = getProviderKeyPool(providerId, def.envVar, nowMs);
          if (pool.length > 0 && !pool.some((slot) => slot.state === "active")) {
            skipped.push({
              tier,
              model: entry.model,
              reason: "all_keys_exhausted",
              detail: `All ${pool.length} API key(s) for provider "${providerId}" are auth_failed or in cooldown.`,
            });
            continue;
          }
        }
      }

      const pricing = getModelPricing(entry.model);
      tierCandidates.push({
        tier,
        model: entry.model,
        maxRetries: entry.maxRetries,
        source: entry.source,
        capabilities: getModelCapabilities(entry.model),
        latencyMs: providerId ? getLastProbeLatencyMs(providerId) : null,
        estimatedInputPer1M:
          pricing.status === "free_local" ? 0 : pricing.inputPer1M,
        temperature: tierCfg.temperature,
        maxTokens: tierCfg.maxTokens,
        timeoutMs: tierCfg.timeoutMs,
      });
    }

    if (strategy !== "order" && tierCandidates.length > 1) {
      tierCandidates.sort(
        (a, b) =>
          scoreCandidateForStrategy(a, strategy) -
          scoreCandidateForStrategy(b, strategy),
      );
    }

    candidates.push(...tierCandidates);
  }

  return {
    role,
    defaultTier: roleConfig.defaultTier,
    startTier,
    strategy,
    candidates,
    skipped,
  };
}

export function simulateAllRoles(
  routing: ModelRoutingConfig = loadModelRoutingConfig().routing,
): Record<AgentRoleKey, ResolvedExecutionChain> {
  return {
    orchestrator: resolveExecutionChain("orchestrator", routing, { escalate: true }),
    researcher: resolveExecutionChain("researcher", routing, { escalate: true }),
    critic: resolveExecutionChain("critic", routing, { escalate: true }),
    synthesizer: resolveExecutionChain("synthesizer", routing, { escalate: true }),
  };
}

export const ROLE_CAPABILITY_REQUIREMENTS: Record<
  AgentRoleKey,
  { structuredOutput: boolean; toolCalling: boolean }
> = {
  orchestrator: { structuredOutput: true, toolCalling: true },
  researcher: { structuredOutput: true, toolCalling: true },
  critic: { structuredOutput: true, toolCalling: false },
  synthesizer: { structuredOutput: true, toolCalling: false },
};

export interface RoutingValidationIssue {
  severity: "error" | "warning";
  role: AgentRoleKey;
  tier: ModelTier;
  model: string;
  code:
    | "dead_chain"
    | "missing_provider_key"
    | "circuit_open"
    | "missing_structured_output"
    | "missing_tool_calling";
  message: string;
}

export interface RoutingValidationReport {
  ok: boolean;
  checkedSlots: number;
  errors: RoutingValidationIssue[];
  warnings: RoutingValidationIssue[];
}

/**
 * Pre-flight validator scanning all 12/12 routing slots (4 roles × 3 tiers)
 * for dead chains, missing keys, open circuit breakers, and explicit
 * capability mismatches against each role's requirements.
 */
export function validateRoutingPreFlight(
  routing: ModelRoutingConfig = loadModelRoutingConfig().routing,
  options?: { nowMs?: number },
): RoutingValidationReport {
  const nowMs = options?.nowMs ?? Date.now();
  const enforceStructuredOutput =
    loadPolicyConfig().policy.quality.enforceStructuredOutput;
  const errors: RoutingValidationIssue[] = [];
  const warnings: RoutingValidationIssue[] = [];
  let checkedSlots = 0;

  for (const role of AGENT_ROLES) {
    const req = ROLE_CAPABILITY_REQUIREMENTS[role];
    const roleCfg = routing[role];
    const chain = resolveExecutionChain(role, routing, {
      startTier: roleCfg.defaultTier,
      escalate: true,
      respectCircuitBreaker: true,
      nowMs,
    });
    if (chain.candidates.length === 0) {
      errors.push({
        severity: "error",
        role,
        tier: roleCfg.defaultTier,
        model: roleCfg.tiers[roleCfg.defaultTier].model,
        code: "dead_chain",
        message: `Role "${role}" has 0 executable models from tier "${roleCfg.defaultTier}".`,
      });
    }

    for (const tier of MODEL_TIERS) {
      checkedSlots += 1;
      const primaryModel = roleCfg.tiers[tier].model;
      const missingEnv = getMissingEnvForModel(primaryModel);
      if (missingEnv || !isModelConfigured(primaryModel)) {
        warnings.push({
          severity: "warning",
          role,
          tier,
          model: primaryModel,
          code: "missing_provider_key",
          message: `Primary model "${primaryModel}" is missing provider key${missingEnv ? ` (${missingEnv})` : ""}.`,
        });
      } else {
        const providerId = getProviderIdFromModel(primaryModel);
        if (providerId && getCircuitBreakerState(providerId, nowMs).state === "open") {
          warnings.push({
            severity: "warning",
            role,
            tier,
            model: primaryModel,
            code: "circuit_open",
            message: `Provider "${providerId}" circuit breaker is currently open.`,
          });
        }
      }

      const caps = getModelCapabilities(primaryModel);
      if (
        enforceStructuredOutput &&
        req.structuredOutput &&
        caps.structuredOutput === false
      ) {
        errors.push({
          severity: "error",
          role,
          tier,
          model: primaryModel,
          code: "missing_structured_output",
          message: `Model "${primaryModel}" does not support structuredOutput required by policy invariant for "${role}".`,
        });
      }
      if (req.toolCalling && caps.toolCalling === false) {
        warnings.push({
          severity: "warning",
          role,
          tier,
          model: primaryModel,
          code: "missing_tool_calling",
          message: `Model "${primaryModel}" does not advertise toolCalling required by "${role}".`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    checkedSlots,
    errors,
    warnings,
  };
}

/**
 * Dynamic resolver called by Mastra Agent constructors at runtime.
 * If called inside `executeWithRoutingChain`, returns the exact active attempt's
 * model (supporting retry, fallback, and tier escalation across parallel agents).
 * Otherwise picks the first healthy, configured candidate from the role's chain.
 */
export function getAgentModel(role: AgentRoleKey, tier?: ModelTier): string {
  const override = getActiveModelOverride(role);
  if (override) {
    return override;
  }
  const { routing } = loadModelRoutingConfig();
  const resolved = resolveExecutionChain(role, routing, {
    startTier: tier,
    escalate: true,
  });
  if (resolved.candidates.length > 0) {
    return resolved.candidates[0].model;
  }
  const fallbackTier = tier ?? routing[role].defaultTier;
  return routing[role].tiers[fallbackTier].model;
}

/**
 * Backward-compatible chain helper returning configured models and retries.
 */
export function getAgentModelChain(role: AgentRoleKey, tier?: ModelTier) {
  const resolved = resolveExecutionChain(role, undefined, {
    startTier: tier,
    escalate: true,
  });
  return resolved.candidates.map((c) => ({
    tier: c.tier,
    model: c.model,
    maxRetries: c.maxRetries,
  }));
}
