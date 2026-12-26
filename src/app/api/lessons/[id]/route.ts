import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import {
  deleteAgentLesson,
  updateAgentLesson,
} from "@/db/repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const patchSchema = z
  .object({
    status: z.enum(["draft", "approved", "rejected"]).optional(),
    domain: z.string().min(2).max(60).optional(),
    kind: z.enum(["lesson", "skill_draft"]).optional(),
    title: z.string().min(3).max(120).optional(),
    failurePattern: z.string().min(3).max(400).optional(),
    lessonRule: z.string().min(5).max(500).optional(),
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: "At least one field must be provided",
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
    message: "Forbidden: only infra or admin can approve, edit, or reject lessons.",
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
      { error: parsed.error.issues[0]?.message ?? "Invalid lesson update payload" },
      { status: 400 },
    );
  }

  const lesson = await updateAgentLesson(id, parsed.data);
  if (!lesson) {
    return NextResponse.json({ error: "Lesson not found" }, { status: 404 });
  }
  const fields = Object.keys(parsed.data);
  await appendAuditLog({
    actorRole: auth.role,
    action: fields.length === 1 && fields[0] === "status" ? "lesson.status_updated" : "lesson.updated",
    targetType: "agent_lesson",
    targetId: lesson.id,
    detail: { fields, status: lesson.status },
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
