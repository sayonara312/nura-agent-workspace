/**
 * Redaction of literal secrets in MCP server definitions, and the reverse step:
 * restoring a `__REDACTED__` value from the stored config on update/import.
 */
import {
  SECRET_REDACTION_PATTERNS,
  sanitizeUntrustedContent,
} from "../security/prompt-guard";

export const REDACTED_SECRET_PLACEHOLDER = "__REDACTED__";

const SAFE_PLACEHOLDER_VALUE_RE = /^(?:(?:Bearer|Basic|Token)\s+)?\$\{[A-Z0-9_]+\}$/i;
const SECRET_KEY_RE = /token|key|secret|password|passwd|auth|credential/i;
/** `--key=value`, `KEY=value`, or `Header: value`. */
const ASSIGNMENT_RE = /^([\w.-]+)(=|:(?!\/\/)\s*)([\s\S]+)$/;
/** Password inside `scheme://user:password@host`. */
const URL_PASSWORD_RE = /([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)([^\s/]+)@/gi;
/** Password inside `Server=x;Password=y` style connection strings. */
const KV_PASSWORD_RE = /(\b(?:password|passwd|pwd)=)([^;&\s]+)/gi;

/** A stored secret cannot be reused; the caller has to enter it again. */
export class McpRedactedValueError extends Error {
  constructor(field: string, message?: string) {
    super(
      message ??
        `Cannot restore a "${REDACTED_SECRET_PLACEHOLDER}" value in ${field}: it does not match the stored configuration. Enter the real value again.`,
    );
    this.name = "McpRedactedValueError";
  }
}

function isPlaceholder(value: string): boolean {
  return SAFE_PLACEHOLDER_VALUE_RE.test(value.trim());
}

function hasKnownSecret(value: string): boolean {
  return sanitizeUntrustedContent(value).redactedCount > 0;
}

function redactPasswords(value: string): string {
  return value
    .replace(URL_PASSWORD_RE, (match, prefix: string, password: string) =>
      isPlaceholder(password) ? match : `${prefix}${REDACTED_SECRET_PLACEHOLDER}@`,
    )
    .replace(KV_PASSWORD_RE, (match, prefix: string, password: string) =>
      isPlaceholder(password) ? match : `${prefix}${REDACTED_SECRET_PLACEHOLDER}`,
    );
}

function redactQuery(url: string, shouldRedact: (key: string) => boolean): string {
  const queryAt = url.indexOf("?");
  if (queryAt < 0) return url;
  const query = url
    .slice(queryAt + 1)
    .split("&")
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq < 0) return hasKnownSecret(part) ? REDACTED_SECRET_PLACEHOLDER : part;
      const key = part.slice(0, eq);
      const value = part.slice(eq + 1);
      if (!value || isPlaceholder(value) || !(shouldRedact(key) || hasKnownSecret(value))) {
        return part;
      }
      return `${key}=${REDACTED_SECRET_PLACEHOLDER}`;
    })
    .join("&");
  return `${url.slice(0, queryAt + 1)}${query}`;
}

/** Redacts every literal query parameter value, plus passwords and known tokens. */
export function redactMcpUrl(url: string): string {
  if (isPlaceholder(url)) return url;
  let out = redactQuery(redactPasswords(url), () => true);
  for (const { regex } of SECRET_REDACTION_PATTERNS) {
    out = out.replace(regex, REDACTED_SECRET_PLACEHOLDER);
  }
  return out;
}

function redactArg(arg: string): string {
  if (isPlaceholder(arg)) return arg;
  const assignment = ASSIGNMENT_RE.exec(arg);
  if (assignment) {
    const [, key, separator, value] = assignment;
    if (SECRET_KEY_RE.test(key)) {
      return isPlaceholder(value) ? arg : `${key}${separator}${REDACTED_SECRET_PLACEHOLDER}`;
    }
    // e.g. `--env=API_TOKEN=abc` or `--header=Authorization: abc`.
    if (separator === "=") return `${key}=${redactArg(value)}`;
  }
  if (hasKnownSecret(arg)) return REDACTED_SECRET_PLACEHOLDER;
  const out = redactPasswords(arg);
  return out.includes("://") ? redactQuery(out, (key) => SECRET_KEY_RE.test(key)) : out;
}

export function redactMcpArgs(args: readonly string[]): string[] {
  return args.map((arg, i) => {
    const flag = args[i - 1] ?? "";
    const followsSecretFlag =
      flag.startsWith("-") && !flag.includes("=") && SECRET_KEY_RE.test(flag);
    if (followsSecretFlag && !arg.startsWith("--") && !isPlaceholder(arg)) {
      return REDACTED_SECRET_PLACEHOLDER;
    }
    return redactArg(arg);
  });
}

export function restoreRedactedUrl(incoming: string, previous?: string): string {
  if (!incoming.includes(REDACTED_SECRET_PLACEHOLDER)) return incoming;
  if (previous !== undefined && redactMcpUrl(previous) === incoming) return previous;
  throw new McpRedactedValueError("url");
}

export function restoreRedactedArgs(
  incoming: readonly string[],
  previous: readonly string[] = [],
): string[] {
  const redacted = redactMcpArgs(previous);
  return incoming.map((arg, i) => {
    if (!arg.includes(REDACTED_SECRET_PLACEHOLDER)) return arg;
    const same = redacted.flatMap((value, j) => (value === arg ? [j] : []));
    // A bare placeholder is identified only by the argument preceding it.
    let picks = same.filter((j) => redacted[j - 1] === incoming[i - 1]);
    if (picks.length === 0 && arg !== REDACTED_SECRET_PLACEHOLDER) picks = same;
    if (new Set(picks.map((j) => previous[j])).size === 1) return previous[picks[0]];
    if (picks.includes(i)) return previous[i];
    throw new McpRedactedValueError(`args[${i}]`);
  });
}

/** Restores `headers` / `env` values by key. */
export function restoreRedactedRecord(
  incoming: Record<string, string>,
  previous: Record<string, string>,
  field: "headers" | "env",
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (!value.includes(REDACTED_SECRET_PLACEHOLDER)) {
      out[key] = value;
    } else if (value === REDACTED_SECRET_PLACEHOLDER && Object.hasOwn(previous, key)) {
      out[key] = previous[key];
    } else {
      throw new McpRedactedValueError(`${field}.${key}`);
    }
  }
  return out;
}

export function redactMcpRecord(
  record?: Record<string, string>,
): Record<string, string> | undefined {
  if (!record || Object.keys(record).length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = isPlaceholder(v) ? v.trim() : REDACTED_SECRET_PLACEHOLDER;
  }
  return out;
}
