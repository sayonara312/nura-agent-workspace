/**
 * Indicative USD pricing per 1M tokens for internal cost ledger estimates.
 * Unknown / local Ollama models default to $0 (self-hosted compute).
 */
const PRICE_TABLE: Array<{
  prefix: string;
  inputPer1M: number;
  outputPer1M: number;
}> = [
  { prefix: "openai/gpt-6.2-sol", inputPer1M: 2.5, outputPer1M: 10.0 },
  { prefix: "openai/gpt-6-luna", inputPer1M: 0.3, outputPer1M: 1.2 },
  { prefix: "anthropic/claude-opus", inputPer1M: 15.0, outputPer1M: 75.0 },
  { prefix: "anthropic/claude-sonnet", inputPer1M: 3.0, outputPer1M: 15.0 },
  { prefix: "anthropic/claude-haiku", inputPer1M: 0.8, outputPer1M: 4.0 },
  { prefix: "google/gemini", inputPer1M: 0.15, outputPer1M: 0.6 },
  { prefix: "ollama/", inputPer1M: 0, outputPer1M: 0 },
];

export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const normalized = model.toLowerCase();
  const entry = PRICE_TABLE.find((p) => normalized.startsWith(p.prefix));
  if (!entry) return 0;
  return (
    (inputTokens / 1_000_000) * entry.inputPer1M +
    (outputTokens / 1_000_000) * entry.outputPer1M
  );
}
