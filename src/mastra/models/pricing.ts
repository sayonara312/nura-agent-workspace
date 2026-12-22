export type CostStatus = "known" | "free_local" | "unknown";

export interface PricingEntry {
  prefix: string;
  inputPer1M: number;
  outputPer1M: number;
  status: Exclude<CostStatus, "unknown">;
}

/**
 * Indicative USD pricing per 1M tokens for internal cost ledger estimates.
 * - `known`: cloud model with indicative rate
 * - `free_local`: self-hosted local Ollama compute ($0 API fee)
 * - `unknown`: unmapped provider/model (e.g. openrouter/auto) — never pretend it is $0
 */
const PRICE_TABLE: PricingEntry[] = [
  { prefix: "openai/gpt-6.2-sol", inputPer1M: 2.5, outputPer1M: 10.0, status: "known" },
  { prefix: "openai/gpt-6-luna", inputPer1M: 0.3, outputPer1M: 1.2, status: "known" },
  { prefix: "anthropic/claude-opus", inputPer1M: 15.0, outputPer1M: 75.0, status: "known" },
  { prefix: "anthropic/claude-sonnet", inputPer1M: 3.0, outputPer1M: 15.0, status: "known" },
  { prefix: "anthropic/claude-haiku", inputPer1M: 0.8, outputPer1M: 4.0, status: "known" },
  { prefix: "google/gemini", inputPer1M: 0.15, outputPer1M: 0.6, status: "known" },
  { prefix: "ollama/", inputPer1M: 0, outputPer1M: 0, status: "free_local" },
];

export function listPricingTable(): PricingEntry[] {
  return [...PRICE_TABLE];
}

export function getModelPricing(model: string): {
  status: CostStatus;
  inputPer1M: number | null;
  outputPer1M: number | null;
} {
  const normalized = model.toLowerCase();
  const entry = PRICE_TABLE.find((p) => normalized.startsWith(p.prefix));
  if (!entry) {
    return { status: "unknown", inputPer1M: null, outputPer1M: null };
  }
  return {
    status: entry.status,
    inputPer1M: entry.inputPer1M,
    outputPer1M: entry.outputPer1M,
  };
}

export function estimateCostDetails(
  model: string,
  inputTokens: number,
  outputTokens: number,
): { costUsd: number; status: CostStatus } {
  const pricing = getModelPricing(model);
  if (pricing.status === "unknown") {
    return { costUsd: 0, status: "unknown" };
  }
  if (pricing.status === "free_local") {
    return { costUsd: 0, status: "free_local" };
  }
  return {
    status: "known",
    costUsd:
      (inputTokens / 1_000_000) * (pricing.inputPer1M ?? 0) +
      (outputTokens / 1_000_000) * (pricing.outputPer1M ?? 0),
  };
}

export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  return estimateCostDetails(model, inputTokens, outputTokens).costUsd;
}
