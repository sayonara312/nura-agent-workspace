import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";

export class VersionConflictError extends Error {
  readonly currentVersion: number;
  constructor(storeName: string, currentVersion: number) {
    super(
      `Conflict: ${storeName} was updated to version ${currentVersion}. Please reload and retry.`,
    );
    this.name = "VersionConflictError";
    this.currentVersion = currentVersion;
  }
}

export interface VersionedEnvelope<T> {
  version: number;
  updatedAt: string | null;
  data: T;
}

export interface VersionedJsonStoreOptions<TFile extends { version: number; updatedAt: string | null }> {
  storeName: string;
  resolvePath: () => string;
  schema: z.ZodType<TFile>;
  createEmpty: () => TFile;
  normalize?: (parsed: TFile) => TFile;
}

export interface VersionedJsonStore<TFile extends { version: number; updatedAt: string | null }> {
  load: () => TFile;
  mutate: (
    updater: (current: TFile) => Omit<TFile, "version" | "updatedAt">,
    expectedVersion?: number,
  ) => TFile;
}

/**
 * Shared atomic JSON persistence with optimistic concurrency (`expectedVersion`),
 * Zod schema validation, and safe fallback on malformed/missing files.
 */
export function createVersionedJsonStore<
  TFile extends { version: number; updatedAt: string | null },
>(options: VersionedJsonStoreOptions<TFile>): VersionedJsonStore<TFile> {
  const load = (): TFile => {
    const filePath = options.resolvePath();
    if (!fs.existsSync(filePath)) {
      return options.createEmpty();
    }

    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const json: unknown = JSON.parse(raw);
      const parsed = options.schema.safeParse(json);
      if (!parsed.success) {
        console.warn(
          `[${options.storeName}] Malformed config file, falling back to defaults:`,
          parsed.error.issues[0]?.message,
        );
        return options.createEmpty();
      }
      return options.normalize ? options.normalize(parsed.data) : parsed.data;
    } catch (err) {
      console.warn(
        `[${options.storeName}] Failed to read config file, falling back to defaults:`,
        err instanceof Error ? err.message : String(err),
      );
      return options.createEmpty();
    }
  };

  const writeAtomic = (next: TFile): TFile => {
    const filePath = options.resolvePath();
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
    return next;
  };

  const mutate = (
    updater: (current: TFile) => Omit<TFile, "version" | "updatedAt">,
    expectedVersion?: number,
  ): TFile => {
    const current = load();
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      throw new VersionConflictError(options.storeName, current.version);
    }
    const updatedFields = updater(current);
    const nextFile = {
      ...updatedFields,
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
    } as TFile;
    return writeAtomic(nextFile);
  };

  return { load, mutate };
}
