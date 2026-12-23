import fs from "node:fs";
import path from "node:path";
import { and, count, eq, inArray, is, lt, max, min, or, sql } from "drizzle-orm";
import { getTableConfig, SQLiteTable, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { redactSecrets } from "@/mastra/models/registry";
import { client, db, ensureDbInitialized, getDatabaseUrl } from "./index";
import * as schema from "./schema";

export type DbTableGroup = "research" | "platform" | "governance" | "runtime";

export type PrunableTarget =
  | "runtime_telemetry"
  | "usage_ledger"
  | "research_runs"
  | "threads"
  | "agent_lessons"
  | "approval_requests";

export type MaintenanceAction = "integrity_check" | "optimize" | "vacuum";

interface TableDefinition {
  name: string;
  group: DbTableGroup;
  table: SQLiteTable;
  orderCol: AnySQLiteColumn;
  timestampCol?: AnySQLiteColumn;
  searchCols: AnySQLiteColumn[];
  redactCols: string[];
  immutable: boolean;
  prunable: boolean;
  pruneRule?: string;
}

const DB_TABLE_DEFINITIONS: readonly TableDefinition[] = [
  {
    name: "research_runs",
    group: "research",
    table: schema.researchRuns,
    orderCol: schema.researchRuns.createdAt,
    timestampCol: schema.researchRuns.createdAt,
    searchCols: [schema.researchRuns.id, schema.researchRuns.query, schema.researchRuns.status],
    redactCols: ["query", "plan_json", "critique_json", "report_json", "error_message"],
    immutable: false,
    prunable: true,
    pruneRule: "Completed/failed/cancelled runs older than retention days (cascades steps & citations), or legacy demo-mode runs",
  },
  {
    name: "research_steps",
    group: "research",
    table: schema.researchSteps,
    orderCol: schema.researchSteps.createdAt,
    timestampCol: schema.researchSteps.createdAt,
    searchCols: [schema.researchSteps.runId, schema.researchSteps.stepName, schema.researchSteps.status],
    redactCols: ["payload_json"],
    immutable: false,
    prunable: false,
    pruneRule: "Automatically cascaded when parent research_runs rows are pruned",
  },
  {
    name: "research_citations",
    group: "research",
    table: schema.researchCitations,
    orderCol: schema.researchCitations.id,
    searchCols: [schema.researchCitations.runId, schema.researchCitations.title, schema.researchCitations.url],
    redactCols: ["snippet", "url"],
    immutable: false,
    prunable: false,
    pruneRule: "Automatically cascaded when parent research_runs rows are pruned",
  },
  {
    name: "research_schedules",
    group: "research",
    table: schema.researchSchedules,
    orderCol: schema.researchSchedules.createdAt,
    timestampCol: schema.researchSchedules.createdAt,
    searchCols: [schema.researchSchedules.name, schema.researchSchedules.query, schema.researchSchedules.role],
    redactCols: ["query"],
    immutable: false,
    prunable: false,
  },
  {
    name: "agent_profiles",
    group: "platform",
    table: schema.agentProfiles,
    orderCol: schema.agentProfiles.name,
    timestampCol: schema.agentProfiles.createdAt,
    searchCols: [schema.agentProfiles.id, schema.agentProfiles.name, schema.agentProfiles.description],
    redactCols: ["role_prompt"],
    immutable: false,
    prunable: false,
  },
  {
    name: "skills",
    group: "platform",
    table: schema.skills,
    orderCol: schema.skills.name,
    timestampCol: schema.skills.createdAt,
    searchCols: [schema.skills.id, schema.skills.name, schema.skills.description],
    redactCols: ["instructions"],
    immutable: false,
    prunable: false,
  },
  {
    name: "threads",
    group: "platform",
    table: schema.threads,
    orderCol: schema.threads.updatedAt,
    timestampCol: schema.threads.createdAt,
    searchCols: [schema.threads.id, schema.threads.title, schema.threads.role],
    redactCols: ["title"],
    immutable: false,
    prunable: true,
    pruneRule: "Inactive threads older than retention days (cascades messages)",
  },
  {
    name: "messages",
    group: "platform",
    table: schema.messages,
    orderCol: schema.messages.createdAt,
    timestampCol: schema.messages.createdAt,
    searchCols: [schema.messages.threadId, schema.messages.sender, schema.messages.content],
    redactCols: ["content", "meta_json"],
    immutable: false,
    prunable: false,
    pruneRule: "Automatically cascaded when parent threads rows are pruned",
  },
  {
    name: "agent_lessons",
    group: "governance",
    table: schema.agentLessons,
    orderCol: schema.agentLessons.updatedAt,
    timestampCol: schema.agentLessons.createdAt,
    searchCols: [schema.agentLessons.domain, schema.agentLessons.title, schema.agentLessons.status],
    redactCols: ["failure_pattern", "lesson_rule"],
    immutable: false,
    prunable: true,
    pruneRule: "Rejected lessons older than retention days",
  },
  {
    name: "approval_requests",
    group: "governance",
    table: schema.approvalRequests,
    orderCol: schema.approvalRequests.createdAt,
    timestampCol: schema.approvalRequests.createdAt,
    searchCols: [schema.approvalRequests.actionType, schema.approvalRequests.targetServer, schema.approvalRequests.status],
    redactCols: ["summary", "payload_json"],
    immutable: false,
    prunable: true,
    pruneRule: "Decided (approved/rejected) requests older than retention days; pending requests are protected",
  },
  {
    name: "audit_logs",
    group: "governance",
    table: schema.auditLogs,
    orderCol: schema.auditLogs.createdAt,
    timestampCol: schema.auditLogs.createdAt,
    searchCols: [schema.auditLogs.actorRole, schema.auditLogs.action, schema.auditLogs.targetType],
    redactCols: ["detail_json", "target_id"],
    immutable: true,
    prunable: false,
    pruneRule: "Immutable append-only security audit trail (pruning blocked)",
  },
  {
    name: "usage_ledger",
    group: "governance",
    table: schema.usageLedger,
    orderCol: schema.usageLedger.createdAt,
    timestampCol: schema.usageLedger.createdAt,
    searchCols: [schema.usageLedger.runId, schema.usageLedger.agentRole, schema.usageLedger.model],
    redactCols: [],
    immutable: false,
    prunable: true,
    pruneRule: "Usage ledger records older than retention days",
  },
  {
    name: "runtime_telemetry",
    group: "runtime",
    table: schema.runtimeTelemetry,
    orderCol: schema.runtimeTelemetry.createdAt,
    timestampCol: schema.runtimeTelemetry.createdAt,
    searchCols: [schema.runtimeTelemetry.role, schema.runtimeTelemetry.model, schema.runtimeTelemetry.outcome],
    redactCols: ["error_class"],
    immutable: false,
    prunable: true,
    pruneRule: "Telemetry events older than retention days",
  },
  {
    name: "provider_circuit_breakers",
    group: "runtime",
    table: schema.providerCircuitBreakers,
    orderCol: schema.providerCircuitBreakers.updatedAt,
    timestampCol: schema.providerCircuitBreakers.updatedAt,
    searchCols: [schema.providerCircuitBreakers.providerId, schema.providerCircuitBreakers.state],
    redactCols: ["last_error_class"],
    immutable: false,
    prunable: false,
  },
  {
    name: "provider_probe_snapshots",
    group: "runtime",
    table: schema.providerProbeSnapshots,
    orderCol: schema.providerProbeSnapshots.updatedAt,
    timestampCol: schema.providerProbeSnapshots.updatedAt,
    searchCols: [schema.providerProbeSnapshots.providerId, schema.providerProbeSnapshots.status],
    redactCols: ["error_message", "discovered_models_json"],
    immutable: false,
    prunable: false,
  },
];

const DB_TABLE_MAP = new Map<string, TableDefinition>(
  DB_TABLE_DEFINITIONS.map((def) => [def.name, def]),
);

export const ALLOWED_DB_TABLES = DB_TABLE_DEFINITIONS.map((d) => d.name);

export const PRUNABLE_TARGETS: readonly PrunableTarget[] = [
  "runtime_telemetry",
  "usage_ledger",
  "research_runs",
  "threads",
  "agent_lessons",
  "approval_requests",
] as const;

export class DatabaseAdminError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "DatabaseAdminError";
    this.statusCode = statusCode;
  }
}

export interface TableStatSummary {
  name: string;
  group: DbTableGroup;
  rowCount: number;
  columnCount: number;
  oldestAt: string | null;
  newestAt: string | null;
  immutable: boolean;
  prunable: boolean;
  pruneRule: string | null;
}

export interface SchemaParityReport {
  status: "in_sync" | "drift_detected";
  expectedTables: number;
  actualTables: number;
  missingTables: string[];
  extraTables: string[];
  columnMismatches: string[];
}

export interface DatabaseOverview {
  checkedAt: string;
  connection: {
    kind: "local_file" | "remote";
    location: string;
    fileBytes: number | null;
    walBytes: number | null;
  };
  pragmas: {
    journalMode: string;
    foreignKeys: boolean;
    pageSize: number;
    pageCount: number;
    freelistCount: number;
    estimatedBytes: number;
    freeBytes: number;
  };
  totals: {
    tableCount: number;
    totalRows: number;
    legacyDemoRuns: number;
  };
  parity: SchemaParityReport;
  tables: TableStatSummary[];
}

export interface TableBrowseResult {
  table: string;
  group: DbTableGroup;
  immutable: boolean;
  columns: string[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  rows: Record<string, unknown>[];
}

export interface MaintenanceResult {
  action: MaintenanceAction;
  ok: boolean;
  durationMs: number;
  bytesBefore: number;
  bytesAfter: number;
  reclaimedBytes: number;
  details: string[];
}

export interface PruneResult {
  dryRun: boolean;
  target: PrunableTarget;
  olderThanDays: number;
  modeFilter: "all" | "demo";
  cutoffIso: string;
  matchedCount: number;
  deletedCount: number;
}

function maskDatabaseLocation(rawUrl: string): {
  kind: "local_file" | "remote";
  location: string;
  resolvedFilePath: string | null;
} {
  if (rawUrl === ":memory:") {
    return { kind: "local_file", location: ":memory:", resolvedFilePath: null };
  }
  if (rawUrl.startsWith("file:")) {
    const rawPath = rawUrl.replace(/^file:/, "");
    const absPath = path.resolve(/*turbopackIgnore: true*/ process.cwd(), rawPath);
    const rel = path.relative(process.cwd(), absPath).replace(/\\/g, "/");
    const display = rel && !rel.startsWith("..") ? `./${rel}` : path.basename(absPath);
    return { kind: "local_file", location: `file:${display}`, resolvedFilePath: absPath };
  }
  try {
    const parsed = new URL(rawUrl);
    const portPart = parsed.port ? `:${parsed.port}` : "";
    return {
      kind: "remote",
      location: `${parsed.protocol}//${parsed.hostname}${portPart}${parsed.pathname}`,
      resolvedFilePath: null,
    };
  } catch {
    return { kind: "remote", location: "[REDACTED_DB_URL]", resolvedFilePath: null };
  }
}

function readFileSizeOrNull(filePath: string | null): number | null {
  if (!filePath) return null;
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function redactCellValue(value: unknown, forceRedact: boolean): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    const safe = redactSecrets(value);
    if (forceRedact && safe.length > 4000) {
      return `${safe.slice(0, 4000)}… [truncated ${safe.length - 4000} chars]`;
    }
    return safe;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  return value;
}

function sanitizeRowForOutput(
  row: Record<string, unknown>,
  redactCols: readonly string[],
): Record<string, unknown> {
  const redactSet = new Set(redactCols);
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(row)) {
    const shouldRedact = redactSet.has(key) || typeof val === "string";
    out[key] = redactCellValue(val, shouldRedact);
  }
  return out;
}

async function computeLiveSchemaParity(): Promise<SchemaParityReport> {
  const drizzleTables = (Object.values(schema) as unknown[])
    .filter((exp): exp is SQLiteTable => is(exp, SQLiteTable))
    .map((table) => getTableConfig(table));

  const schemaTableMap = new Map(drizzleTables.map((t) => [t.name, t]));
  const expectedNames = Array.from(schemaTableMap.keys()).sort();

  const tablesRes = await client.execute(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle_%' ORDER BY name;`,
  );
  const actualNames = tablesRes.rows.map((r) => String(r.name)).sort();

  const missingTables = expectedNames.filter((t) => !actualNames.includes(t));
  const extraTables = actualNames.filter((t) => !schemaTableMap.has(t));
  const columnMismatches: string[] = [];

  for (const [tableName, cfg] of schemaTableMap.entries()) {
    if (!actualNames.includes(tableName)) continue;
    const infoRes = await client.execute(`PRAGMA table_info("${tableName}");`);
    const actualCols = new Set(infoRes.rows.map((r) => String(r.name)));
    for (const col of cfg.columns) {
      if (!actualCols.has(col.name)) {
        columnMismatches.push(`${tableName}.${col.name} (missing)`);
      }
    }
    const schemaCols = new Set(cfg.columns.map((c) => c.name));
    for (const actualCol of actualCols) {
      if (!schemaCols.has(actualCol)) {
        columnMismatches.push(`${tableName}.${actualCol} (extra)`);
      }
    }
  }

  return {
    status:
      missingTables.length === 0 &&
      extraTables.length === 0 &&
      columnMismatches.length === 0
        ? "in_sync"
        : "drift_detected",
    expectedTables: expectedNames.length,
    actualTables: actualNames.length,
    missingTables,
    extraTables,
    columnMismatches,
  };
}

export async function getDatabaseOverview(): Promise<DatabaseOverview> {
  await ensureDbInitialized();

  const conn = maskDatabaseLocation(getDatabaseUrl());
  const fileBytes = readFileSizeOrNull(conn.resolvedFilePath);
  const walBytes = conn.resolvedFilePath
    ? readFileSizeOrNull(`${conn.resolvedFilePath}-wal`)
    : null;

  const [jmRes, fkRes, psRes, pcRes, flRes, legacyRes, parity] = await Promise.all([
    client.execute("PRAGMA journal_mode;"),
    client.execute("PRAGMA foreign_keys;"),
    client.execute("PRAGMA page_size;"),
    client.execute("PRAGMA page_count;"),
    client.execute("PRAGMA freelist_count;"),
    db
      .select({ value: count() })
      .from(schema.researchRuns)
      .where(eq(schema.researchRuns.mode, "demo")),
    computeLiveSchemaParity(),
  ]);

  const journalMode = String(jmRes.rows[0]?.journal_mode ?? "unknown");
  const foreignKeys = Number(fkRes.rows[0]?.foreign_keys ?? 0) === 1;
  const pageSize = Number(psRes.rows[0]?.page_size ?? 0);
  const pageCount = Number(pcRes.rows[0]?.page_count ?? 0);
  const freelistCount = Number(flRes.rows[0]?.freelist_count ?? 0);

  const tables: TableStatSummary[] = await Promise.all(
    DB_TABLE_DEFINITIONS.map(async (def) => {
      const cfg = getTableConfig(def.table);
      const [cntRow] = await db.select({ value: count() }).from(def.table);
      let oldestAt: string | null = null;
      let newestAt: string | null = null;

      if (def.timestampCol) {
        const [bounds] = await db
          .select({
            oldest: min(def.timestampCol),
            newest: max(def.timestampCol),
          })
          .from(def.table);
        oldestAt = bounds?.oldest ? String(bounds.oldest) : null;
        newestAt = bounds?.newest ? String(bounds.newest) : null;
      }

      return {
        name: def.name,
        group: def.group,
        rowCount: Number(cntRow?.value ?? 0),
        columnCount: cfg.columns.length,
        oldestAt,
        newestAt,
        immutable: def.immutable,
        prunable: def.prunable,
        pruneRule: def.pruneRule ?? null,
      };
    }),
  );

  const totalRows = tables.reduce((acc, t) => acc + t.rowCount, 0);

  return {
    checkedAt: new Date().toISOString(),
    connection: {
      kind: conn.kind,
      location: conn.location,
      fileBytes,
      walBytes,
    },
    pragmas: {
      journalMode,
      foreignKeys,
      pageSize,
      pageCount,
      freelistCount,
      estimatedBytes: pageSize * pageCount,
      freeBytes: pageSize * freelistCount,
    },
    totals: {
      tableCount: tables.length,
      totalRows,
      legacyDemoRuns: Number(legacyRes[0]?.value ?? 0),
    },
    parity,
    tables,
  };
}

export async function browseDatabaseTable(
  tableName: string,
  options: { page?: number; pageSize?: number; search?: string } = {},
): Promise<TableBrowseResult> {
  await ensureDbInitialized();
  const def = DB_TABLE_MAP.get(tableName);
  if (!def) {
    throw new DatabaseAdminError(`Unknown or disallowed table "${tableName}"`, 400);
  }

  const page = Math.max(1, Math.floor(options.page ?? 1));
  const pageSize = Math.max(1, Math.min(50, Math.floor(options.pageSize ?? 20)));
  const searchTerm = options.search?.trim() ?? "";

  const cfg = getTableConfig(def.table);
  const columns = cfg.columns.map((c) => c.name);

  let whereClause = undefined;
  if (searchTerm.length > 0 && def.searchCols.length > 0) {
    const pattern = `%${escapeLikePattern(searchTerm)}%`;
    whereClause = or(
      ...def.searchCols.map((col) => sql`${col} LIKE ${pattern} ESCAPE '\\'`),
    );
  }

  const [countRow] = whereClause
    ? await db.select({ value: count() }).from(def.table).where(whereClause)
    : await db.select({ value: count() }).from(def.table);
  const total = Number(countRow?.value ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * pageSize;

  // Query raw SQLite table by whitelisted name so snake_case column headers
  // match schema DDL directly without losing column names.
  let rawRows: Record<string, unknown>[];
  if (searchTerm.length > 0 && def.searchCols.length > 0) {
    const pattern = `%${escapeLikePattern(searchTerm)}%`;
    const searchSqlCols = def.searchCols.map((c) => `"${c.name}" LIKE ? ESCAPE '\\'`).join(" OR ");
    const orderColName = def.orderCol.name;
    const res = await client.execute({
      sql: `SELECT * FROM "${def.name}" WHERE (${searchSqlCols}) ORDER BY "${orderColName}" DESC LIMIT ? OFFSET ?;`,
      args: [
        ...def.searchCols.map(() => pattern),
        pageSize,
        offset,
      ],
    });
    rawRows = res.rows as unknown as Record<string, unknown>[];
  } else {
    const orderColName = def.orderCol.name;
    const res = await client.execute({
      sql: `SELECT * FROM "${def.name}" ORDER BY "${orderColName}" DESC LIMIT ? OFFSET ?;`,
      args: [pageSize, offset],
    });
    rawRows = res.rows as unknown as Record<string, unknown>[];
  }

  const rows = rawRows.map((r) => sanitizeRowForOutput(r, def.redactCols));

  return {
    table: def.name,
    group: def.group,
    immutable: def.immutable,
    columns,
    total,
    page: safePage,
    pageSize,
    totalPages,
    rows,
  };
}

async function readEstimatedDbBytes(): Promise<number> {
  const [psRes, pcRes, flRes] = await Promise.all([
    client.execute("PRAGMA page_size;"),
    client.execute("PRAGMA page_count;"),
    client.execute("PRAGMA freelist_count;"),
  ]);
  const pageSize = Number(psRes.rows[0]?.page_size ?? 0);
  const pageCount = Number(pcRes.rows[0]?.page_count ?? 0);
  const freelistCount = Number(flRes.rows[0]?.freelist_count ?? 0);
  return Math.max(0, (pageCount - freelistCount) * pageSize);
}

export async function runDatabaseMaintenance(
  action: MaintenanceAction,
): Promise<MaintenanceResult> {
  await ensureDbInitialized();
  const startedAt = Date.now();
  const bytesBefore = await readEstimatedDbBytes();
  const details: string[] = [];
  let ok = true;

  if (action === "integrity_check") {
    const res = await client.execute("PRAGMA integrity_check(100);");
    const messages = res.rows.map((r) => String(r.integrity_check ?? Object.values(r)[0] ?? ""));
    ok = messages.length === 1 && messages[0].toLowerCase() === "ok";
    details.push(...messages);
  } else if (action === "optimize") {
    await client.execute("PRAGMA optimize;");
    details.push("PRAGMA optimize completed.");
  } else if (action === "vacuum") {
    await client.execute("VACUUM;");
    await client.execute("PRAGMA foreign_keys = ON;");
    details.push("VACUUM completed.");
  } else {
    throw new DatabaseAdminError(`Unsupported maintenance action "${String(action)}"`, 400);
  }

  const bytesAfter = await readEstimatedDbBytes();
  return {
    action,
    ok,
    durationMs: Date.now() - startedAt,
    bytesBefore,
    bytesAfter,
    reclaimedBytes: Math.max(0, bytesBefore - bytesAfter),
    details,
  };
}

export async function pruneDatabaseRecords(input: {
  target: string;
  olderThanDays: number;
  modeFilter?: "all" | "demo";
  dryRun?: boolean;
}): Promise<PruneResult> {
  await ensureDbInitialized();

  const def = DB_TABLE_MAP.get(input.target);
  if (!def) {
    throw new DatabaseAdminError(`Unknown table "${input.target}"`, 400);
  }
  if (def.immutable || input.target === "audit_logs") {
    throw new DatabaseAdminError(
      `Table "${input.target}" is immutable and cannot be pruned.`,
      400,
    );
  }
  if (!PRUNABLE_TARGETS.includes(input.target as PrunableTarget)) {
    throw new DatabaseAdminError(
      `Table "${input.target}" is protected and not eligible for retention pruning.`,
      400,
    );
  }

  const target = input.target as PrunableTarget;
  const modeFilter = input.modeFilter ?? "all";
  const dryRun = input.dryRun ?? true;
  const isLegacyDemoCleanup = target === "research_runs" && modeFilter === "demo";

  const minDays = isLegacyDemoCleanup ? 0 : 7;
  if (!Number.isFinite(input.olderThanDays) || input.olderThanDays < minDays || input.olderThanDays > 3650) {
    throw new DatabaseAdminError(
      `olderThanDays must be between ${minDays} and 3650 for "${target}".`,
      400,
    );
  }

  const cutoffDate = new Date(Date.now() - input.olderThanDays * 86_400_000);
  const cutoffIso = cutoffDate.toISOString();

  await client.execute("PRAGMA foreign_keys = ON;");

  let matchedCount = 0;
  let deletedCount = 0;

  if (target === "runtime_telemetry") {
    const cond = lt(schema.runtimeTelemetry.createdAt, cutoffIso);
    const [cnt] = await db.select({ value: count() }).from(schema.runtimeTelemetry).where(cond);
    matchedCount = Number(cnt?.value ?? 0);
    if (!dryRun && matchedCount > 0) {
      const deleted = await db
        .delete(schema.runtimeTelemetry)
        .where(cond)
        .returning({ id: schema.runtimeTelemetry.id });
      deletedCount = deleted.length;
    }
  } else if (target === "usage_ledger") {
    const cond = lt(schema.usageLedger.createdAt, cutoffIso);
    const [cnt] = await db.select({ value: count() }).from(schema.usageLedger).where(cond);
    matchedCount = Number(cnt?.value ?? 0);
    if (!dryRun && matchedCount > 0) {
      const deleted = await db
        .delete(schema.usageLedger)
        .where(cond)
        .returning({ id: schema.usageLedger.id });
      deletedCount = deleted.length;
    }
  } else if (target === "research_runs") {
    const cond = isLegacyDemoCleanup
      ? input.olderThanDays > 0
        ? and(eq(schema.researchRuns.mode, "demo"), lt(schema.researchRuns.updatedAt, cutoffIso))
        : eq(schema.researchRuns.mode, "demo")
      : and(
          inArray(schema.researchRuns.status, ["completed", "failed", "cancelled"]),
          lt(schema.researchRuns.updatedAt, cutoffIso),
        );
    const [cnt] = await db.select({ value: count() }).from(schema.researchRuns).where(cond);
    matchedCount = Number(cnt?.value ?? 0);
    if (!dryRun && matchedCount > 0) {
      const deleted = await db
        .delete(schema.researchRuns)
        .where(cond)
        .returning({ id: schema.researchRuns.id });
      deletedCount = deleted.length;
    }
  } else if (target === "threads") {
    const cond = lt(schema.threads.updatedAt, cutoffIso);
    const [cnt] = await db.select({ value: count() }).from(schema.threads).where(cond);
    matchedCount = Number(cnt?.value ?? 0);
    if (!dryRun && matchedCount > 0) {
      const deleted = await db
        .delete(schema.threads)
        .where(cond)
        .returning({ id: schema.threads.id });
      deletedCount = deleted.length;
    }
  } else if (target === "agent_lessons") {
    const cond = and(
      eq(schema.agentLessons.status, "rejected"),
      lt(schema.agentLessons.updatedAt, cutoffIso),
    );
    const [cnt] = await db.select({ value: count() }).from(schema.agentLessons).where(cond);
    matchedCount = Number(cnt?.value ?? 0);
    if (!dryRun && matchedCount > 0) {
      const deleted = await db
        .delete(schema.agentLessons)
        .where(cond)
        .returning({ id: schema.agentLessons.id });
      deletedCount = deleted.length;
    }
  } else if (target === "approval_requests") {
    const cond = and(
      inArray(schema.approvalRequests.status, ["approved", "rejected"]),
      lt(schema.approvalRequests.createdAt, cutoffIso),
    );
    const [cnt] = await db.select({ value: count() }).from(schema.approvalRequests).where(cond);
    matchedCount = Number(cnt?.value ?? 0);
    if (!dryRun && matchedCount > 0) {
      const deleted = await db
        .delete(schema.approvalRequests)
        .where(cond)
        .returning({ id: schema.approvalRequests.id });
      deletedCount = deleted.length;
    }
  }

  return {
    dryRun,
    target,
    olderThanDays: input.olderThanDays,
    modeFilter,
    cutoffIso,
    matchedCount,
    deletedCount,
  };
}

export async function exportDatabaseSnapshot(options?: {
  tables?: string[];
  maxRowsPerTable?: number;
}): Promise<{
  exportedAt: string;
  schemaTableCount: number;
  maxRowsPerTable: number;
  tables: Record<string, { count: number; truncated: boolean; rows: Record<string, unknown>[] }>;
}> {
  await ensureDbInitialized();

  const maxRows = Math.max(1, Math.min(5000, options?.maxRowsPerTable ?? 2000));
  const requested = options?.tables?.length ? options.tables : ALLOWED_DB_TABLES;

  for (const name of requested) {
    if (!DB_TABLE_MAP.has(name)) {
      throw new DatabaseAdminError(`Unknown or disallowed table "${name}"`, 400);
    }
  }

  const tables: Record<
    string,
    { count: number; truncated: boolean; rows: Record<string, unknown>[] }
  > = {};

  for (const name of requested) {
    const def = DB_TABLE_MAP.get(name)!;
    const [cnt] = await db.select({ value: count() }).from(def.table);
    const totalCount = Number(cnt?.value ?? 0);
    const orderColName = def.orderCol.name;
    const res = await client.execute({
      sql: `SELECT * FROM "${def.name}" ORDER BY "${orderColName}" DESC LIMIT ?;`,
      args: [maxRows],
    });
    const rawRows = res.rows as unknown as Record<string, unknown>[];
    tables[name] = {
      count: totalCount,
      truncated: totalCount > rawRows.length,
      rows: rawRows.map((r) => sanitizeRowForOutput(r, def.redactCols)),
    };
  }

  return {
    exportedAt: new Date().toISOString(),
    schemaTableCount: DB_TABLE_DEFINITIONS.length,
    maxRowsPerTable: maxRows,
    tables,
  };
}
