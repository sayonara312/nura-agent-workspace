import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { createSkill, listSkills } from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const createSchema = z.object({
  id: z.string().min(2).max(48).optional(),
  name: z.string().min(2).max(80),
  description: z.string().min(2).max(240),
  instructions: z.string().min(5).max(5000),
  tags: z.array(z.string()).default([]),
});

export async function GET() {
  await connection();
  const skills = await listSkills();
  return NextResponse.json({ skills });
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "skill.create_denied",
    targetType: "skill",
    targetId: "new",
    message: "Forbidden: only infra or admin can create skills.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid skill payload" },
      { status: 400 },
    );
  }

  try {
    const skill = await createSkill(parsed.data);
    await appendAuditLog({
      actorRole: auth.role,
      action: "skill.created",
      targetType: "skill",
      targetId: skill.id,
      detail: { version: skill.version },
    });
    return NextResponse.json({ skill }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create skill" },
      { status: 400 },
    );
  }
}
