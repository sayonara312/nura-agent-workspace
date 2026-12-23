import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { validateProviderBaseUrl } from "./ssrf-guard";

export const BUILTIN_PROVIDER_IDS = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "ollama",
  "custom",
] as const;

const BUILTIN_PROVIDER_SET = new Set<string>(BUILTIN_PROVIDER_IDS);

const providerSlugSchema = z
  .string()
  .min(2)
  .max(40)
  .regex(
    /^[a-z0-9][a-z0-9_-]*$/,
    "Provider ID must be lowercase alphanumeric with optional '-' or '_'.",
  );

const envVarSchema = z
  .string()
  .min(3)
  .max(80)
  .regex(/^[A-Z][A-Z0-9_]*$/, "Env var must be UPPER_SNAKE_CASE.");

export const customProviderConfigSchema = z.object({
  id: providerSlugSchema,
  label: z.string().min(1).max(80),
  envVar: envVarSchema.optional(),
  baseUrlEnvVar: envVarSchema.optional(),
  defaultBaseUrl: z.string().max(400).default(""),
  probePath: z.string().min(1).max(120).default("/models"),
  discoveryPath: z.string().min(1).max(120).default("/models"),
  authStyle: z
    .enum(["bearer", "x-api-key", "google-query-key", "none"])
    .default("bearer"),
  allowLocal: z.boolean().default(false),
  requiresBaseUrlOnly: z.boolean().default(false),
  suggestedModels: z.array(z.string().min(3).max(120)).max(20).default([]),
});

export const capabilityOverrideSchema = z.object({
  structuredOutput: z.boolean().nullable().optional(),
  toolCalling: z.boolean().nullable().optional(),
  reasoning: z.boolean().nullable().optional(),
  vision: z.boolean().nullable().optional(),
  contextWindow: z.number().int().min(128).max(10_000_000).nullable().optional(),
  maxOutputTokens: z.number().int().min(64).max(1_000_000).nullable().optional(),
});

export const pricingOverrideSchema = z.object({
  inputPer1M: z.number().finite().min(0).max(10_000),
  outputPer1M: z.number().finite().min(0).max(10_000),
  cachedInputPer1M: z.number().finite().min(0).max(10_000).nullable().optional(),
  reasoningOutputPer1M: z.number().finite().min(0).max(10_000).nullable().optional(),
});

export const providerExtensionsConfigSchema = z.object({
  version: z.literal(1).default(1),
  customProviders: z.array(customProviderConfigSchema).max(50).default([]),
  capabilityOverrides: z.record(z.string().min(2).max(120), capabilityOverrideSchema).default({}),
  pricingOverrides: z.record(z.string().min(2).max(120), pricingOverrideSchema).default({}),
});

export type CustomProviderConfig = z.infer<typeof customProviderConfigSchema>;
export type CapabilityOverride = z.infer<typeof capabilityOverrideSchema>;
export type PricingOverride = z.infer<typeof pricingOverrideSchema>;
export type ProviderExtensionsConfig = z.infer<typeof providerExtensionsConfigSchema>;

function getExtensionsPath(): string {
  return path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    process.env.PROVIDER_CONFIG_PATH ?? "providers.config.json",
  );
}

export function deriveCustomEnvVars(id: string): {
  envVar: string;
  baseUrlEnvVar: string;
} {
  const token = id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return {
    envVar: `CUSTOM_${token}_API_KEY`,
    baseUrlEnvVar: `CUSTOM_${token}_BASE_URL`,
  };
}

export function emptyProviderExtensionsConfig(): ProviderExtensionsConfig {
  return {
    version: 1,
    customProviders: [],
    capabilityOverrides: {},
    pricingOverrides: {},
  };
}

/**
 * Loads dynamic custom providers, capability overrides, and pricing overrides
 * from `providers.config.json` (no secrets inside). Returns empty defaults if
 * the file does not exist so built-in behavior stays 100% unchanged.
 */
export function loadProviderExtensionsConfig(): ProviderExtensionsConfig {
  const filePath = getExtensionsPath();
  if (!fs.existsSync(filePath)) {
    return emptyProviderExtensionsConfig();
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    const parsed = providerExtensionsConfigSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
    console.warn(
      `[provider-extensions] Config at ${filePath} failed schema validation; using empty defaults.`,
    );
  } catch (err) {
    console.warn(
      `[provider-extensions] Failed to parse config at ${filePath}; using empty defaults.`,
      err instanceof Error ? err.message : String(err),
    );
  }
  return emptyProviderExtensionsConfig();
}

export function saveProviderExtensionsConfig(
  config: ProviderExtensionsConfig,
): ProviderExtensionsConfig {
  const validated = providerExtensionsConfigSchema.parse(config);
  const filePath = getExtensionsPath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(validated, null, 2) + "\n", "utf8");
  return validated;
}

export function registerCustomProvider(
  input: z.input<typeof customProviderConfigSchema>,
): { provider: CustomProviderConfig; config: ProviderExtensionsConfig } {
  const parsed = customProviderConfigSchema.parse(input);
  if (BUILTIN_PROVIDER_SET.has(parsed.id)) {
    throw new Error(
      `Provider ID "${parsed.id}" is reserved for a built-in provider.`,
    );
  }
  if (parsed.defaultBaseUrl.trim()) {
    const check = validateProviderBaseUrl(parsed.defaultBaseUrl, {
      allowLocal: parsed.allowLocal,
    });
    if (!check.ok) {
      throw new Error(check.error);
    }
    parsed.defaultBaseUrl = check.normalized;
  }

  const derived = deriveCustomEnvVars(parsed.id);
  const normalized: CustomProviderConfig = {
    ...parsed,
    envVar: parsed.envVar ?? derived.envVar,
    baseUrlEnvVar: parsed.baseUrlEnvVar ?? derived.baseUrlEnvVar,
    probePath: parsed.probePath.startsWith("/")
      ? parsed.probePath
      : `/${parsed.probePath}`,
    discoveryPath: parsed.discoveryPath.startsWith("/")
      ? parsed.discoveryPath
      : `/${parsed.discoveryPath}`,
  };

  const current = loadProviderExtensionsConfig();
  const existingIdx = current.customProviders.findIndex(
    (p) => p.id === normalized.id,
  );
  const nextList = [...current.customProviders];
  if (existingIdx >= 0) {
    nextList[existingIdx] = normalized;
  } else {
    nextList.push(normalized);
  }

  const saved = saveProviderExtensionsConfig({
    ...current,
    customProviders: nextList,
  });
  return { provider: normalized, config: saved };
}

export function removeCustomProvider(id: string): {
  removed: boolean;
  config: ProviderExtensionsConfig;
} {
  if (BUILTIN_PROVIDER_SET.has(id)) {
    throw new Error(`Cannot remove built-in provider "${id}".`);
  }
  const current = loadProviderExtensionsConfig();
  const nextList = current.customProviders.filter((p) => p.id !== id);
  const removed = nextList.length !== current.customProviders.length;
  const saved = removed
    ? saveProviderExtensionsConfig({ ...current, customProviders: nextList })
    : current;
  return { removed, config: saved };
}

export function upsertCapabilityOverride(
  modelOrPrefix: string,
  override: CapabilityOverride,
): ProviderExtensionsConfig {
  const key = modelOrPrefix.trim().toLowerCase();
  if (!key) throw new Error("Model or prefix key is required.");
  const validated = capabilityOverrideSchema.parse(override);
  const current = loadProviderExtensionsConfig();
  return saveProviderExtensionsConfig({
    ...current,
    capabilityOverrides: {
      ...current.capabilityOverrides,
      [key]: validated,
    },
  });
}

export function upsertPricingOverride(
  modelOrPrefix: string,
  override: PricingOverride,
): ProviderExtensionsConfig {
  const key = modelOrPrefix.trim().toLowerCase();
  if (!key) throw new Error("Model or prefix key is required.");
  const validated = pricingOverrideSchema.parse(override);
  const current = loadProviderExtensionsConfig();
  return saveProviderExtensionsConfig({
    ...current,
    pricingOverrides: {
      ...current.pricingOverrides,
      [key]: validated,
    },
  });
}

export function findCapabilityOverride(model: string): CapabilityOverride | null {
  const normalized = model.trim().toLowerCase();
  const overrides = loadProviderExtensionsConfig().capabilityOverrides;
  if (overrides[normalized]) return overrides[normalized];

  // Longest-prefix match wins.
  let bestKey = "";
  for (const key of Object.keys(overrides)) {
    if (normalized.startsWith(key) && key.length > bestKey.length) {
      bestKey = key;
    }
  }
  return bestKey ? overrides[bestKey] : null;
}

export function findPricingOverride(model: string): PricingOverride | null {
  const normalized = model.trim().toLowerCase();
  const overrides = loadProviderExtensionsConfig().pricingOverrides;
  if (overrides[normalized]) return overrides[normalized];

  let bestKey = "";
  for (const key of Object.keys(overrides)) {
    if (normalized.startsWith(key) && key.length > bestKey.length) {
      bestKey = key;
    }
  }
  return bestKey ? overrides[bestKey] : null;
}
