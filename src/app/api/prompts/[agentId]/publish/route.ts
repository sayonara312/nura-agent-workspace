import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { publishPromptVersion } from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { runPromptPublishGate } from "@/mastra/security/prompt-publish-gate";

const publishSchema = z.object({
  rolePrompt: z.string().min(1).max(10_000),
  changeNote: z.string().max(240).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageModels",
    deniedAction: "prompt.publish_denied",
    targetType: "prompt_version",
    targetId: agentId,
    message: "Forbidden: only admin can publish prompt versions.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = publishSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid prompt payload" },
      { status: 400 },
    );
  }

  const gate = runPromptPublishGate(parsed.data.rolePrompt);
  if (!gate.ok) {
    await appendAuditLog({
      actorRole: auth.role,
      action: "prompt.publish_blocked",
      targetType: "prompt_version",
      targetId: agentId,
      detail: { score: gate.score, blockers: gate.blockers },
    });
    return NextResponse.json(
      {
        error: "Prompt publish gate blocked this version.",
        code: "PROMPT_GATE_BLOCKED",
        gate,
      },
      { status: 422 },
    );
  }

  const published = await publishPromptVersion({
    agentId,
    rolePrompt: parsed.data.rolePrompt,
    createdByRole: auth.role,
    changeNote: parsed.data.changeNote,
    gateStatus: "passed",
  });
  if (!published) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  await appendAuditLog({
    actorRole: auth.role,
    action: "prompt.published",
    targetType: "prompt_version",
    targetId: published.version.id,
    detail: {
      agentId,
      version: published.version.version,
      score: gate.score,
      estimatedTokens: gate.estimatedTokens,
    },
  });

  return NextResponse.json({
    agent: published.agent,
    version: published.version,
    gate,
  });
}
