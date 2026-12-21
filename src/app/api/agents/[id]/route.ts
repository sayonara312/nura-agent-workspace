import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  deleteAgentProfile,
  updateAgentProfile,
} from "@/db/platform-repository";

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

  const agent = await updateAgentProfile(id, parsed.data);
  if (!agent) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }
  return NextResponse.json({ agent });
}

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const ok = await deleteAgentProfile(id);
  if (!ok) {
    return NextResponse.json(
      { error: "Agent not found or protected system agent" },
      { status: 400 },
    );
  }
  return NextResponse.json({ deleted: true });
}
