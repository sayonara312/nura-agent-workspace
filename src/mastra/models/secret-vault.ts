import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type SecretStoreMode = "env" | "vault";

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
