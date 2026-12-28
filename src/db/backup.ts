/**
 * One copy of the local database a day, next to it in `backups/`, the last seven kept.
 * `VACUUM INTO` writes a complete, consistent file even while Nura is being used.
 * To restore: stop Nura, delete any `-wal` and `-shm` files next to the database, and copy
 * the chosen file over it.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { client, getDatabaseUrl } from "./index";

const KEEP = 7;
const NAME = /^nura-\d{4}-\d{2}-\d{2}\.db$/;

/** Null when the database is remote or in memory: there is no local file to copy. */
export function backupDir(): string | null {
  const url = getDatabaseUrl();
  if (!url.startsWith("file:") || url.includes(":memory:")) return null;
  const file = url.replace(/^file:/, "").split("?")[0];
  return path.join(/*turbopackIgnore: true*/ path.dirname(path.resolve(/*turbopackIgnore: true*/ process.cwd(), file)), "backups");
}

export function listBackups(): string[] {
  const dir = backupDir();
  if (!dir || !fs.existsSync(/*turbopackIgnore: true*/ dir)) return [];
  return fs.readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => NAME.test(f)).sort().reverse();
}

/** `day` is YYYY-MM-DD in the user's time zone. Without `force`, a day already saved is left alone. */
export async function backupDatabase(day: string, force = false): Promise<boolean> {
  const dir = backupDir();
  const name = `nura-${day}.db`;
  if (!dir || !NAME.test(name)) return false;
  const target = path.join(/*turbopackIgnore: true*/ dir, name);
  if (!force && fs.existsSync(target)) return false;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const draft = path.join(/*turbopackIgnore: true*/ dir, `.${name}.${crypto.randomUUID()}`);
  try {
    await client.execute({ sql: "VACUUM INTO ?", args: [draft] });
    fs.chmodSync(draft, 0o600);
    // A copy that cannot be opened is worse than none, because it would be trusted.
    // Attached, not opened directly: libsql keeps a file it opened locked after close() until
    // garbage collection, and Windows cannot rename or delete a locked file. DETACH frees it now.
    const checker = createClient({ url: ":memory:" });
    try {
      await checker.execute({ sql: "ATTACH DATABASE ? AS made", args: [draft] });
      const { rows } = await checker.execute("PRAGMA made.integrity_check");
      const [made, source] = await Promise.all([
        checker.execute("SELECT count(*) AS n FROM made.sqlite_master WHERE type = 'table'"),
        client.execute("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'"),
      ]);
      if (String(rows[0]?.integrity_check) !== "ok" || made.rows[0].n !== source.rows[0].n) throw new Error("The backup did not pass its integrity check.");
    } finally {
      // Fails only when the attach did; that error is the one worth reporting.
      await checker.execute("DETACH DATABASE made").catch(() => undefined);
      checker.close();
    }
    fs.renameSync(draft, target);
  } finally {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(draft + suffix, { force: true });
  }
  // A clock that was once wrong leaves later dates behind; the copy just made always stays.
  for (const old of listBackups().filter((f) => f !== name).slice(KEEP - 1)) fs.rmSync(path.join(/*turbopackIgnore: true*/ dir, old), { force: true });
  return true;
}
