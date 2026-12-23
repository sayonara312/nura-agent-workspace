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
