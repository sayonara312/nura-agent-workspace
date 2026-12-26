import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { appendAuditLog } from "@/db/governance-repository";
import {
  deleteThread,
  getThreadWithMessages,
  updateThreadTitle,
} from "@/db/platform-repository";
import { getResearchRunById } from "@/db/repository";
import { approvalRequests, usageLedger } from "@/db/schema";
import { listPersistedTelemetry } from "@/db/telemetry-repository";
import { ActorForbiddenError, resolveActorFromHeaders } from "@/mastra/auth/actor";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { evaluateReport } from "@/mastra/evals/report-scorer";
import { redactUnknown } from "@/lib/redact-payload";
import {
  capVerdictForNewsItems,
  extractTier2JudgeFromSteps,
  normalizeRunErrorCode,
} from "@/lib/run-diagnostics";
import { getLocalQueuePosition } from "@/worker/queue";

const patchSchema = z.object({
  title: z.string().trim().min(1).max(120),
});

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const actor = resolveActorFromHeaders(req.headers);
  let data: Awaited<ReturnType<typeof getThreadWithMessages>>;
  try {
    data = await getThreadWithMessages(id, actor);
  } catch (err) {
    if (err instanceof ActorForbiddenError) {
      await appendAuditLog({
        actorRole: actor.role,
        action: "thread.read_denied",
        targetType: "thread",
        targetId: id,
        detail: { reason: "ownership_mismatch", actorUserId: actor.userId },
      });
      return NextResponse.json(
        { error: "Forbidden: you do not have access to this thread." },
        { status: 403 },
      );
    }
    throw err;
  }
  if (!data) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }

  // Hydrate linked research runs + eval scorecards for assistant turns (secret-redacted)
  const enrichedMessages = await Promise.all(
    data.messages.map(async (m) => {
      const safeMessage = {
        ...m,
        content: redactUnknown(m.content),
        meta: redactUnknown(m.meta),
      };
      if (!m.runId) return { ...safeMessage, run: null };
      const run = await getResearchRunById(m.runId);
      if (!run) return { ...safeMessage, run: null };
      const [telemetryRows, usageRows, pendingApprovalRows] = await Promise.all([
        listPersistedTelemetry(50, run.id),
        db
          .select({ estimatedCostUsd: usageLedger.estimatedCostUsd })
          .from(usageLedger)
          .where(eq(usageLedger.runId, run.id))
          .orderBy(desc(usageLedger.createdAt)),
        db
          .select({ id: approvalRequests.id })
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.runId, run.id),
              eq(approvalRequests.status, "pending"),
            ),
          ),
      ]);
      const totalLatencyMs = telemetryRows.reduce(
        (sum, t) => sum + (t.latencyMs || 0),
        0,
      );
      const totalFallbacks = telemetryRows.reduce(
        (sum, t) => sum + (t.fallbacksUsed || 0),
        0,
      );
      const totalCostUsd = usageRows.reduce(
        (sum, u) => sum + (Number(u.estimatedCostUsd) || 0),
        0,
      );
      const latestTel = telemetryRows[0] ?? null;
      const tier2Eval = extractTier2JudgeFromSteps(run.steps);
      return {
        ...safeMessage,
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
          eval: run.report
            ? redactUnknown(capVerdictForNewsItems(evaluateReport(run.report), tier2Eval))
            : null,
          tier2Eval: redactUnknown(tier2Eval),
          errorCode: normalizeRunErrorCode(run.errorMessage, run.status),
          queue:
            run.status === "queued" ? getLocalQueuePosition(run.id) : null,
          telemetrySummary: {
            totalLatencyMs,
            totalFallbacks,
            totalCostUsd,
            lastModel: latestTel?.model ?? null,
            lastProviderId: latestTel?.providerId ?? null,
            pendingApprovals: pendingApprovalRows.length,
          },
        },
      };
    }),
  );

  return NextResponse.json({
    thread: {
      ...data.thread,
      title: redactUnknown(data.thread.title),
    },
    messages: enrichedMessages,
  });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid thread title" },
      { status: 400 },
    );
  }

  const actor = resolveActorFromHeaders(request.headers);
  let thread: Awaited<ReturnType<typeof updateThreadTitle>>;
  try {
    thread = await updateThreadTitle(id, parsed.data.title, actor);
  } catch (err) {
    if (err instanceof ActorForbiddenError) {
      await appendAuditLog({
        actorRole: actor.role,
        action: "thread.update_denied",
        targetType: "thread",
        targetId: id,
        detail: { reason: "ownership_mismatch", actorUserId: actor.userId },
      });
      return NextResponse.json(
        { error: "Forbidden: you do not have permission to modify this thread." },
        { status: 403 },
      );
    }
    throw err;
  }
  if (!thread) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }

  await appendAuditLog({
    actorRole: actor.role,
    action: "thread.updated",
    targetType: "thread",
    targetId: id,
    detail: { titleLength: thread.title.length, actorUserId: actor.userId },
  });

  return NextResponse.json({ thread });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(req, {
    permission: "canManageMcp",
    deniedAction: "thread.delete_denied",
    targetType: "thread",
    targetId: id,
    message: "Forbidden: only infra or admin can delete threads.",
  });
  if (!auth.ok) return auth.response;

  const actor = resolveActorFromHeaders(req.headers);
  let ok: boolean;
  try {
    ok = await deleteThread(id, actor);
  } catch (err) {
    if (err instanceof ActorForbiddenError) {
      await appendAuditLog({
        actorRole: actor.role,
        action: "thread.delete_denied",
        targetType: "thread",
        targetId: id,
        detail: { reason: "ownership_mismatch", actorUserId: actor.userId },
      });
      return NextResponse.json(
        { error: "Forbidden: you do not have permission to delete this thread." },
        { status: 403 },
      );
    }
    throw err;
  }
  if (!ok) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "thread.deleted",
    targetType: "thread",
    targetId: id,
  });
  return NextResponse.json({ deleted: true });
}
