import { NextRequest, NextResponse } from "next/server";
import { appendAuditLog, cancelResearchRun } from "@/db/governance-repository";
import { resolveRoleFromHeaders } from "@/mastra/auth/scopes";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const ok = await cancelResearchRun(id);
  if (!ok) {
    return NextResponse.json(
      { error: "Run not found or already finished" },
      { status: 409 },
    );
  }

  const role = resolveRoleFromHeaders(request.headers);
  await appendAuditLog({
    actorRole: role,
    action: "run.cancelled",
    targetType: "research_run",
    targetId: id,
  });

  return NextResponse.json({ cancelled: true, runId: id });
}
