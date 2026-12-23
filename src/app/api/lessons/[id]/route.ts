import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import {
  deleteAgentLesson,
  updateAgentLessonStatus,
} from "@/db/repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const patchSchema = z.object({
  status: z.enum(["draft", "approved", "rejected"]),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canApproveLessons",
    deniedAction: "lesson.update_denied",
    targetType: "agent_lesson",
    targetId: id,
    message: "Forbidden: only infra or admin can approve or reject lessons.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid status value" },
      { status: 400 },
    );
  }

  const lesson = await updateAgentLessonStatus(id, parsed.data.status);
  if (!lesson) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "lesson.status_updated",
    targetType: "agent_lesson",
    targetId: lesson.id,
    detail: { status: parsed.data.status },
  });
  return NextResponse.json({ lesson });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(req, {
    permission: "canApproveLessons",
    deniedAction: "lesson.delete_denied",
    targetType: "agent_lesson",
    targetId: id,
    message: "Forbidden: only infra or admin can delete lessons.",
  });
  if (!auth.ok) return auth.response;

  const ok = await deleteAgentLesson(id);
  if (!ok) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "lesson.deleted",
    targetType: "agent_lesson",
    targetId: id,
  });
  return NextResponse.json({ deleted: true });
}
