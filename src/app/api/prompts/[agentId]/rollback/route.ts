import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { rollbackPromptVersion } from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const rollbackSchema = z.object({
  targetVersion: z.number().int().min(1),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageModels",
    deniedAction: "prompt.rollback_denied",
    targetType: "prompt_version",
    targetId: agentId,
    message: "Forbidden: only admin can rollback prompt versions.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = rollbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid rollback payload" },
      { status: 400 },
    );
  }

  const rolled = await rollbackPromptVersion({
    agentId,
    targetVersion: parsed.data.targetVersion,
    createdByRole: auth.role,
  });
  if (!rolled) {
    return NextResponse.json(
      { error: "Agent or target prompt version not found" },
      { status: 404 },
    );
  }

  await appendAuditLog({
    actorRole: auth.role,
    action: "prompt.rolled_back",
    targetType: "prompt_version",
    targetId: rolled.version.id,
    detail: {
      agentId,
      targetVersion: parsed.data.targetVersion,
      newVersion: rolled.version.version,
    },
  });

  return NextResponse.json({
    agent: rolled.agent,
    version: rolled.version,
  });
}
