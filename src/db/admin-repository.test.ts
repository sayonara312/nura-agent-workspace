import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-db-admin-"));
const tempDbPath = path.join(tempDir, "db-admin.db");
process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;
delete process.env.NURA_DEFAULT_ROLE;

const SENTINEL_SECRET = "sk-db-admin-sentinel-9876543210";

async function main() {
  const { client, db, ensureDbInitialized } = await import("@/db");
  const {
    auditLogs,
    researchCitations,
    researchRuns,
    researchSteps,
    runtimeTelemetry,
  } = await import("@/db/schema");
  const {
    browseDatabaseTable,
    DatabaseAdminError,
    exportDatabaseSnapshot,
    getDatabaseOverview,
    pruneDatabaseRecords,
    runDatabaseMaintenance,
  } = await import("@/db/admin-repository");

  const dbOverviewRoute = await import("@/app/api/database/route");
  const dbTableRoute = await import("@/app/api/database/tables/[table]/route");
  const dbExportRoute = await import("@/app/api/database/export/route");
  const dbMaintRoute = await import("@/app/api/database/maintenance/route");
  const dbPruneRoute = await import("@/app/api/database/prune/route");

  await ensureDbInitialized();

  let passed = 0;
  let failed = 0;
  async function check(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      passed += 1;
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(`FAIL | ${name} -> ${msg}\n`);
    }
  }

  process.stdout.write("\n=== Nura Database Management Contract Tests ===\n");

  const oldIso = "2025-01-01T00:00:00.000Z";
  const recentIso = new Date().toISOString();

  await db.insert(researchRuns).values([
    {
      id: "run_old_completed",
      query: `Old completed query ${SENTINEL_SECRET}`,
      mode: "live",
      status: "completed",
      maxSubAgents: 2,
      planJson: null,
      critiqueJson: null,
      reportJson: null,
      errorMessage: null,
      createdAt: oldIso,
      updatedAt: oldIso,
    },
    {
      id: "run_legacy_demo",
      query: "Legacy demo run",
      mode: "demo",
      status: "completed",
      maxSubAgents: 1,
      planJson: null,
      critiqueJson: null,
      reportJson: null,
      errorMessage: null,
      createdAt: recentIso,
      updatedAt: recentIso,
    },
    {
      id: "run_recent_live",
      query: "Active live run",
      mode: "live",
      status: "researching",
      maxSubAgents: 2,
      planJson: null,
      critiqueJson: null,
      reportJson: null,
      errorMessage: null,
      createdAt: recentIso,
      updatedAt: recentIso,
    },
  ]);

  await db.insert(researchSteps).values({
    id: "step_old_1",
    runId: "run_old_completed",
    stepName: "plan",
    subQueryId: null,
    status: "done",
    payloadJson: null,
    createdAt: oldIso,
  });

  await db.insert(researchCitations).values({
    id: "cit_old_1",
    runId: "run_old_completed",
    citationId: "C1",
    title: "Example",
    url: "https://example.com",
    snippet: "Sample snippet",
    publishedDate: null,
  });

  await db.insert(runtimeTelemetry).values([
    {
      id: "tel_old",
      runId: "run_old_completed",
      role: "orchestrator",
      model: "gpt-4o-mini",
      providerId: "openai",
      startTier: "standard",
      finalTier: "standard",
      attempts: 1,
      fallbacksUsed: 0,
      latencyMs: 120,
      outcome: "ok",
      errorClass: null,
      skippedCount: 0,
      createdAt: oldIso,
    },
    {
      id: "tel_recent",
      runId: "run_recent_live",
      role: "orchestrator",
      model: "gpt-4o-mini",
      providerId: "openai",
      startTier: "standard",
      finalTier: "standard",
      attempts: 1,
      fallbacksUsed: 0,
      latencyMs: 90,
      outcome: "ok",
      errorClass: null,
      skippedCount: 0,
      createdAt: recentIso,
    },
  ]);

  await db.insert(auditLogs).values({
    id: "aud_old",
    actorRole: "admin",
    action: "test.old",
    targetType: "database",
    targetId: "init",
    detailJson: null,
    createdAt: oldIso,
  });

  await check("getDatabaseOverview returns 15 tables, parity=in_sync, and legacyDemoRuns=1", async () => {
    const overview = await getDatabaseOverview();
    assert.equal(overview.totals.tableCount, 15);
    assert.equal(overview.parity.status, "in_sync");
    assert.equal(overview.totals.legacyDemoRuns, 1);
    assert.equal(overview.pragmas.foreignKeys, true);
  });

  await check("browseDatabaseTable rejects non-whitelisted table names and redacts secrets", async () => {
    await assert.rejects(
      () => browseDatabaseTable("sqlite_master"),
      (err: unknown) => err instanceof DatabaseAdminError && err.statusCode === 400,
    );

    const res = await browseDatabaseTable("research_runs", { search: "Old completed" });
    assert.equal(res.total, 1);
    const serialized = JSON.stringify(res.rows);
    assert.equal(serialized.includes(SENTINEL_SECRET), false, "Secret leaked in table browser");
    assert.equal(serialized.includes("[REDACTED_KEY]"), true);
  });

  await check("pruneDatabaseRecords hard-blocks audit_logs and enforces min 7 days", async () => {
    await assert.rejects(
      () =>
        pruneDatabaseRecords({
          target: "audit_logs",
          olderThanDays: 30,
          dryRun: false,
        }),
      (err: unknown) => err instanceof DatabaseAdminError && err.statusCode === 400,
    );

    await assert.rejects(
      () =>
        pruneDatabaseRecords({
          target: "runtime_telemetry",
          olderThanDays: 3,
          dryRun: true,
        }),
      (err: unknown) => err instanceof DatabaseAdminError && err.statusCode === 400,
    );
  });

  await check("pruneDatabaseRecords dryRun preserves rows, then execute deletes old rows + cascades", async () => {
    const preview = await pruneDatabaseRecords({
      target: "research_runs",
      olderThanDays: 30,
      dryRun: true,
    });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.matchedCount, 1);
    assert.equal(preview.deletedCount, 0);

    const exec = await pruneDatabaseRecords({
      target: "research_runs",
      olderThanDays: 30,
      dryRun: false,
    });
    assert.equal(exec.dryRun, false);
    assert.equal(exec.deletedCount, 1);

    // Child step and citation must have cascaded
    const remainingSteps = await client.execute(`SELECT COUNT(*) AS cnt FROM research_steps WHERE run_id = 'run_old_completed';`);
    const remainingCits = await client.execute(`SELECT COUNT(*) AS cnt FROM research_citations WHERE run_id = 'run_old_completed';`);
    assert.equal(Number(remainingSteps.rows[0]?.cnt ?? 0), 0);
    assert.equal(Number(remainingCits.rows[0]?.cnt ?? 0), 0);

    // Legacy demo cleanup works with olderThanDays=0 & modeFilter='demo'
    const demoExec = await pruneDatabaseRecords({
      target: "research_runs",
      olderThanDays: 0,
      modeFilter: "demo",
      dryRun: false,
    });
    assert.equal(demoExec.deletedCount, 1);
  });

  await check("runDatabaseMaintenance runs integrity_check, optimize, and vacuum cleanly", async () => {
    const integrity = await runDatabaseMaintenance("integrity_check");
    assert.equal(integrity.ok, true);
    const opt = await runDatabaseMaintenance("optimize");
    assert.equal(opt.ok, true);
    const vac = await runDatabaseMaintenance("vacuum");
    assert.equal(vac.ok, true);
  });

  await check("exportDatabaseSnapshot redacts secrets across all 15 tables", async () => {
    const snap = await exportDatabaseSnapshot({ tables: ["research_runs", "audit_logs"] });
    assert.equal(snap.schemaTableCount, 15);
    assert.equal(JSON.stringify(snap).includes(SENTINEL_SECRET), false);
  });

  await check("API RBAC: viewer/product blocked (403); infra can read/check but not prune/vacuum/export; admin allowed all", async () => {
    const viewerOverview = await dbOverviewRoute.GET(
      new NextRequest("http://localhost/api/database", { headers: { "x-nura-role": "viewer" } }),
    );
    assert.equal(viewerOverview.status, 403);

    const infraOverview = await dbOverviewRoute.GET(
      new NextRequest("http://localhost/api/database", { headers: { "x-nura-role": "infra" } }),
    );
    assert.equal(infraOverview.status, 200);

    const infraTable = await dbTableRoute.GET(
      new NextRequest("http://localhost/api/database/tables/audit_logs", {
        headers: { "x-nura-role": "infra" },
      }),
      { params: Promise.resolve({ table: "audit_logs" }) },
    );
    assert.equal(infraTable.status, 200);

    const infraVacuum = await dbMaintRoute.POST(
      new NextRequest("http://localhost/api/database/maintenance", {
        method: "POST",
        headers: { "content-type": "application/json", "x-nura-role": "infra" },
        body: JSON.stringify({ action: "vacuum" }),
      }),
    );
    assert.equal(infraVacuum.status, 403);

    const infraExport = await dbExportRoute.GET(
      new NextRequest("http://localhost/api/database/export", {
        headers: { "x-nura-role": "infra" },
      }),
    );
    assert.equal(infraExport.status, 403);

    const adminExport = await dbExportRoute.GET(
      new NextRequest("http://localhost/api/database/export", {
        headers: { "x-nura-role": "admin" },
      }),
    );
    assert.equal(adminExport.status, 200);

    const adminPruneImmutable = await dbPruneRoute.POST(
      new NextRequest("http://localhost/api/database/prune", {
        method: "POST",
        headers: { "content-type": "application/json", "x-nura-role": "admin" },
        body: JSON.stringify({ target: "audit_logs", olderThanDays: 30, dryRun: true }),
      }),
    );
    assert.equal(adminPruneImmutable.status, 400);
  });

  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain SQLite handles after close().
  }

  process.stdout.write(`\nSummary: ${passed}/${passed + failed} database admin contract tests passed.\n\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
