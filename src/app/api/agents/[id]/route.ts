import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import {
  deleteAgentProfile,
  updateAgentProfile,
} from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const patchSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  description: z.string().min(2).max(240).optional(),
  rolePrompt: z.string().min(5).max(3000).optional(),
  modelRole: z
    .enum(["orchestrator", "researcher", "critic", "synthesizer"])
    .optional(),
  tokenBudget: z.number().int().min(500).max(32000).optional(),
  allowedMcpServers: z.array(z.string()).optional(),
  skillIds: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "agent.update_denied",
    targetType: "agent_profile",
    targetId: id,
    message: "Forbidden: only infra or admin can modify agents.",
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
      { error: parsed.error.issues[0]?.message ?? "Invalid patch payload" },
      { status: 400 },
    );
  }

  if (parsed.data.allowedMcpServers?.includes("*") && auth.role !== "admin") {
    await appendAuditLog({
      actorRole: auth.role,
      action: "agent.update_denied",
      targetType: "agent_profile",
      targetId: id,
      detail: { reason: "wildcard_mcp_requires_admin" },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can grant wildcard MCP server access." },
      { status: 403 },
    );
  }

  const agent = await updateAgentProfile(id, parsed.data);
  if (!agent) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "agent.updated",
    targetType: "agent_profile",
    targetId: agent.id,
    detail: { fields: Object.keys(parsed.data) },
  });
  return NextResponse.json({ agent });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(req, {
    permission: "canManageMcp",
    deniedAction: "agent.delete_denied",
    targetType: "agent_profile",
    targetId: id,
    message: "Forbidden: only infra or admin can delete agents.",
  });
  if (!auth.ok) return auth.response;

  const ok = await deleteAgentProfile(id);
  if (!ok) {
    return NextResponse.json(
      { error: "Agent not found or protected system agent" },
      { status: 400 },
    );
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "agent.deleted",
    targetType: "agent_profile",
    targetId: id,
  });
  return NextResponse.json({ deleted: true });
}
