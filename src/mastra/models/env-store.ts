import fs from "node:fs";
import path from "node:path";
import {
  getAllAllowedEnvVars,
  getCredentialDefinition,
  type ExternalCredentialId,
} from "./credentials";
import { getProviderDefinition } from "./registry";
import {
  resolveSecretStoreMode,
  upsertVaultSecrets,
  type SecretStoreMode,
} from "./secret-vault";
import { validateProviderBaseUrl } from "./ssrf-guard";

const CONTROL_CHAR_RE = /[\r\n\0]/;

function getEnvLocalPath(): string {
  return path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    process.env.NURA_ENV_LOCAL_PATH ?? ".env.local",
  );
}

/**
 * Strict allowlist derived from Unified Credential Registry so callers can never
 * write arbitrary environment variables to `.env.local`, vault, or `process.env`.
 */
export function getAllowedProviderEnvVars(): Set<string> {
  return getAllAllowedEnvVars();
}

function validateEnvValue(
  value: string,
  isBaseUrl: boolean,
  allowLocal: boolean,
): string {
  const trimmed = value.trim();
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error("Value contains invalid control characters.");
  }
  if (isBaseUrl && trimmed.length > 0) {
    const checked = validateProviderBaseUrl(trimmed, { allowLocal });
    if (!checked.ok) {
      throw new Error(checked.error);
    }
    return checked.normalized;
  }
  return trimmed;
}

function formatEnvLine(key: string, value: string): string {
  if (/[\s#"']/.test(value)) {
    const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return `${key}="${escaped}"`;
  }
  return `${key}=${value}`;
}

/**
 * Shared `.env.local` writer with strict allowlist + control-char guard +
 * mode `0o600` + immediate `process.env` hot-apply.
 */
export function upsertEnvLocalFile(
  patch: Map<string, string | null>,
  allowedVars: Set<string>,
): string[] {
  const updated: string[] = [];
  for (const [key, val] of patch.entries()) {
    if (!allowedVars.has(key)) {
      throw new Error(`Disallowed env var: ${key}`);
    }
    if (val !== null && CONTROL_CHAR_RE.test(val)) {
      throw new Error(`Value contains invalid control characters: ${key}`);
    }
  }
  if (patch.size === 0) return updated;

  const envPath = getEnvLocalPath();
  const existingLines = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, "utf8").split(/\r?\n/)
    : [];

  const written = new Set<string>();
  const nextLines: string[] = [];

  for (const line of existingLines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/);
    const key = match?.[1];
    if (key && patch.has(key)) {
      if (written.has(key)) continue;
      written.add(key);
      const nextVal = patch.get(key);
      if (nextVal !== null && nextVal !== undefined) {
        nextLines.push(formatEnvLine(key, nextVal));
        updated.push(key);
      }
      continue;
    }
    nextLines.push(line);
  }

  for (const [key, val] of patch.entries()) {
    if (!written.has(key) && val !== null) {
      if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== "") {
        nextLines.push("");
      }
      nextLines.push(formatEnvLine(key, val));
      updated.push(key);
    }
  }

  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === "") {
    nextLines.pop();
  }

  fs.writeFileSync(
    envPath,
    nextLines.length > 0 ? nextLines.join("\n") + "\n" : "",
    { encoding: "utf8", mode: 0o600 },
  );

  // Hot-apply in current Node.js process without requiring restart.
  for (const [key, val] of patch.entries()) {
    if (val === null) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }

  return updated;
}

/**
 * Safely updates or removes allowlisted credential env vars.
 * Routes writes to the AES-256-GCM encrypted vault when `SECRET_STORE_MODE=vault`,
 * or to `.env.local` (mode `0o600`) when `SECRET_STORE_MODE=env` (default).
 * Updates `process.env` immediately so changes apply without restart.
 */
export function upsertProviderEnvVars(
  providerId: ExternalCredentialId,
  updates: {
    apiKey?: string | null;
    baseUrl?: string | null;
  },
): { updatedFields: string[]; clearedFields: string[]; storeMode: SecretStoreMode } {
  const def = getCredentialDefinition(providerId);
  if (!def) {
    throw new Error(`Unknown credential: ${providerId}`);
  }

  const storeMode = resolveSecretStoreMode();
  const allowed = getAllAllowedEnvVars();
  const patch = new Map<string, string | null>();
  const updatedFields: string[] = [];
  const clearedFields: string[] = [];

  const providerDef =
    def.category === "llm" ? getProviderDefinition(def.id) : null;
  const allowLocal = Boolean(providerDef?.allowLocal || providerDef?.local);

  if (updates.apiKey !== undefined && !def.requiresBaseUrlOnly) {
    if (!allowed.has(def.envVar)) {
      throw new Error(`Disallowed env var: ${def.envVar}`);
    }
    if (updates.apiKey === null || updates.apiKey.trim() === "") {
      patch.set(def.envVar, null);
      clearedFields.push("apiKey");
    } else {
      patch.set(def.envVar, validateEnvValue(updates.apiKey, false, allowLocal));
      updatedFields.push("apiKey");
    }
  }

  if (updates.baseUrl !== undefined && def.baseUrlEnvVar) {
    if (!allowed.has(def.baseUrlEnvVar)) {
      throw new Error(`Disallowed env var: ${def.baseUrlEnvVar}`);
    }
    if (updates.baseUrl === null || updates.baseUrl.trim() === "") {
      patch.set(def.baseUrlEnvVar, null);
      clearedFields.push("baseUrl");
    } else {
      patch.set(def.baseUrlEnvVar, validateEnvValue(updates.baseUrl, true, allowLocal));
      updatedFields.push("baseUrl");
    }
  }

  if (patch.size === 0) {
    return { updatedFields, clearedFields, storeMode };
  }

  if (storeMode === "vault") {
    upsertVaultSecrets(patch);
    return { updatedFields, clearedFields, storeMode };
  }

  upsertEnvLocalFile(patch, allowed);
  return { updatedFields, clearedFields, storeMode };
}
