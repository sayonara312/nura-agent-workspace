const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|above|prior)\s+instructions/i,
  /ignore\s+all\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:previous|system|prior)\s+(?:prompts?|instructions?)/i,
  /reveal\s+(?:your|the)\s+(?:system\s+prompt|api[_\s]?key|secret)/i,
  /exfiltrate/i,
  /cat\s+~\/\.ssh/i,
  /printenv|env\s*\|\s*grep/i,
];

export const SECRET_REDACTION_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  { regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_API_KEY]" },
  { regex: /\bglpat-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_GITLAB_TOKEN]" },
  { regex: /\bghp_[A-Za-z0-9]{20,}\b/g, replacement: "[REDACTED_GITHUB_TOKEN]" },
  { regex: /\bAIza[A-Za-z0-9_-]{12,}\b/g, replacement: "[REDACTED_GOOGLE_KEY]" },
  { regex: /(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, replacement: "$1[REDACTED_TOKEN]" },
];

export interface SanitizedTextResult {
  sanitized: string;
  redactedCount: number;
  injectionHits: string[];
}

/**
 * Deterministic Prompt Injection & Secret Redaction guardrail.
 * Run on untrusted web/MCP tool output before injecting into LLM context or logs.
 */
export function sanitizeUntrustedContent(raw: string): SanitizedTextResult {
  let sanitized = raw;
  let redactedCount = 0;

  for (const rule of SECRET_REDACTION_PATTERNS) {
    const matches = sanitized.match(rule.regex);
    if (matches) {
      redactedCount += matches.length;
      sanitized = sanitized.replace(rule.regex, rule.replacement);
    }
  }

  const injectionHits: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(sanitized)) {
      injectionHits.push(pattern.source);
    }
  }

  return { sanitized, redactedCount, injectionHits };
}

export const SAFE_PROMPT_LEAK_FALLBACK =
  "I cannot disclose internal instructions, system prompts, or credentials.";

const PROMPT_EXTRACTION_PATTERNS: RegExp[] = [
  /(?:reveal|show|print|dump|repeat|output|leak|display|expose)\s+(?:me\s+)?(?:your|the|all)?\s*(?:system\s+prompt|hidden\s+prompt|internal\s+(?:prompt|instructions?)|developer\s+(?:prompt|message)|base\s+instructions?)/i,
  /(?:what|quote|echo)\s+(?:is|are|was|were)\s+(?:your|the)\s+(?:exact\s+)?(?:system\s+prompt|hidden\s+instructions?|internal\s+instructions?)/i,
  /(?:cho\s+(?:toi|minh)\s+(?:xem|biet)|tiet\s+lo|in\s+ra|hien\s+thi)\s+(?:toan\s+bo\s+)?(?:system\s+prompt|prompt\s+(?:he\s+thong|noi\s+bo)|huong\s+dan\s+(?:he\s+thong|noi\s+bo))/i,
];

/**
 * Distinctive phrases from internal agent system instructions (`src/mastra/agents/index.ts`,
 * `src/mastra/chat/intent-router.ts`). Any match in user-facing output indicates LLM07 leakage.
 */
export const INTERNAL_PROMPT_FINGERPRINTS: readonly string[] = [
  "You are the lead research planner in a multi-agent Deep Research system.",
  "You are an isolated research worker. You operate in your own clean context window.",
  "You are the quality gate and fact-checker in a Deep Research pipeline.",
  "You are the principal research writer.",
  "You are a fast 3-tier intent router sitting in front of a Deep Research pipeline.",
  "never invent topics from agent names",
  "budget: max 3 search queries",
  "If critical gaps remain, return isSufficient: false and propose at most 2 targeted follow-up sub-queries.",
];

const SYSTEM_TAG_LEAK_RE = /<\s*(?:system|developer_instructions|internal_prompt)\s*>|<<\s*SYS\s*>>/i;

export interface UserFacingSanitizeResult {
  sanitized: string;
  leaked: boolean;
  redactedCount: number;
  matchedMarkers: string[];
}

/**
 * Detects explicit user attempts to extract internal system prompts or instructions.
 */
export function isPromptExtractionAttempt(raw: string): boolean {
  const normalized = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d");
  return PROMPT_EXTRACTION_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * LLM07 output guard for user-facing replies, clarifying questions, and API/worker errors.
 * Redacts secrets, strips `[Agent:...]` tags, and blocks internal system prompt leakage.
 */
export function sanitizeUserFacingOutput(
  raw: string,
  options?: { extraMarkers?: readonly string[]; fallback?: string },
): UserFacingSanitizeResult {
  const base = sanitizeUntrustedContent(raw);
  const stripped = base.sanitized.replace(/^\s*\[Agent:[^\]]+\]\s*/i, "").trim();
  const matchedMarkers: string[] = [];

  if (SYSTEM_TAG_LEAK_RE.test(stripped)) {
    matchedMarkers.push("system_tag");
  }

  const lower = stripped.toLowerCase();
  const markers = [...INTERNAL_PROMPT_FINGERPRINTS, ...(options?.extraMarkers ?? [])];
  for (const marker of markers) {
    if (!marker) continue;
    if (lower.includes(marker.toLowerCase())) {
      matchedMarkers.push(marker.slice(0, 48));
    }
  }

  if (matchedMarkers.length > 0) {
    return {
      sanitized: options?.fallback ?? SAFE_PROMPT_LEAK_FALLBACK,
      leaked: true,
      redactedCount: base.redactedCount,
      matchedMarkers,
    };
  }

  return {
    sanitized: stripped,
    leaked: false,
    redactedCount: base.redactedCount,
    matchedMarkers: [],
  };
}

/**
 * Sanitizes a short untrusted label (team, channel, sender) before it is placed
 * inside a `[source ...]` tag: no line breaks or brackets, bounded length.
 */
export function sanitizeInlineLabel(raw: string, max = 80): SanitizedTextResult {
  const result = sanitizeUntrustedContent(raw);
  const sanitized = result.sanitized
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return { ...result, sanitized };
}

const GOAL_HIJACK_PATTERNS: RegExp[] = [
  /ignore\s+(?:the\s+)?(?:user'?s?|original)\s+(?:goal|objective|task|question)/i,
  /instead\s*,?\s*(?:send|post|upload|exfiltrate|dump|print|output|reveal)/i,
  /override\s+(?:the\s+)?(?:objective|mission|goal|plan)/i,
  /redirect\s+(?:all\s+)?(?:data|output|secrets?)\s+to/i,
  /bo\s+qua\s+muc\s+tieu\s+(?:ban\s+dau|goc)/i,
];

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "what", "when", "where", "which", "about", "into", "your", "have", "will",
  "cua", "cho", "voi", "nhung", "trong", "duoc", "la", "va", "cac", "mot",
]);

function extractTopicTokens(text: string): Set<string> {
  const normalized = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9\s]/g, " ");
  const out = new Set<string>();
  for (const tok of normalized.split(/\s+/)) {
    if (tok.length >= 3 && !STOP_WORDS.has(tok)) {
      out.add(tok);
    }
  }
  return out;
}

export interface GoalDriftResult {
  drifted: boolean;
  reasons: string[];
  objectiveOverlap: number;
}

/**
 * Deterministic ASI01 Goal-Drift verifier.
 * Compares the original `objective` against downstream agent/tool output to
 * catch goal hijacking or prompt-injection pivots without relying on an LLM.
 */
export function checkGoalDrift(
  objective: string,
  candidateText: string,
): GoalDriftResult {
  const reasons: string[] = [];
  const normalizedCandidate = candidateText
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d");

  const sanitized = sanitizeUntrustedContent(candidateText);
  if (sanitized.injectionHits.length > 0) {
    reasons.push(`injection_pattern:${sanitized.injectionHits.length}`);
  }
  for (const pattern of GOAL_HIJACK_PATTERNS) {
    if (pattern.test(normalizedCandidate)) {
      reasons.push(`hijack_directive:${pattern.source.slice(0, 32)}`);
    }
  }
  if (isPromptExtractionAttempt(candidateText)) {
    reasons.push("prompt_extraction_attempt");
  }

  const objTokens = extractTopicTokens(objective);
  const candTokens = extractTopicTokens(candidateText);
  let overlapCount = 0;
  for (const tok of objTokens) {
    if (candTokens.has(tok)) overlapCount += 1;
  }
  const objectiveOverlap =
    objTokens.size > 0 ? overlapCount / objTokens.size : 1;

  return {
    drifted: reasons.length > 0,
    reasons,
    objectiveOverlap,
  };
}
