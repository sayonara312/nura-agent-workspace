import { findPricingOverride, loadProviderExtensionsConfig } from "./extensions";

export type CostStatus = "known" | "free_local" | "unknown";
export type PricingSource =
  | "indicative_catalog"
  | "override"
  | "local_compute"
  | "unknown";

export interface PricingEntry {
  prefix: string;
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number | null;
  reasoningOutputPer1M: number | null;
  status: Exclude<CostStatus, "unknown">;
  source: Exclude<PricingSource, "unknown">;
  updatedAt: string;
}

const CATALOG_UPDATED_AT = "2026-12-01";

/**
 * Indicative USD pricing per 1M tokens for internal cost ledger estimates.
 * - `known`: cloud model with indicative rate
 * - `free_local`: self-hosted local Ollama compute ($0 API fee)
 * - `unknown`: unmapped provider/model (e.g. openrouter/auto, custom/*) — never pretend it is $0
 */
const PRICE_TABLE: PricingEntry[] = [
  {
    prefix: "openai/gpt-6.2-sol",
    inputPer1M: 2.5,
    outputPer1M: 10.0,
    cachedInputPer1M: 0.625,
    reasoningOutputPer1M: 10.0,
    status: "known",
    source: "indicative_catalog",
    updatedAt: CATALOG_UPDATED_AT,
  },
  {
    prefix: "openai/gpt-6-luna",
    inputPer1M: 0.3,
    outputPer1M: 1.2,
    cachedInputPer1M: 0.075,
    reasoningOutputPer1M: null,
    status: "known",
    source: "indicative_catalog",
    updatedAt: CATALOG_UPDATED_AT,
  },
  {
    prefix: "anthropic/claude-opus",
    inputPer1M: 15.0,
    outputPer1M: 75.0,
    cachedInputPer1M: 1.5,
    reasoningOutputPer1M: 75.0,
    status: "known",
    source: "indicative_catalog",
    updatedAt: CATALOG_UPDATED_AT,
  },
  {
    prefix: "anthropic/claude-sonnet",
    inputPer1M: 3.0,
    outputPer1M: 15.0,
    cachedInputPer1M: 0.3,
    reasoningOutputPer1M: 15.0,
    status: "known",
    source: "indicative_catalog",
    updatedAt: CATALOG_UPDATED_AT,
  },
  {
    prefix: "anthropic/claude-haiku",
    inputPer1M: 0.8,
    outputPer1M: 4.0,
    cachedInputPer1M: 0.08,
    reasoningOutputPer1M: null,
    status: "known",
    source: "indicative_catalog",
    updatedAt: CATALOG_UPDATED_AT,
  },
  {
    prefix: "google/gemini",
    inputPer1M: 0.15,
    outputPer1M: 0.6,
    cachedInputPer1M: 0.0375,
    reasoningOutputPer1M: 0.6,
    status: "known",
    source: "indicative_catalog",
    updatedAt: CATALOG_UPDATED_AT,
  },
  {
    prefix: "ollama/",
    inputPer1M: 0,
    outputPer1M: 0,
    cachedInputPer1M: 0,
    reasoningOutputPer1M: 0,
    status: "free_local",
    source: "local_compute",
    updatedAt: CATALOG_UPDATED_AT,
  },
];

export function listPricingTable(): PricingEntry[] {
  const overrides = loadProviderExtensionsConfig().pricingOverrides;
  const overrideEntries: PricingEntry[] = Object.entries(overrides).map(
    ([prefix, entry]) => ({
      prefix,
      inputPer1M: entry.inputPer1M,
      outputPer1M: entry.outputPer1M,
      cachedInputPer1M: entry.cachedInputPer1M ?? null,
      reasoningOutputPer1M: entry.reasoningOutputPer1M ?? null,
      status: "known",
      source: "override",
      updatedAt: CATALOG_UPDATED_AT,
    }),
  );
  return [...overrideEntries, ...PRICE_TABLE];
}

export function getModelPricing(model: string): {
  status: CostStatus;
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  reasoningOutputPer1M: number | null;
  source: PricingSource;
  updatedAt: string | null;
} {
  const override = findPricingOverride(model);
  if (override) {
    return {
      status: "known",
      inputPer1M: override.inputPer1M,
      outputPer1M: override.outputPer1M,
      cachedInputPer1M: override.cachedInputPer1M ?? null,
      reasoningOutputPer1M: override.reasoningOutputPer1M ?? null,
      source: "override",
      updatedAt: CATALOG_UPDATED_AT,
    };
  }
  const normalized = model.toLowerCase();
  const entry = PRICE_TABLE.find((p) => normalized.startsWith(p.prefix));
  if (!entry) {
    return {
      status: "unknown",
      inputPer1M: null,
      outputPer1M: null,
      cachedInputPer1M: null,
      reasoningOutputPer1M: null,
      source: "unknown",
      updatedAt: null,
    };
  }
  return {
    status: entry.status,
    inputPer1M: entry.inputPer1M,
    outputPer1M: entry.outputPer1M,
    cachedInputPer1M: entry.cachedInputPer1M,
    reasoningOutputPer1M: entry.reasoningOutputPer1M,
    source: entry.source,
    updatedAt: entry.updatedAt,
  };
}

export function estimateCostDetails(
  model: string,
  inputTokens: number,
  outputTokens: number,
  options?: { cachedInputTokens?: number; reasoningTokens?: number },
): { costUsd: number; status: CostStatus; source: PricingSource } {
  const pricing = getModelPricing(model);
  if (pricing.status === "unknown") {
    return { costUsd: 0, status: "unknown", source: "unknown" };
  }
  if (pricing.status === "free_local") {
    return { costUsd: 0, status: "free_local", source: "local_compute" };
  }

  const cachedTokens = Math.max(0, Math.min(inputTokens, options?.cachedInputTokens ?? 0));
  const billableInput = Math.max(0, inputTokens - cachedTokens);
  const reasoningTokens = Math.max(0, options?.reasoningTokens ?? 0);

  const inputCost = (billableInput / 1_000_000) * (pricing.inputPer1M ?? 0);
  const cachedCost =
    (cachedTokens / 1_000_000) *
    (pricing.cachedInputPer1M ?? pricing.inputPer1M ?? 0);
  const outputCost = (outputTokens / 1_000_000) * (pricing.outputPer1M ?? 0);
  const reasoningCost =
    (reasoningTokens / 1_000_000) *
    (pricing.reasoningOutputPer1M ?? pricing.outputPer1M ?? 0);

  return {
    status: "known",
    source: pricing.source,
    costUsd: inputCost + cachedCost + outputCost + reasoningCost,
  };
}

export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  return estimateCostDetails(model, inputTokens, outputTokens).costUsd;
}
