/**
 * Shared pure types & helpers for normalizing run error codes and extracting
 * Tier-2 LLM-as-a-Judge summaries from `research_steps`. Safe to import from
 * both server routes and client components.
 */

export type NormalizedRunErrorCode =
  | "rate_limit"
  | "cancelled"
  | "PROMPT_EXTRACTION_BLOCKED"
  | "LIVE_KEYS_MISSING"
  | "budget_exceeded"
  | "internal_error";

export interface Tier2JudgeSummary {
  mode: "llm" | "skipped" | "error";
  groundednessScore: number | null;
  unsupportedClaims: string[];
  reasoning: string;
}

export interface LocalQueuePosition {
  provider: string;
  active: boolean;
  position: number | null;
  activeCount: number;
  pendingCount: number;
  concurrencyLimit: number;
}

export function normalizeRunErrorCode(
  rawMessage?: string | null,
  status?: string | null,
  apiCode?: string | null,
): NormalizedRunErrorCode | null {
  if (apiCode === "PROMPT_EXTRACTION_BLOCKED") return "PROMPT_EXTRACTION_BLOCKED";
  if (apiCode === "LIVE_KEYS_MISSING") return "LIVE_KEYS_MISSING";
  if (apiCode === "rate_limit") return "rate_limit";
  if (apiCode === "cancelled" || status === "cancelled") return "cancelled";
  if (apiCode === "budget_exceeded") return "budget_exceeded";

  const msg = (rawMessage ?? "").trim();
  if (!msg) return status === "failed" ? "internal_error" : null;

  if (
    /PROMPT_EXTRACTION_BLOCKED/i.test(msg) ||
    /cannot disclose internal instructions/i.test(msg)
  ) {
    return "PROMPT_EXTRACTION_BLOCKED";
  }
  if (/LIVE_KEYS_MISSING/i.test(msg)) {
    return "LIVE_KEYS_MISSING";
  }
  if (
    /\brate[_ ]?limit\b/i.test(msg) ||
    /\b429\b/.test(msg) ||
    /too many requests/i.test(msg)
  ) {
    return "rate_limit";
  }
  if (/\bbudget[_ ]?exceeded\b/i.test(msg)) {
    return "budget_exceeded";
  }
  if (status === "failed") {
    return "internal_error";
  }
  return null;
}

export function extractTier2JudgeFromSteps(
  steps: ReadonlyArray<{
    id: string;
    stepName: string;
    payload: unknown;
  }>,
): Tier2JudgeSummary | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step.stepName !== "synthesize") continue;
    const payload = step.payload;
    if (!payload || typeof payload !== "object") continue;
    const rec = payload as Record<string, unknown>;
    const isJudge =
      rec.kind === "tier2_judge" || step.id.includes(":tier2-judge:");
    if (!isJudge) continue;

    const rawMode = rec.mode;
    const mode: Tier2JudgeSummary["mode"] =
      rawMode === "llm" || rawMode === "skipped" || rawMode === "error"
        ? rawMode
        : "error";

    const groundednessScore =
      typeof rec.groundednessScore === "number" &&
      Number.isFinite(rec.groundednessScore)
        ? Math.max(0, Math.min(100, Math.round(rec.groundednessScore)))
        : null;

    const unsupportedClaims = Array.isArray(rec.unsupportedClaims)
      ? rec.unsupportedClaims.filter((c): c is string => typeof c === "string")
      : [];

    const reasoning =
      typeof rec.reasoning === "string" ? rec.reasoning : "";

    return {
      mode,
      groundednessScore,
      unsupportedClaims,
      reasoning,
    };
  }
  return null;
}
