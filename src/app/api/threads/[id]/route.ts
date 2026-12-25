import { NextResponse } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import {
  deleteThread,
  getThreadWithMessages,
} from "@/db/platform-repository";
import { getResearchRunById } from "@/db/repository";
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
  const { id } = await context.params;
  const data = await getThreadWithMessages(id);
  if (!data) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }

  // Hydrate linked research runs + eval scorecards for assistant turns
  const enrichedMessages = await Promise.all(
    data.messages.map(async (m) => {
      if (!m.runId) return { ...m, run: null };
      const run = await getResearchRunById(m.runId);
      if (!run) return { ...m, run: null };
      const tier2Eval = extractTier2JudgeFromSteps(run.steps);
      return {
        ...m,
        run: {
          ...run,
          eval: run.report
            ? capVerdictForNewsItems(evaluateReport(run.report), tier2Eval)
            : null,
          tier2Eval,
          errorCode: normalizeRunErrorCode(run.errorMessage, run.status),
          queue:
            run.status === "queued" ? getLocalQueuePosition(run.id) : null,
        },
      };
    }),
  );

  return NextResponse.json({
    thread: data.thread,
    messages: enrichedMessages,
  });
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

  const ok = await deleteThread(id);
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
