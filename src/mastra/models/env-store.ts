import fs from "node:fs";
import path from "node:path";
import {
  getProviderDefinition,
  listProviderDefinitions,
  type ProviderId,
} from "./registry";

const CONTROL_CHAR_RE = /[\r\n\0]/;

function getEnvLocalPath(): string {
  return path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    process.env.NURA_ENV_LOCAL_PATH ?? ".env.local",
  );
}

/**
 * Strict allowlist derived from PROVIDER_DEFINITIONS so callers can never
 * write arbitrary environment variables to `.env.local` or `process.env`.
 */
export function getAllowedProviderEnvVars(): Set<string> {
  const allowed = new Set<string>();
  for (const def of listProviderDefinitions()) {
    allowed.add(def.envVar);
    if (def.baseUrlEnvVar) {
      allowed.add(def.baseUrlEnvVar);
    }
  }
  return allowed;
}

function validateEnvValue(value: string, isBaseUrl: boolean): string {
  const trimmed = value.trim();
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error("Value contains invalid control characters.");
  }
  if (isBaseUrl && trimmed.length > 0) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error("Base URL must be a valid http:// or https:// URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Base URL must use http:// or https:// scheme.");
    }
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
 * Safely updates or removes allowlisted provider env vars in `.env.local`
 * and updates `process.env` immediately so changes apply without restart.
 */
export function upsertProviderEnvVars(
  providerId: ProviderId,
  updates: {
    apiKey?: string | null;
    baseUrl?: string | null;
  },
): { updatedFields: string[]; clearedFields: string[] } {
  const def = getProviderDefinition(providerId);
  if (!def) {
    throw new Error(`Unknown provider: ${providerId}`);
  }

  const allowed = getAllowedProviderEnvVars();
  const patch = new Map<string, string | null>();
  const updatedFields: string[] = [];
  const clearedFields: string[] = [];

  if (updates.apiKey !== undefined && !def.requiresBaseUrlOnly) {
    if (!allowed.has(def.envVar)) {
      throw new Error(`Disallowed env var: ${def.envVar}`);
    }
    if (updates.apiKey === null || updates.apiKey.trim() === "") {
      patch.set(def.envVar, null);
      clearedFields.push("apiKey");
    } else {
      patch.set(def.envVar, validateEnvValue(updates.apiKey, false));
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
      patch.set(def.baseUrlEnvVar, validateEnvValue(updates.baseUrl, true));
      updatedFields.push("baseUrl");
    }
  }

  if (patch.size === 0) {
    return { updatedFields, clearedFields };
  }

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

  return { updatedFields, clearedFields };
}
