import { NextRequest, NextResponse } from "next/server";
import { appendAuditLog, cancelResearchRun } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { abortLocalRun } from "@/worker/run-abort-registry";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "run.cancel_denied",
    targetType: "research_run",
    targetId: id,
    message: "Forbidden: only infra or admin can cancel research runs.",
  });
  if (!auth.ok) return auth.response;

  const ok = await cancelResearchRun(id);
  if (!ok) {
    return NextResponse.json(
      { error: "Run not found or already finished" },
      { status: 409 },
    );
  }

  abortLocalRun(id);

  await appendAuditLog({
    actorRole: auth.role,
    action: "run.cancelled",
    targetType: "research_run",
    targetId: id,
  });

  return NextResponse.json({ cancelled: true, runId: id });
}
