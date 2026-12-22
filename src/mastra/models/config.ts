import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const AGENT_ROLES = [
  "orchestrator",
  "researcher",
  "critic",
  "synthesizer",
] as const;
export type AgentRoleKey = (typeof AGENT_ROLES)[number];

export const MODEL_TIERS = ["fast", "standard", "deep"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

export interface ProviderStatus {
  id: "openai" | "anthropic" | "google" | "openrouter" | "ollama";
  label: string;
  envVar: string;
  configured: boolean;
  local?: boolean;
  suggestedModels: string[];
}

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

const PROVIDER_ENV_MAP: Record<ProviderStatus["id"], string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  ollama: "OLLAMA_BASE_URL",
};

export function listProviderStatuses(): ProviderStatus[] {
  return [
    {
      id: "openai",
      label: "OpenAI",
      envVar: PROVIDER_ENV_MAP.openai,
      configured: Boolean(process.env.OPENAI_API_KEY),
      suggestedModels: ["openai/gpt-6.2-sol", "openai/gpt-6-luna"],
    },
    {
      id: "anthropic",
      label: "Anthropic",
      envVar: PROVIDER_ENV_MAP.anthropic,
      configured: Boolean(process.env.ANTHROPIC_API_KEY),
      suggestedModels: [
        "anthropic/claude-opus-5-5",
        "anthropic/claude-sonnet-5-5",
        "anthropic/claude-haiku-5-5",
      ],
    },
    {
      id: "google",
      label: "Google Gemini",
      envVar: PROVIDER_ENV_MAP.google,
      configured: Boolean(process.env.GOOGLE_API_KEY),
      suggestedModels: ["google/gemini-3.8-flash"],
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      envVar: PROVIDER_ENV_MAP.openrouter,
      configured: Boolean(process.env.OPENROUTER_API_KEY),
      suggestedModels: ["openrouter/auto"],
    },
    {
      id: "ollama",
      label: "Ollama / Local LLM",
      envVar: PROVIDER_ENV_MAP.ollama,
      configured: Boolean(process.env.OLLAMA_BASE_URL),
      local: true,
      suggestedModels: ["ollama/qwen3:32b", "ollama/llama3.3:70b"],
    },
  ];
}

export function getProviderIdFromModel(
  model: string,
): ProviderStatus["id"] | null {
  const prefix = model.split("/")[0]?.toLowerCase();
  if (
    prefix === "openai" ||
    prefix === "anthropic" ||
    prefix === "google" ||
    prefix === "openrouter" ||
    prefix === "ollama"
  ) {
    return prefix;
  }
  return null;
}

export function getMissingEnvForModel(model: string): string | null {
  const provider = getProviderIdFromModel(model);
  if (!provider) return null;
  const envVar = PROVIDER_ENV_MAP[provider];
  return process.env[envVar] ? null : envVar;
}

export function isModelConfigured(model: string): boolean {
  const provider = getProviderIdFromModel(model);
  if (!provider) return false;
  return Boolean(process.env[PROVIDER_ENV_MAP[provider]]);
}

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
      const migrated = migrateLegacyRouting(raw);
      return { source: "file", routing: migrated };
    } catch {
      // Fall back to env defaults if file is malformed.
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

export interface ExecutionCandidate {
  tier: ModelTier;
  model: string;
  maxRetries: number;
  source: "primary" | "fallback";
}

export interface SkippedCandidate {
  tier: ModelTier;
  model: string;
  reason: "missing_provider_key" | "duplicate";
  missingEnvVar?: string;
}

export interface ResolvedExecutionChain {
  role: AgentRoleKey;
  defaultTier: ModelTier;
  startTier: ModelTier;
  candidates: ExecutionCandidate[];
  skipped: SkippedCandidate[];
}

/**
 * Resolves the real executable model chain for a role across tiers,
 * filtering out unconfigured providers so runtime never calls dead endpoints.
 */
export function resolveExecutionChain(
  role: AgentRoleKey,
  routing: ModelRoutingConfig = loadModelRoutingConfig().routing,
  options?: {
    startTier?: ModelTier;
    escalate?: boolean;
  },
): ResolvedExecutionChain {
  const roleConfig = routing[role];
  const startTier = options?.startTier ?? roleConfig.defaultTier;
  const escalate = options?.escalate ?? true;

  const startIndex = MODEL_TIERS.indexOf(startTier);
  const orderedTiers = escalate
    ? MODEL_TIERS.slice(startIndex)
    : [startTier];

  const seen = new Set<string>();
  const candidates: ExecutionCandidate[] = [];
  const skipped: SkippedCandidate[] = [];

  for (const tier of orderedTiers) {
    const tierCfg = roleConfig.tiers[tier];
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

      candidates.push({
        tier,
        model: entry.model,
        maxRetries: entry.maxRetries,
        source: entry.source,
      });
    }
  }

  return {
    role,
    defaultTier: roleConfig.defaultTier,
    startTier,
    candidates,
    skipped,
  };
}

/**
 * Dynamic resolver called by Mastra Agent constructors at runtime.
 * Picks the first *configured* candidate from the role's 3-tier execution chain,
 * falling back to the configured default string only if 0 providers have keys.
 */
export function getAgentModel(role: AgentRoleKey, tier?: ModelTier): string {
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
