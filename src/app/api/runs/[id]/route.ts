import { NextResponse } from "next/server";
import { ensureDynamicRequest } from "@/lib/next-connection";
import { appendAuditLog } from "@/db/governance-repository";
import { deleteResearchRun } from "@/db/repository";
import { buildRunTracePayload } from "@/lib/run-trace";
import { ActorForbiddenError, resolveActorFromHeaders } from "@/mastra/auth/actor";
import { requireAuthorization } from "@/mastra/auth/api-guard";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  await ensureDynamicRequest();
  const { id } = await context.params;
  const actor = resolveActorFromHeaders(req.headers);
  let payload: Awaited<ReturnType<typeof buildRunTracePayload>>;
  try {
    payload = await buildRunTracePayload(id, actor);
  } catch (err) {
    if (err instanceof ActorForbiddenError) {
      await appendAuditLog({
        actorRole: actor.role,
        action: "run.read_denied",
        targetType: "research_run",
        targetId: id,
        detail: { reason: "ownership_mismatch", actorUserId: actor.userId },
      });
      return NextResponse.json(
        { error: "Forbidden: you do not have access to this run." },
        { status: 403 },
      );
    }
    throw err;
  }
  if (!payload) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }
  return NextResponse.json(payload);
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
