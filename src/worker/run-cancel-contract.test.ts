import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Point DB to an isolated temp SQLite file BEFORE importing src/db modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-cancel-test-"));
const tempDbPath = path.join(tempDir, "test.db");
process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;

async function main() {
  const { createResearchRun, getResearchRunById, updateRunCheckpoint } =
    await import("@/db/repository");
  const { cancelResearchRun, isRunCancelled } = await import(
    "@/db/governance-repository"
  );
  const { abortLocalRun, clearLocalRun, hasLocalRun, registerLocalRun } =
    await import("./run-abort-registry");
  const { executeResearchJob } = await import("./research-worker");
  const { RunCancelledError, runDeepResearchWithEvents } = await import(
    "@/mastra/workflows/deep-research"
  );
  const { client } = await import("@/db");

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

  process.stdout.write("\n=== Nura ASI10 Run Cancel / Kill-Switch Contract Tests ===\n");

  await check("updateRunCheckpoint never overwrites cancelled status", async () => {
    const runId = await createResearchRun({
      query: "Verify cancelled checkpoint immutability",
      mode: "live",
      maxSubAgents: 2,
    });

    await updateRunCheckpoint(runId, { status: "researching" });
    assert.equal(await isRunCancelled(runId), false);

    const cancelled = await cancelResearchRun(runId);
    assert.equal(cancelled, true);
    assert.equal(await isRunCancelled(runId), true);

    // Attempt every non-cancelled transition that an in-flight worker could emit.
    for (const nextStatus of [
      "planning",
      "researching",
      "critiquing",
      "synthesizing",
      "completed",
      "failed",
    ] as const) {
      await updateRunCheckpoint(runId, {
        status: nextStatus,
        errorMessage: nextStatus === "failed" ? "should not overwrite" : undefined,
      });
      const detail = await getResearchRunById(runId);
      assert.equal(
        detail?.status,
        "cancelled",
        `updateRunCheckpoint must not overwrite cancelled with "${nextStatus}"`,
      );
      assert.equal(detail?.errorMessage, null);
    }

    // Re-cancelling an already cancelled run returns false.
    assert.equal(await cancelResearchRun(runId), false);
  });

  await check("abortLocalRun stops runDeepResearchWithEvents before the next step", async () => {
    const runId = "run_abort_local_001";
    const controller = registerLocalRun(runId);
    assert.equal(hasLocalRun(runId), true);

    const emitted: string[] = [];
    let abortCalled = false;

    try {
      await assert.rejects(
        () =>
          runDeepResearchWithEvents(
            "Verify local abort stops before LLM plan step",
            2,
            (event) => {
              emitted.push(event.type === "status" ? `status:${event.step}` : event.type);
              if (!abortCalled) {
                abortCalled = true;
                assert.equal(abortLocalRun(runId), true);
              }
            },
            {
              runId,
              signal: controller.signal,
              isCancelled: () => false,
            },
          ),
        (err: unknown) => err instanceof RunCancelledError && err.runId === runId,
      );

      assert.equal(abortCalled, true);
      assert.deepEqual(emitted, ["status:plan"]);
    } finally {
      clearLocalRun(runId, controller);
    }

    assert.equal(hasLocalRun(runId), false);
    assert.equal(abortLocalRun(runId), false);
  });

  await check("isCancelled callback stops runDeepResearchWithEvents before plan step", async () => {
    const runId = "run_db_cancel_001";
    const emitted: string[] = [];

    await assert.rejects(
      () =>
        runDeepResearchWithEvents(
          "Verify DB cancellation stops before first step",
          2,
          (event) => {
            emitted.push(event.type);
          },
          {
            runId,
            isCancelled: async () => true,
          },
        ),
      (err: unknown) => err instanceof RunCancelledError && err.runId === runId,
    );

    assert.deepEqual(emitted, []);
  });

  await check("executeResearchJob exits cleanly without marking cancelled run failed or completed and cleans registry", async () => {
    const runId = await createResearchRun({
      query: "Verify worker leaves cancelled run intact",
      mode: "live",
      maxSubAgents: 1,
    });
    assert.equal(await cancelResearchRun(runId), true);

    await executeResearchJob({
      runId,
      query: "Verify worker leaves cancelled run intact",
      maxSubAgents: 1,
      mode: "live",
      role: "admin",
    });

    assert.equal(hasLocalRun(runId), false, "worker must clean abort registry in finally");
    const detail = await getResearchRunById(runId);
    assert.equal(detail?.status, "cancelled");
    assert.equal(detail?.report, null);
    assert.equal(detail?.errorMessage, null);
  });

  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain the libsql file handle after close.
  }

  process.stdout.write(`\nSummary: ${passed}/${passed + failed} ASI10 cancel contract checks passed.\n\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
