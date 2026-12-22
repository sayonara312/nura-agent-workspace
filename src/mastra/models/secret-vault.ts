import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type SecretStoreMode = "env" | "vault";

export interface VaultHydrationResult {
  mode: SecretStoreMode;
  hydratedKeys: string[];
  skippedKeys: string[];
}

export class SecretVaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretVaultError";
  }
}

interface EncryptedEntry {
  iv: string; // base64, 12 bytes
  tag: string; // base64, 16 bytes
  ciphertext: string; // base64
  updatedAt: string;
}

interface VaultFileShape {
  version: 1;
  entries: Record<string, EncryptedEntry>;
}

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;

function getVaultPath(): string {
  return path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    process.env.NURA_VAULT_PATH ?? "data/secrets.vault.json",
  );
}

export function resolveSecretStoreMode(): SecretStoreMode {
  const raw = (process.env.SECRET_STORE_MODE ?? "").trim().toLowerCase();
  if (!raw || raw === "env") return "env";
  if (raw === "vault") return "vault";
  throw new SecretVaultError(
    `Unsupported SECRET_STORE_MODE="${raw}". Expected "env" or "vault".`,
  );
}

function parseMasterKey(): Buffer {
  const raw = process.env.NURA_VAULT_MASTER_KEY?.trim() ?? "";
  if (!raw) {
    throw new SecretVaultError(
      'SECRET_STORE_MODE="vault" requires NURA_VAULT_MASTER_KEY (32-byte hex or base64). Refusing to fall back to plaintext.',
    );
  }
  const key = /^[0-9a-f]{64}$/i.test(raw)
    ? Buffer.from(raw, "hex")
    : Buffer.from(raw, "base64");
  if (key.length !== KEY_BYTES) {
    throw new SecretVaultError(
      `NURA_VAULT_MASTER_KEY must decode to exactly ${KEY_BYTES} bytes (got ${key.length}).`,
    );
  }
  return key;
}

export function encryptSecret(plaintext: string, masterKey: Buffer): EncryptedEntry {
  if (masterKey.length !== KEY_BYTES) {
    throw new SecretVaultError(`Master key must be ${KEY_BYTES} bytes.`);
  }
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, masterKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    updatedAt: new Date().toISOString(),
  };
}

export function decryptSecret(entry: EncryptedEntry, masterKey: Buffer): string {
  if (masterKey.length !== KEY_BYTES) {
    throw new SecretVaultError(`Master key must be ${KEY_BYTES} bytes.`);
  }
  try {
    const iv = Buffer.from(entry.iv, "base64");
    const tag = Buffer.from(entry.tag, "base64");
    const ciphertext = Buffer.from(entry.ciphertext, "base64");
    const decipher = crypto.createDecipheriv(ALGORITHM, masterKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretVaultError(
      "Vault decryption failed: invalid master key or tampered ciphertext.",
    );
  }
}

function readVaultFile(): VaultFileShape {
  const vaultPath = getVaultPath();
  if (!fs.existsSync(vaultPath)) {
    return { version: 1, entries: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(vaultPath, "utf8")) as Partial<VaultFileShape>;
    if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== "object") {
      throw new Error("Invalid vault file format");
    }
    return { version: 1, entries: parsed.entries };
  } catch (err) {
    if (err instanceof SecretVaultError) throw err;
    throw new SecretVaultError("Vault file is corrupted or unreadable.");
  }
}

function writeVaultFile(vault: VaultFileShape): void {
  const vaultPath = getVaultPath();
  const dir = path.dirname(vaultPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(vaultPath, JSON.stringify(vault, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
}

/**
 * Writes/deletes encrypted entries in the AES-256-GCM vault and hot-applies
 * decrypted values to `process.env` in-memory (no plaintext written to disk).
 */
export function upsertVaultSecrets(patch: Map<string, string | null>): void {
  const masterKey = parseMasterKey();
  const vault = readVaultFile();

  for (const [envVar, value] of patch.entries()) {
    if (value === null) {
      delete vault.entries[envVar];
      delete process.env[envVar];
    } else {
      vault.entries[envVar] = encryptSecret(value, masterKey);
      process.env[envVar] = value;
    }
  }

  writeVaultFile(vault);
}

export function getVaultEntryMeta(envVar: string): { exists: boolean; updatedAt: string | null } {
  const vaultPath = getVaultPath();
  if (!fs.existsSync(vaultPath)) {
    return { exists: false, updatedAt: null };
  }
  try {
    const vault = readVaultFile();
    const entry = vault.entries[envVar];
    return entry
      ? { exists: true, updatedAt: entry.updatedAt }
      : { exists: false, updatedAt: null };
  } catch {
    return { exists: false, updatedAt: null };
  }
}

export function resolveSecretSource(envVar: string): "vault" | "env" | "unset" {
  const mode = resolveSecretStoreMode();
  if (mode === "vault" && getVaultEntryMeta(envVar).exists) {
    return "vault";
  }
  const raw = process.env[envVar]?.trim();
  return raw ? "env" : "unset";
}

let vaultHydrated = false;
let lastHydratedVaultPath: string | null = null;
let lastHydrationResult: VaultHydrationResult | null = null;

/**
 * Resets the per-process hydration guard (for tests simulating a restart).
 */
export function resetVaultHydrationForTest(): void {
  vaultHydrated = false;
  lastHydratedVaultPath = null;
  lastHydrationResult = null;
}

/**
 * Hydrates encrypted entries from `secrets.vault.json` into `process.env`.
 *
 * Precedence rule: explicit non-empty `process.env` values take precedence over
 * vault entries during startup hydration (they are preserved and recorded in
 * `skippedKeys`).
 *
 * Fail-closed contract:
 * - `SECRET_STORE_MODE="env"` (or unset): immediate no-op.
 * - `SECRET_STORE_MODE="vault"`: validates `NURA_VAULT_MASTER_KEY`, parses the
 *   vault file, and decrypts every entry up front before mutating `process.env`
 *   so any 1-bit tamper or wrong key throws `SecretVaultError` atomically.
 * - Idempotent when called repeatedly for the same vault path.
 */
export function hydrateVaultSecrets(): VaultHydrationResult {
  const mode = resolveSecretStoreMode();
  if (mode === "env") {
    return { mode: "env", hydratedKeys: [], skippedKeys: [] };
  }

  const vaultPath = getVaultPath();
  if (vaultHydrated && lastHydratedVaultPath === vaultPath && lastHydrationResult) {
    return lastHydrationResult;
  }

  const masterKey = parseMasterKey();
  const vault = readVaultFile();

  // Decrypt all entries before applying any so a single tampered entry fails
  // atomically with zero partial mutation to process.env.
  const decryptedEntries: Array<[string, string]> = [];
  for (const [envVar, entry] of Object.entries(vault.entries)) {
    const plaintext = decryptSecret(entry, masterKey);
    decryptedEntries.push([envVar, plaintext]);
  }

  const hydratedKeys: string[] = [];
  const skippedKeys: string[] = [];

  for (const [envVar, plaintext] of decryptedEntries) {
    if (process.env[envVar]?.trim()) {
      skippedKeys.push(envVar);
      continue;
    }
    process.env[envVar] = plaintext;
    hydratedKeys.push(envVar);
  }

  const result: VaultHydrationResult = {
    mode: "vault",
    hydratedKeys,
    skippedKeys,
  };
  vaultHydrated = true;
  lastHydratedVaultPath = vaultPath;
  lastHydrationResult = result;
  return result;
}
