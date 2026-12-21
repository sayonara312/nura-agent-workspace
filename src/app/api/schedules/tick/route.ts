import { NextRequest, NextResponse } from "next/server";
import {
  createResearchRun,
  getDueSchedules,
  markScheduleTriggered,
} from "@/db/repository";
import { resolveAllowedMcpServers } from "@/mastra/auth/scopes";
import { enqueueResearchJob } from "@/worker/queue";

function hasLiveKeys(): boolean {
  const hasLlm =
    Boolean(process.env.OPENAI_API_KEY) ||
    Boolean(process.env.ANTHROPIC_API_KEY) ||
    Boolean(process.env.GOOGLE_API_KEY);
  return hasLlm && Boolean(process.env.TAVILY_API_KEY);
}

/**
 * Cron tick endpoint (call every minute from Docker crond, Vercel Cron, or Inngest).
 * Protected by `CRON_SECRET` when configured (`Authorization: Bearer <secret>`).
 * Advances `nextRunAt` immediately after enqueueing so the same window never double-fires.
 */
export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const auth = request.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  const now = new Date();
  const due = await getDueSchedules(now.toISOString());
  const mode = hasLiveKeys() ? "live" : "demo";
  const triggered: Array<{ scheduleId: string; name: string; runId: string }> = [];

  for (const schedule of due) {
    const allowedMcpServers = resolveAllowedMcpServers(schedule.role);
    const taggedQuery = `[Schedule:${schedule.name}] ${schedule.query}`;
    const runId = await createResearchRun({
      query: taggedQuery,
      mode,
      maxSubAgents: schedule.maxSubAgents,
    });

    await markScheduleTriggered(schedule, runId, now);

    await enqueueResearchJob({
      runId,
      query: taggedQuery,
      maxSubAgents: schedule.maxSubAgents,
      mode,
      role: schedule.role,
      allowedMcpServers,
    });

    triggered.push({ scheduleId: schedule.id, name: schedule.name, runId });
  }

  return NextResponse.json({
    checkedAt: now.toISOString(),
    dueCount: due.length,
    triggered,
  });
}
