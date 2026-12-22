import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { deleteSkill, updateSkill } from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const patchSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  description: z.string().min(2).max(240).optional(),
  instructions: z.string().min(5).max(5000).optional(),
  tags: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "skill.update_denied",
    targetType: "skill",
    targetId: id,
    message: "Forbidden: only infra or admin can modify skills.",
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
      { error: parsed.error.issues[0]?.message ?? "Invalid skill patch" },
      { status: 400 },
    );
  }

  const skill = await updateSkill(id, parsed.data);
  if (!skill) {
    return NextResponse.json({ error: "Skill not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "skill.updated",
    targetType: "skill",
    targetId: skill.id,
    detail: { fields: Object.keys(parsed.data) },
  });
  return NextResponse.json({ skill });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(req, {
    permission: "canManageMcp",
    deniedAction: "skill.delete_denied",
    targetType: "skill",
    targetId: id,
    message: "Forbidden: only infra or admin can delete skills.",
  });
  if (!auth.ok) return auth.response;

  const ok = await deleteSkill(id);
  if (!ok) {
    return NextResponse.json({ error: "Skill not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "skill.deleted",
    targetType: "skill",
    targetId: id,
  });
  return NextResponse.json({ deleted: true });
}
