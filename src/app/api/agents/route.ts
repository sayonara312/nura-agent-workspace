import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import {
  createAgentProfile,
  listAgentProfiles,
} from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { validateAgentServerAssignment } from "@/mastra/auth/effective-mcp";
import { listMcpServerSummaries } from "@/mastra/mcp/registry";

const createSchema = z.object({
  id: z.string().min(2).max(48).optional(),
  name: z.string().min(2).max(80),
  description: z.string().min(2).max(240),
  rolePrompt: z.string().min(5).max(3000),
  modelRole: z
    .enum(["orchestrator", "researcher", "critic", "synthesizer"])
    .default("researcher"),
  tokenBudget: z.number().int().min(500).max(32000).default(6000),
  allowedMcpServers: z.array(z.string()).default([]),
  allowedTools: z.array(z.string()).optional(),
  skillIds: z.array(z.string()).default([]),
  allowDynamicSubAgents: z.boolean().optional(),
  maxSubAgents: z.number().int().min(1).max(5).optional(),
});

export async function GET() {
  await connection();
  const agents = await listAgentProfiles();
  return NextResponse.json({ agents });
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "agent.create_denied",
    targetType: "agent_profile",
    targetId: "new",
    message: "Forbidden: only infra or admin can create agents.",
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
      { error: parsed.error.issues[0]?.message ?? "Invalid agent payload" },
      { status: 400 },
    );
  }

  const registeredIds = listMcpServerSummaries().servers.map((s) => s.id);
  const assignment = validateAgentServerAssignment(
    auth.role,
    parsed.data.allowedMcpServers,
    registeredIds,
  );
  if (!assignment.ok) {
    await appendAuditLog({
      actorRole: auth.role,
      action: "agent.create_denied",
      targetType: "agent_profile",
      targetId: parsed.data.id ?? "new",
      detail: { reason: assignment.reason, invalidIds: assignment.invalidIds },
    });
    return NextResponse.json({ error: assignment.message }, { status: assignment.status });
  }

  try {
    const agent = await createAgentProfile({
      ...parsed.data,
      allowedMcpServers: assignment.sanitized,
    });
    await appendAuditLog({
      actorRole: auth.role,
      action: "agent.created",
      targetType: "agent_profile",
      targetId: agent.id,
      detail: { modelRole: agent.modelRole, tokenBudget: agent.tokenBudget },
    });
    return NextResponse.json({ agent }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create agent" },
      { status: 400 },
    );
  }
}
