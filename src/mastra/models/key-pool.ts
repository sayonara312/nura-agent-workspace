import crypto from "node:crypto";
import type { ProviderErrorClass } from "./registry";

export type PoolKeyState = "active" | "cooldown" | "auth_failed";

export interface PoolKeySlot {
  index: number;
  keyHash: string;
  hint: string;
  rawKey: string;
  state: PoolKeyState;
  consecutiveFailures: number;
  lastErrorClass: ProviderErrorClass | null;
  cooldownUntilMs: number | null;
}

export interface PublicPoolKeyStatus {
  index: number;
  keyHash: string;
  hint: string;
  state: PoolKeyState;
  consecutiveFailures: number;
  lastErrorClass: ProviderErrorClass | null;
  cooldownRemainingMs: number;
}

interface MutableKeyHealth {
  state: PoolKeyState;
  consecutiveFailures: number;
  lastErrorClass: ProviderErrorClass | null;
  cooldownUntilMs: number | null;
}

export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
export const DEFAULT_TRANSIENT_COOLDOWN_MS = 15_000;

const keyHealthMap = new Map<string, MutableKeyHealth>();

function hashKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex").slice(0, 12);
}

function healthStoreKey(providerId: string, keyHash: string): string {
  return `${providerId}:${keyHash}`;
}

export function maskPoolKeyHint(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

/**
 * Parses raw API keys from environment variables.
 * Supports either a single key in `envVar`, comma-separated keys in `envVar`,
 * or an optional `<envVar>_POOL` variable containing comma/newline-separated keys.
 * Deduplicates while preserving declared order.
 */
export function parseRawKeyPool(envVar: string): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];

  const pushSplit = (raw: string | undefined) => {
    if (!raw) return;
    for (const part of raw.split(/[,\r\n]+/)) {
      const clean = part.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      keys.push(clean);
    }
  };

  pushSplit(process.env[envVar]);
  pushSplit(process.env[`${envVar}_POOL`]);
  return keys;
}

function resolveKeyHealth(
  providerId: string,
  keyHash: string,
  nowMs: number,
): MutableKeyHealth {
  const storeKey = healthStoreKey(providerId, keyHash);
  let health = keyHealthMap.get(storeKey);
  if (!health) {
    health = {
      state: "active",
      consecutiveFailures: 0,
      lastErrorClass: null,
      cooldownUntilMs: null,
    };
    keyHealthMap.set(storeKey, health);
  }
  if (
    health.state === "cooldown" &&
    health.cooldownUntilMs !== null &&
    nowMs >= health.cooldownUntilMs
  ) {
    health.state = "active";
    health.cooldownUntilMs = null;
  }
  return health;
}

export function getProviderKeyPool(
  providerId: string,
  envVar: string,
  nowMs: number = Date.now(),
): PoolKeySlot[] {
  const rawKeys = parseRawKeyPool(envVar);
  return rawKeys.map((rawKey, index) => {
    const keyHash = hashKey(rawKey);
    const health = resolveKeyHealth(providerId, keyHash, nowMs);
    return {
      index,
      keyHash,
      hint: maskPoolKeyHint(rawKey),
      rawKey,
      state: health.state,
      consecutiveFailures: health.consecutiveFailures,
      lastErrorClass: health.lastErrorClass,
      cooldownUntilMs: health.cooldownUntilMs,
    };
  });
}

/**
 * Returns executable keys ordered so active keys are tried first.
 * Keys in `auth_failed` or active `cooldown` are skipped.
 */
export function getAvailablePoolKeys(
  providerId: string,
  envVar: string,
  nowMs: number = Date.now(),
): PoolKeySlot[] {
  return getProviderKeyPool(providerId, envVar, nowMs).filter(
    (slot) => slot.state === "active",
  );
}

/**
 * Returns the primary raw key (first active key, or first configured key as fallback
 * for status/hint display). Never logs or returns in public status payloads.
 */
export function getPrimaryActiveKey(
  providerId: string,
  envVar: string,
  nowMs: number = Date.now(),
): PoolKeySlot | null {
  const pool = getProviderKeyPool(providerId, envVar, nowMs);
  if (pool.length === 0) return null;
  return pool.find((k) => k.state === "active") ?? null;
}

export function hasAnyAvailablePoolKey(
  providerId: string,
  envVar: string,
  nowMs: number = Date.now(),
): boolean {
  const pool = getProviderKeyPool(providerId, envVar, nowMs);
  if (pool.length === 0) return false;
  return pool.some((k) => k.state === "active");
}

export function recordPoolKeySuccess(providerId: string, keyHash: string): void {
  const storeKey = healthStoreKey(providerId, keyHash);
  keyHealthMap.set(storeKey, {
    state: "active",
    consecutiveFailures: 0,
    lastErrorClass: null,
    cooldownUntilMs: null,
  });
}

export function recordPoolKeyFailure(
  providerId: string,
  keyHash: string,
  errorClass: ProviderErrorClass,
  options?: {
    nowMs?: number;
    rateLimitCooldownMs?: number;
    transientCooldownMs?: number;
  },
): MutableKeyHealth {
  const nowMs = options?.nowMs ?? Date.now();
  const rateLimitCooldownMs =
    options?.rateLimitCooldownMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  const transientCooldownMs =
    options?.transientCooldownMs ?? DEFAULT_TRANSIENT_COOLDOWN_MS;

  const health = resolveKeyHealth(providerId, keyHash, nowMs);
  health.consecutiveFailures += 1;
  health.lastErrorClass = errorClass;

  if (errorClass === "auth") {
    health.state = "auth_failed";
    health.cooldownUntilMs = null;
  } else if (errorClass === "rate_limit") {
    health.state = "cooldown";
    health.cooldownUntilMs = nowMs + rateLimitCooldownMs;
  } else if (errorClass === "timeout" || errorClass === "server" || errorClass === "network") {
    if (health.consecutiveFailures >= 2) {
      health.state = "cooldown";
      health.cooldownUntilMs = nowMs + transientCooldownMs;
    }
  }

  return { ...health };
}

/**
 * Returns strictly redacted pool key metadata safe for API responses and UI.
 */
export function listPublicKeyPoolStatuses(
  providerId: string,
  envVar: string,
  nowMs: number = Date.now(),
): PublicPoolKeyStatus[] {
  return getProviderKeyPool(providerId, envVar, nowMs).map((slot) => ({
    index: slot.index,
    keyHash: slot.keyHash,
    hint: slot.hint,
    state: slot.state,
    consecutiveFailures: slot.consecutiveFailures,
    lastErrorClass: slot.lastErrorClass,
    cooldownRemainingMs:
      slot.state === "cooldown" && slot.cooldownUntilMs !== null
        ? Math.max(0, slot.cooldownUntilMs - nowMs)
        : 0,
  }));
}

export function resetProviderKeyPool(providerId: string): void {
  const prefix = `${providerId}:`;
  for (const key of keyHealthMap.keys()) {
    if (key.startsWith(prefix)) {
      keyHealthMap.delete(key);
    }
  }
}

export function resetAllKeyPools(): void {
  keyHealthMap.clear();
}
