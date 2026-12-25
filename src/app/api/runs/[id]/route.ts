import { NextResponse, connection } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db, ensureDbInitialized } from "@/db";
import { deleteResearchRun, getResearchRunById } from "@/db/repository";
import {
  approvalRequests,
  auditLogs,
  usageLedger,
} from "@/db/schema";
import { listPersistedTelemetry } from "@/db/telemetry-repository";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { evaluateReport } from "@/mastra/evals/report-scorer";
import {
  capVerdictForNewsItems,
  extractTier2JudgeFromSteps,
  normalizeRunErrorCode,
} from "@/lib/run-diagnostics";
import { getLocalQueuePosition } from "@/worker/queue";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  await connection();
  await ensureDbInitialized();
  const { id } = await context.params;
  const run = await getResearchRunById(id);
  if (!run) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }

  const [usageRows, telemetryRows, auditRows, approvalRows] = await Promise.all([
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
  ]);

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
    errorCount > 0
      ? errorCount * 15
      : run.status === "failed"
        ? 30
        : 0,
  );
  const reliabilityScore = Math.max(0, 100 - errorPenalty);
  const queue =
    run.status === "queued" || run.status === "planning" || run.status === "researching" || run.status === "critiquing" || run.status === "synthesizing"
      ? getLocalQueuePosition(run.id)
      : null;
  const totalCostUsd = usageRows.reduce(
    (sum, r) => sum + (Number(r.estimatedCostUsd) || 0),
    0,
  );
  const totalInputTokens = usageRows.reduce((sum, r) => sum + r.estimatedInputTokens, 0);
  const totalOutputTokens = usageRows.reduce((sum, r) => sum + r.estimatedOutputTokens, 0);

  return NextResponse.json({
    run: {
      ...run,
      eval: evalResult,
      tier2Eval,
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
        telemetry: telemetryRows,
        auditLogs: auditRows,
        approvals: approvalRows,
      },
    },
  });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(req, {
    permission: "canManageMcp",
    deniedAction: "run.delete_denied",
    targetType: "research_run",
    targetId: id,
    message: "Forbidden: only infra or admin can delete research runs.",
  });
  if (!auth.ok) return auth.response;

  const ok = await deleteResearchRun(id);
  if (!ok) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "run.deleted",
    targetType: "research_run",
    targetId: id,
  });
  return NextResponse.json({ deleted: true });
}
