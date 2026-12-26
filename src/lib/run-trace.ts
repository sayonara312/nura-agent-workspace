import { desc, eq } from "drizzle-orm";
import { db, ensureDbInitialized } from "@/db";
import { getResearchRunById } from "@/db/repository";
import {
  approvalRequests,
  auditLogs,
  messages,
  threads,
  usageLedger,
} from "@/db/schema";
import { listPersistedTelemetry } from "@/db/telemetry-repository";
import { redactUnknown } from "@/lib/redact-payload";
import {
  capVerdictForNewsItems,
  extractTier2JudgeFromSteps,
  normalizeRunErrorCode,
} from "@/lib/run-diagnostics";
import type { ActorContext } from "@/mastra/auth/actor";
import { evaluateReport } from "@/mastra/evals/report-scorer";
import { getLocalQueuePosition } from "@/worker/queue";

/**
 * Shared secret-redacted payload builder for `GET /api/runs/[id]` so both the
 * HTTP handler and contract tests exercise the exact same redaction logic.
 */
export async function buildRunTracePayload(id: string, actor?: ActorContext) {
  await ensureDbInitialized();
  const run = await getResearchRunById(id, actor);
  if (!run) return null;

  const [usageRows, telemetryRows, auditRows, approvalRows, linkedMsgRows] =
    await Promise.all([
      db
        .select()
        .from(usageLedger)
        .where(eq(usageLedger.runId, id))
        .orderBy(desc(usageLedger.createdAt)),
      listPersistedTelemetry(100, id),
      db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.targetId, id))
        .orderBy(desc(auditLogs.createdAt))
        .limit(50),
      db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.runId, id))
        .orderBy(desc(approvalRequests.createdAt))
        .limit(20),
      db
        .select({ threadId: messages.threadId })
        .from(messages)
        .where(eq(messages.runId, id))
        .limit(1),
    ]);

  let linkedThread: { id: string; title: string } | null = null;
  const linkedThreadId = linkedMsgRows[0]?.threadId;
  if (linkedThreadId) {
    const [tRow] = await db
      .select({ id: threads.id, title: threads.title })
      .from(threads)
      .where(eq(threads.id, linkedThreadId))
      .limit(1);
    if (tRow) {
      linkedThread = { id: tRow.id, title: redactUnknown(tRow.title) };
    }
  }

  const tier2Eval = extractTier2JudgeFromSteps(run.steps);
  const evalResult = run.report
    ? capVerdictForNewsItems(evaluateReport(run.report), tier2Eval)
    : null;
  const telemetryErrorClass =
    telemetryRows.find((t) => Boolean(t.errorClass))?.errorClass ?? null;
  const errorCode = normalizeRunErrorCode(
    run.errorMessage,
    run.status,
    telemetryErrorClass,
  );
  const failedTelemetryCount = telemetryRows.filter(
    (t) => t.outcome !== "ok" || Boolean(t.errorClass),
  ).length;
  const failedStepCount = run.steps.filter((s) => s.status === "failed").length;
  const errorCount = failedTelemetryCount + failedStepCount;
  const errorPenalty = Math.min(
    100,
    errorCount > 0 ? errorCount * 15 : run.status === "failed" ? 30 : 0,
  );
  const reliabilityScore = Math.max(0, 100 - errorPenalty);
  const queue =
    run.status === "queued" ||
    run.status === "planning" ||
    run.status === "researching" ||
    run.status === "critiquing" ||
    run.status === "synthesizing"
      ? getLocalQueuePosition(run.id)
      : null;
  const totalCostUsd = usageRows.reduce(
    (sum, r) => sum + (Number(r.estimatedCostUsd) || 0),
    0,
  );
  const totalInputTokens = usageRows.reduce(
    (sum, r) => sum + r.estimatedInputTokens,
    0,
  );
  const totalOutputTokens = usageRows.reduce(
    (sum, r) => sum + r.estimatedOutputTokens,
    0,
  );

  return {
    run: {
      ...run,
      query: redactUnknown(run.query),
      title: redactUnknown(run.title),
      errorMessage: redactUnknown(run.errorMessage),
      plan: redactUnknown(run.plan),
      critique: redactUnknown(run.critique),
      report: redactUnknown(run.report),
      steps: redactUnknown(run.steps),
      citations: redactUnknown(run.citations),
      thread: linkedThread,
      eval: redactUnknown(evalResult),
      tier2Eval: redactUnknown(tier2Eval),
      errorCode,
      errorCount,
      errorPenalty,
      reliabilityScore,
      queue,
      trace: {
        totalCostUsd: Number(totalCostUsd.toFixed(6)),
        totalInputTokens,
        totalOutputTokens,
        usage: usageRows,
        telemetry: redactUnknown(telemetryRows),
        auditLogs: redactUnknown(auditRows),
        approvals: redactUnknown(approvalRows),
      },
    },
  };
}
