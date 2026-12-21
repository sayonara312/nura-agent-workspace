import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export type AgentRoleKey =
  | "orchestrator"
  | "researcher"
  | "critic"
  | "synthesizer";

export interface ProviderStatus {
  id: "openai" | "anthropic" | "google" | "openrouter" | "ollama";
  label: string;
  envVar: string;
  configured: boolean;
  local?: boolean;
  suggestedModels: string[];
}

export const roleModelSchema = z.object({
  primary: z
    .string()
    .min(3)
    .max(120)
    .regex(/^[a-z0-9_-]+\/.+$/i, "Use provider/model format (e.g. openai/gpt-6.2-sol)"),
  fallback: z
    .string()
    .min(3)
    .max(120)
    .regex(/^[a-z0-9_-]+\/.+$/i, "Use provider/model format")
    .optional()
    .or(z.literal("")),
});

export const modelRoutingSchema = z.object({
  orchestrator: roleModelSchema,
  researcher: roleModelSchema,
  critic: roleModelSchema,
  synthesizer: roleModelSchema,
});

export type ModelRoutingConfig = z.infer<typeof modelRoutingSchema>;

export function listProviderStatuses(): ProviderStatus[] {
  return [
    {
      id: "openai",
      label: "OpenAI",
      envVar: "OPENAI_API_KEY",
      configured: Boolean(process.env.OPENAI_API_KEY),
      suggestedModels: ["openai/gpt-6.2-sol", "openai/gpt-6-luna"],
    },
    {
      id: "anthropic",
      label: "Anthropic",
      envVar: "ANTHROPIC_API_KEY",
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
      envVar: "GOOGLE_API_KEY",
      configured: Boolean(process.env.GOOGLE_API_KEY),
      suggestedModels: ["google/gemini-3.8-flash"],
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      envVar: "OPENROUTER_API_KEY",
      configured: Boolean(process.env.OPENROUTER_API_KEY),
      suggestedModels: ["openrouter/auto"],
    },
    {
      id: "ollama",
      label: "Ollama / Local LLM",
      envVar: "OLLAMA_BASE_URL",
      configured: Boolean(process.env.OLLAMA_BASE_URL),
      local: true,
      suggestedModels: ["ollama/qwen3:32b", "ollama/llama3.3:70b"],
    },
  ];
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
      primary: process.env.ORCHESTRATOR_MODEL ?? "openai/gpt-6.2-sol",
      fallback: "anthropic/claude-sonnet-5-5",
    },
    researcher: {
      primary: process.env.RESEARCHER_MODEL ?? "google/gemini-3.8-flash",
      fallback: "anthropic/claude-haiku-5-5",
    },
    critic: {
      primary: process.env.CRITIC_MODEL ?? "anthropic/claude-sonnet-5-5",
      fallback: "openai/gpt-6.2-sol",
    },
    synthesizer: {
      primary: process.env.SYNTHESIZER_MODEL ?? "anthropic/claude-sonnet-5-5",
      fallback: "openai/gpt-6.2-sol",
    },
  };
}

/**
 * Loads hot-reloaded model routing from `models.config.json` (no secrets inside),
 * falling back cleanly to environment variables and defaults.
 */
export function loadModelRoutingConfig(): {
  source: "file" | "env";
  routing: ModelRoutingConfig;
} {
  const filePath = getConfigPath();
  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      const parsed = modelRoutingSchema.safeParse(raw);
      if (parsed.success) {
        return { source: "file", routing: parsed.data };
      }
    } catch {
      // Fall back to env defaults if file is malformed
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

/**
 * Dynamic resolver called by Mastra Agent constructors at runtime so
 * changing models in the UI takes effect on the very next run without rebuilds.
 */
export function getAgentModel(role: AgentRoleKey): string {
  const { routing } = loadModelRoutingConfig();
  return routing[role].primary;
}

/**
 * Returns a Mastra fallback chain: primary (2 retries) -> fallback (1 retry).
 */
export function getAgentModelChain(role: AgentRoleKey) {
  const { routing } = loadModelRoutingConfig();
  const entry = routing[role];
  const chain: Array<{ model: string; maxRetries: number }> = [
    { model: entry.primary, maxRetries: 2 },
  ];
  if (entry.fallback && entry.fallback.trim() && entry.fallback !== entry.primary) {
    chain.push({ model: entry.fallback.trim(), maxRetries: 1 });
  }
  return chain;
}
