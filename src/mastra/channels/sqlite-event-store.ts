/**
 * Durable SQLite-backed implementation of `ChannelEventStore`.
 *
 * Uses Node's built-in synchronous `node:sqlite` (`DatabaseSync`) so it satisfies
 * the synchronous `ChannelEventStore` contract with zero edits to
 * `ChannelDispatcher` or `ChannelSupervisor`, while persisting
 * `(connection_id, external_event_id)` dedup state across worker restarts in the
 * same SQLite database file as Drizzle/LibSQL (`channel_inbound_events` table).
 */
import fs from "node:fs";
import path from "node:path";
import type { ChannelEventStore } from "./types";

interface StatementRunResult {
  changes: number | bigint;
}

interface SqliteStatementLike {
  run(...params: Array<string | number>): StatementRunResult;
  get(...params: Array<string | number>): Record<string, unknown> | undefined;
}

interface DatabaseSyncLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (filename: string) => DatabaseSyncLike;
}

const DEFAULT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 50_000;

function loadDatabaseSync(): new (filename: string) => DatabaseSyncLike {
  // `getBuiltinModule` also works inside bundled (Next.js) server builds.
  const mod = process.getBuiltinModule?.("node:sqlite") as NodeSqliteModule | undefined;
  if (!mod || typeof mod.DatabaseSync !== "function") {
    throw new Error(
      "Built-in node:sqlite (DatabaseSync) is unavailable in this Node.js runtime. Upgrade to Node 22.5+ or use InMemoryChannelEventStore.",
    );
  }
  return mod.DatabaseSync;
}

/**
 * Resolves a local SQLite filesystem path from explicit `dbPath`,
 * `CHANNEL_EVENT_STORE_DB_PATH`, or `DATABASE_URL` (`file:...`).
 * Fails closed for remote `libsql://` / `https://` URLs without a local override.
 */
export function resolveChannelEventStoreDbPath(options?: {
  dbPath?: string;
  env?: Record<string, string | undefined>;
}): string {
  const env = options?.env ?? process.env;
  const candidate = (
    options?.dbPath ??
    env.CHANNEL_EVENT_STORE_DB_PATH ??
    env.DATABASE_URL ??
    "file:./data/nura.db"
  ).trim();

  if (!candidate) {
    throw new Error("Channel event store database path must not be empty.");
  }

  if (candidate === ":memory:") {
    return ":memory:";
  }

  if (candidate.startsWith("file:")) {
    const raw = candidate.slice("file:".length);
    if (!raw) {
      throw new Error(`Invalid SQLite file URL: "${candidate}"`);
    }
    return path.resolve(/*turbopackIgnore: true*/ process.cwd(), raw);
  }

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    throw new Error(
      `Unsupported remote database URL for SqliteChannelEventStore: "${candidate}". Set CHANNEL_EVENT_STORE_DB_PATH to a local SQLite file path.`,
    );
  }

  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), candidate);
}

export interface SqliteChannelEventStoreOptions {
  dbPath?: string;
  env?: Record<string, string | undefined>;
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export class SqliteChannelEventStore implements ChannelEventStore {
  readonly dbPath: string;
  private readonly db: DatabaseSyncLike;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly insertStmt: SqliteStatementLike;
  private readonly selectExpiryStmt: SqliteStatementLike;
  private readonly deleteOneStmt: SqliteStatementLike;
  private readonly deleteExpiredStmt: SqliteStatementLike;
  private readonly countStmt: SqliteStatementLike;
  private readonly trimOldestStmt: SqliteStatementLike;
  private closed = false;

  constructor(options: SqliteChannelEventStoreOptions = {}) {
    this.dbPath = resolveChannelEventStoreDbPath({
      dbPath: options.dbPath,
      env: options.env,
    });
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? (() => Date.now());

    if (this.dbPath !== ":memory:") {
      const dir = path.dirname(this.dbPath);
      if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) {
        fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
      }
    }

    const DatabaseSync = loadDatabaseSync();
    this.db = new DatabaseSync(this.dbPath);

    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA busy_timeout = 5000;");
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS channel_inbound_events (
        connection_id TEXT NOT NULL,
        external_event_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (connection_id, external_event_id)
      );
      CREATE INDEX IF NOT EXISTS idx_channel_inbound_events_expires_at
      ON channel_inbound_events (expires_at_ms);
    `);

    this.insertStmt = this.db.prepare(`
      INSERT OR IGNORE INTO channel_inbound_events
        (connection_id, external_event_id, expires_at_ms, created_at)
      VALUES (?, ?, ?, ?)
    `);
    this.selectExpiryStmt = this.db.prepare(`
      SELECT expires_at_ms
      FROM channel_inbound_events
      WHERE connection_id = ? AND external_event_id = ?
    `);
    this.deleteOneStmt = this.db.prepare(`
      DELETE FROM channel_inbound_events
      WHERE connection_id = ? AND external_event_id = ?
    `);
    this.deleteExpiredStmt = this.db.prepare(`
      DELETE FROM channel_inbound_events
      WHERE expires_at_ms <= ?
    `);
    this.countStmt = this.db.prepare(`
      SELECT COUNT(*) AS cnt FROM channel_inbound_events
    `);
    this.trimOldestStmt = this.db.prepare(`
      DELETE FROM channel_inbound_events
      WHERE rowid IN (
        SELECT rowid FROM channel_inbound_events
        ORDER BY expires_at_ms ASC
        LIMIT ?
      )
    `);
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("SqliteChannelEventStore is closed.");
    }
  }

  private prune(currentTime: number): void {
    this.deleteExpiredStmt.run(currentTime);
    const countRow = this.countStmt.get();
    const total = Number(countRow?.cnt ?? 0);
    if (total >= this.maxEntries) {
      const toRemove = total - this.maxEntries + 1;
      this.trimOldestStmt.run(toRemove);
    }
  }

  tryAcquire(connectionId: string, externalEventId: string): boolean {
    this.assertOpen();
    const conn = connectionId.trim();
    const evt = externalEventId.trim();
    if (!conn || !evt) return false;

    const currentTime = this.now();
    const existing = this.selectExpiryStmt.get(conn, evt);
    if (existing !== undefined) {
      const expiresAtMs = Number(existing.expires_at_ms);
      if (expiresAtMs > currentTime) {
        return false;
      }
      this.deleteOneStmt.run(conn, evt);
    }

    this.prune(currentTime);
    const result = this.insertStmt.run(
      conn,
      evt,
      currentTime + this.ttlMs,
      new Date(currentTime).toISOString(),
    );
    return Number(result.changes) > 0;
  }

  has(connectionId: string, externalEventId: string): boolean {
    this.assertOpen();
    const conn = connectionId.trim();
    const evt = externalEventId.trim();
    if (!conn || !evt) return false;

    const existing = this.selectExpiryStmt.get(conn, evt);
    if (existing === undefined) return false;

    const expiresAtMs = Number(existing.expires_at_ms);
    if (expiresAtMs <= this.now()) {
      this.deleteOneStmt.run(conn, evt);
      return false;
    }
    return true;
  }

  release(connectionId: string, externalEventId: string): void {
    this.assertOpen();
    this.deleteOneStmt.run(connectionId.trim(), externalEventId.trim());
  }

  pruneExpired(): number {
    this.assertOpen();
    const result = this.deleteExpiredStmt.run(this.now());
    return Number(result.changes);
  }

  get size(): number {
    this.assertOpen();
    const row = this.countStmt.get();
    return Number(row?.cnt ?? 0);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
