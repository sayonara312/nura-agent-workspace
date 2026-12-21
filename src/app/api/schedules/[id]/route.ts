import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  createResearchRun,
  deleteSchedule,
  getScheduleById,
  markScheduleTriggered,
  updateSchedule,
} from "@/db/repository";
import { resolveAllowedMcpServers } from "@/mastra/auth/scopes";
import { enqueueResearchJob } from "@/worker/queue";

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().min(2).max(100).optional(),
  query: z.string().min(3).max(1000).optional(),
  cronExpression: z.string().min(9).max(80).optional(),
  timeZone: z.string().min(2).max(60).optional(),
  role: z.enum(["viewer", "product", "infra", "admin"]).optional(),
  maxSubAgents: z.number().int().min(1).max(5).optional(),
  triggerNow: z.boolean().optional(),
});

function hasLiveKeys(): boolean {
  const hasLlm =
    Boolean(process.env.OPENAI_API_KEY) ||
    Boolean(process.env.ANTHROPIC_API_KEY) ||
    Boolean(process.env.GOOGLE_API_KEY);
  return hasLlm && Boolean(process.env.TAVILY_API_KEY);
}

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

  if (parsed.data.triggerNow) {
    const existing = await getScheduleById(id);
    if (!existing) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
    }
    const mode = hasLiveKeys() ? "live" : "demo";
    const allowedMcpServers = resolveAllowedMcpServers(existing.role);
    const runId = await createResearchRun({
      query: `[Schedule:${existing.name}] ${existing.query}`,
      mode,
      maxSubAgents: existing.maxSubAgents,
    });
    await enqueueResearchJob({
      runId,
      query: `[Schedule:${existing.name}] ${existing.query}`,
      maxSubAgents: existing.maxSubAgents,
      mode,
      role: existing.role,
      allowedMcpServers,
    });
    const schedule = await markScheduleTriggered(existing, runId, new Date());
    return NextResponse.json({ schedule, runId });
  }

  try {
    const schedule = await updateSchedule(id, parsed.data);
    if (!schedule) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
    }
    return NextResponse.json({ schedule });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update schedule" },
      { status: 400 },
    );
  }
}

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const ok = await deleteSchedule(id);
  if (!ok) {
    return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
