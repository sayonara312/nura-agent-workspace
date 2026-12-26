import { redactSecrets } from "@/mastra/models/registry";

const MAX_REDACT_DEPTH = 12;

function redactInner(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") {
    return redactSecrets(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (depth >= MAX_REDACT_DEPTH || seen.has(value)) {
    return value;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactInner(item, depth + 1, seen));
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = redactInner(v, depth + 1, seen);
  }
  return out;
}

/**
 * Recursively redacts known secret patterns inside strings, arrays, and plain
 * objects while keeping non-secret structure intact and guarding against cycles.
 */
export function redactUnknown<T>(value: T): T {
  return redactInner(value, 0, new WeakSet<object>()) as T;
}
