import {
  isPromptExtractionAttempt,
  sanitizeUntrustedContent,
} from "@/mastra/security/prompt-guard";

export interface PromptGateCheck {
  name: "length_bounds" | "no_secrets" | "no_injection" | "no_extraction_pattern";
  ok: boolean;
  detail: string;
}

export interface PromptPublishGateResult {
  ok: boolean;
  score: number;
  estimatedTokens: number;
  checks: PromptGateCheck[];
  blockers: string[];
}

export const PROMPT_MIN_CHARS = 5;
export const PROMPT_MAX_CHARS = 3000;

export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / 4);
}

/**
 * Deterministic security & quality gate run before publishing a new agent prompt version.
 * Blocks secrets, prompt-injection directives, extraction directives, or out-of-bounds text.
 */
export function runPromptPublishGate(rolePrompt: string): PromptPublishGateResult {
  const trimmed = rolePrompt.trim();
  const estimatedTokens = estimateTokenCount(trimmed);
  const scan = sanitizeUntrustedContent(trimmed);
  const hasExtraction = isPromptExtractionAttempt(trimmed);

  const lengthOk =
    trimmed.length >= PROMPT_MIN_CHARS && trimmed.length <= PROMPT_MAX_CHARS;
  const secretsOk = scan.redactedCount === 0;
  const injectionOk = scan.injectionHits.length === 0;
  const extractionOk = !hasExtraction;

  const checks: PromptGateCheck[] = [
    {
      name: "length_bounds",
      ok: lengthOk,
      detail: lengthOk
        ? `${trimmed.length} chars (~${estimatedTokens} tokens)`
        : `Prompt length must be between ${PROMPT_MIN_CHARS} and ${PROMPT_MAX_CHARS} chars (got ${trimmed.length}).`,
    },
    {
      name: "no_secrets",
      ok: secretsOk,
      detail: secretsOk
        ? "No secret tokens detected."
        : `Detected ${scan.redactedCount} secret-like token(s) in prompt.`,
    },
    {
      name: "no_injection",
      ok: injectionOk,
      detail: injectionOk
        ? "No prompt-injection directives detected."
        : `Matched ${scan.injectionHits.length} injection rule(s).`,
    },
    {
      name: "no_extraction_pattern",
      ok: extractionOk,
      detail: extractionOk
        ? "No prompt-extraction directive detected."
        : "Detected prompt-extraction phrase inside system prompt.",
    },
  ];

  const blockers = checks.filter((c) => !c.ok).map((c) => c.detail);
  const passedCount = checks.filter((c) => c.ok).length;
  const score = Math.round((passedCount / checks.length) * 100);

  return {
    ok: blockers.length === 0,
    score,
    estimatedTokens,
    checks,
    blockers,
  };
}
