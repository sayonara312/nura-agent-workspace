import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Point DB to an isolated temp SQLite file BEFORE importing src/db modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-l4-test-"));
const tempDbPath = path.join(tempDir, "test.db");
process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;

async function main() {
  const {
    appendAuditLog,
    createApprovalRequest,
    listApprovalRequests,
    listAuditLogs,
    recordUsage,
  } = await import("@/db/governance-repository");
  const {
    listPersistedTelemetry,
    loadCircuitBreakerSnapshots,
    loadProbeSnapshots,
    persistTelemetryEvent,
    upsertCircuitBreakerSnapshot,
    upsertProbeSnapshot,
    getTelemetryAggregateStats,
  } = await import("@/db/telemetry-repository");
  const {
    getCircuitBreakerState,
    hydrateCircuitBreaker,
    hydrateProbeSnapshot,
    listProviderStatuses,
    resetCircuitBreakers,
    clearProbeCache,
  } = await import("@/mastra/models/registry");
  const { BudgetExceededError, enforceBudgetCap } = await import(
    "@/mastra/governance/budget"
  );
  const { client } = await import("@/db");

  const results: Array<{ name: string; ok: boolean; err?: string }> = [];
  async function runTest(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      results.push({ name, ok: true });
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ name, ok: false, err: msg });
      process.stdout.write(`FAIL | ${name} -> ${msg}\n`);
    }
  }

  process.stdout.write("\n=== Nura L4 Shift-Left Integration Tests (Isolated SQLite) ===\n");

  await runTest("persists and aggregates runtime_telemetry events", async () => {
    await persistTelemetryEvent({
      id: "tel-test-1",
      runId: "run-persist-1",
      role: "orchestrator",
      model: "openai/gpt-6.2-sol",
      providerId: "openai",
      startTier: "standard",
      finalTier: "standard",
      attempts: 1,
      fallbacksUsed: 0,
      latencyMs: 120,
      outcome: "ok",
      errorClass: null,
      skippedCount: 0,
      timestamp: new Date().toISOString(),
    });
    await persistTelemetryEvent({
      id: "tel-test-2",
      runId: "run-persist-1",
      role: "researcher",
      model: "anthropic/claude-haiku-5-5",
      providerId: "anthropic",
      startTier: "fast",
      finalTier: "fast",
      attempts: 2,
      fallbacksUsed: 1,
      latencyMs: 400,
      outcome: "ok",
      errorClass: null,
      skippedCount: 1,
      timestamp: new Date().toISOString(),
    });

    const rows = await listPersistedTelemetry(10, "run-persist-1");
    assert.equal(rows.length, 2);
    const stats = await getTelemetryAggregateStats();
    assert.equal(stats.totalEvents, 2);
    assert.equal(stats.okCount, 2);
    assert.equal(stats.totalFallbacksUsed, 1);
    assert.equal(stats.p95LatencyMs, 400);
  });

  await runTest("hydrates circuit breaker state from SQLite across reset", async () => {
    const nowMs = Date.now();
    await upsertCircuitBreakerSnapshot({
      providerId: "openai",
      state: "open",
      consecutiveFailures: 3,
      lastErrorClass: "auth",
      openedAtMs: nowMs,
    });

    resetCircuitBreakers();
    assert.equal(getCircuitBreakerState("openai", nowMs + 100).state, "closed");

    const snapshots = await loadCircuitBreakerSnapshots();
    assert.ok(snapshots.length >= 1);
    for (const s of snapshots) hydrateCircuitBreaker(s);

    const hydrated = getCircuitBreakerState("openai", nowMs + 100);
    assert.equal(hydrated.state, "open");
    assert.equal(hydrated.consecutiveFailures, 3);
    assert.equal(hydrated.lastErrorClass, "auth");
    resetCircuitBreakers();
  });

  await runTest("hydrates probe snapshots from SQLite and redacts error secrets", async () => {
    const sentinel = "sk-PROBESENTINEL9999999999abcdef";
    await upsertProbeSnapshot({
      providerId: "anthropic",
      status: "unhealthy",
      httpStatus: 401,
      latencyMs: 85,
      errorClass: "auth",
      errorMessage: `Unauthorized with key ${sentinel}`,
      checkedAt: new Date().toISOString(),
      discoveredModels: ["anthropic/claude-sonnet-5-5"],
      discoverySource: "live",
      cached: false,
    });

    clearProbeCache();
    const probes = await loadProbeSnapshots();
    const anthropicProbe = probes.find((p) => p.providerId === "anthropic");
    assert.ok(anthropicProbe);
    assert.ok(!anthropicProbe.errorMessage?.includes(sentinel));

    hydrateProbeSnapshot(anthropicProbe);
    const statuses = listProviderStatuses();
    const st = statuses.find((s) => s.id === "anthropic");
    assert.ok(st);
    assert.equal(st.probe.discoveredModels.length, st.configured ? 1 : 0);
    clearProbeCache();
  });

  await runTest("enforceBudgetCap fails closed on max_steps and creates pending approval", async () => {
    let caught: unknown = null;
    try {
      await enforceBudgetCap({
        runId: "run-budget-steps",
        actorRole: "product",
        role: "researcher",
        stepsUsed: 5,
        policy: { maxCostUsdPerRun: 10, maxCostUsdPerDay: 50, maxSteps: 5 },
      });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof BudgetExceededError);
    assert.equal(caught.rule, "max_steps");
    assert.ok(caught.approvalRequestId);

    const pending = await listApprovalRequests("pending");
    const matching = pending.find((a) => a.id === caught.approvalRequestId);
    assert.ok(matching);
    assert.equal(matching.actionType, "budget.override");
    assert.equal(matching.status, "pending");
  });

  await runTest("enforceBudgetCap fails closed on max_cost_per_run and max_cost_per_day", async () => {
    await recordUsage({
      runId: "run-budget-cost",
      agentRole: "synthesizer",
      model: "anthropic/claude-opus-5-5",
      estimatedInputTokens: 1000,
      estimatedOutputTokens: 1000,
      estimatedCostUsd: 0.75,
    });

    let caughtRun: unknown = null;
    try {
      await enforceBudgetCap({
        runId: "run-budget-cost",
        actorRole: "viewer",
        role: "synthesizer",
        stepsUsed: 1,
        policy: { maxCostUsdPerRun: 0.5, maxCostUsdPerDay: 10, maxSteps: 20 },
      });
    } catch (err) {
      caughtRun = err;
    }
    assert.ok(caughtRun instanceof BudgetExceededError);
    assert.equal(caughtRun.rule, "max_cost_per_run");

    let caughtDay: unknown = null;
    try {
      await enforceBudgetCap({
        runId: "run-budget-other",
        actorRole: "viewer",
        role: "researcher",
        stepsUsed: 1,
        policy: { maxCostUsdPerRun: 5.0, maxCostUsdPerDay: 0.7, maxSteps: 20 },
      });
    } catch (err) {
      caughtDay = err;
    }
    assert.ok(caughtDay instanceof BudgetExceededError);
    assert.equal(caughtDay.rule, "max_cost_per_day");
  });

  await runTest("zero-secret sentinel: audit_logs and approval_requests redact all raw tokens", async () => {
    const sentinel = "sk-AUDITSENTINEL8888888888xyz";
    const googleSentinel = "AIzaSySentinelToken1234567890";

    const log = await appendAuditLog({
      actorRole: "admin",
      action: "sentinel.test",
      targetType: "test",
      targetId: "sentinel-1",
      detail: { raw: sentinel, gkey: googleSentinel },
    });
    const approval = await createApprovalRequest({
      runId: "sentinel-run",
      actionType: "test.action",
      targetServer: "test_server",
      summary: `Attempted leak ${sentinel} and ${googleSentinel}`,
      payload: { token: sentinel },
      requestedByRole: "viewer",
    });

    assert.ok(!log.detailJson?.includes(sentinel));
    assert.ok(!log.detailJson?.includes(googleSentinel));
    assert.ok(!approval.summary.includes(sentinel));
    assert.ok(!approval.summary.includes(googleSentinel));
    assert.ok(!approval.payloadJson.includes(sentinel));

    const logs = await listAuditLogs(20);
    assert.ok(logs.every((l) => !(l.detailJson ?? "").includes(sentinel)));
    const approvals = await listApprovalRequests();
    assert.ok(
      approvals.every(
        (a) => !a.summary.includes(sentinel) && !a.payloadJson.includes(sentinel),
      ),
    );
  });

  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly hold SQLite WAL handles after close().
  }

  const failed = results.filter((r) => !r.ok);
  process.stdout.write(
    `\nSummary: ${results.length - failed.length}/${results.length} L4 integration tests passed.\n\n`,
  );
  if (failed.length > 0) {
    process.exit(1);
  }
}

void main();
