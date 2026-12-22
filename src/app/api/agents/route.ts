import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import {
  createAgentProfile,
  listAgentProfiles,
} from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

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
  skillIds: z.array(z.string()).default([]),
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

  if (parsed.data.allowedMcpServers.includes("*") && auth.role !== "admin") {
    await appendAuditLog({
      actorRole: auth.role,
      action: "agent.create_denied",
      targetType: "agent_profile",
      targetId: parsed.data.id ?? "new",
      detail: { reason: "wildcard_mcp_requires_admin" },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can grant wildcard MCP server access." },
      { status: 403 },
    );
  }

  try {
    const agent = await createAgentProfile(parsed.data);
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
