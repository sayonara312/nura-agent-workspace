import { NextRequest, NextResponse } from "next/server";
import { ensureDynamicRequest } from "@/lib/next-connection";
import { inArray, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { appendAuditLog } from "@/db/governance-repository";
import { createThread, listThreads } from "@/db/platform-repository";
import { approvalRequests, messages, researchRuns } from "@/db/schema";
import { resolveActorFromHeaders, type ThreadVisibility } from "@/mastra/auth/actor";

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "planning",
  "researching",
  "critiquing",
  "synthesizing",
]);

type ThreadLiveStatus = "running" | "pending_approval" | "error" | "ok" | "idle";

const createSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  agentProfileId: z.string().min(1).max(60).optional(),
  teamId: z.string().min(1).max(80).nullable().optional(),
  visibility: z.enum(["private", "channel", "team"]).optional(),
});

export async function GET(request: NextRequest) {
  await ensureDynamicRequest();
  const actor = resolveActorFromHeaders(request.headers);
  const { searchParams } = request.nextUrl;
  const platform = searchParams.get("platform")?.trim() || undefined;
  const agentProfileId = searchParams.get("agentProfileId")?.trim() || undefined;
  const rawVisibility = searchParams.get("visibility")?.trim() || undefined;
  const visibility =
    rawVisibility &&
    ["private", "channel", "team", "schedule", "all"].includes(rawVisibility)
      ? (rawVisibility as ThreadVisibility | "all")
      : undefined;
  const q = searchParams.get("q")?.trim() || undefined;
  const rawLimit = Number(searchParams.get("limit") ?? "40");
  const limit = Number.isFinite(rawLimit) ? rawLimit : 40;
  const threadList = await listThreads({
    limit,
    platform,
    agentProfileId,
    visibility,
    q,
    actor,
  });

  if (threadList.length === 0) {
    return NextResponse.json({ threads: [] });
  }

  const threadIds = threadList.map((t) => t.id);
  const msgRows = await db
    .select({
      threadId: messages.threadId,
      sender: messages.sender,
      runId: messages.runId,
      metaJson: messages.metaJson,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(inArray(messages.threadId, threadIds));

  const runIds = Array.from(
    new Set(msgRows.map((m) => m.runId).filter((id): id is string => Boolean(id))),
  );

  const [runRows, pendingApprovalRows] =
    runIds.length > 0
      ? await Promise.all([
          db
            .select({ id: researchRuns.id, status: researchRuns.status })
            .from(researchRuns)
            .where(inArray(researchRuns.id, runIds)),
          db
            .select({ runId: approvalRequests.runId })
            .from(approvalRequests)
            .where(eq(approvalRequests.status, "pending")),
        ])
      : [[], []];

  const runStatusMap = new Map(runRows.map((r) => [r.id, r.status]));
  const pendingRunIds = new Set(
    pendingApprovalRows.map((a) => a.runId).filter((id): id is string => Boolean(id)),
  );

  const msgByThread = new Map<string, typeof msgRows>();
  for (const m of msgRows) {
    const arr = msgByThread.get(m.threadId);
    if (arr) arr.push(m);
    else msgByThread.set(m.threadId, [m]);
  }

  const enriched = threadList.map((thread) => {
    const tMsgs = msgByThread.get(thread.id) ?? [];
    let runCount = 0;
    let runningCount = 0;
    let failedRunCount = 0;
    let pendingApprovalCount = 0;
    let latestActivityStatus: string | null = null;
    let latestAssistantTs = "";

    for (const m of tMsgs) {
      if (m.runId) {
        runCount += 1;
        const st = runStatusMap.get(m.runId);
        if (st && ACTIVE_RUN_STATUSES.has(st)) runningCount += 1;
        if (st === "failed") failedRunCount += 1;
        if (pendingRunIds.has(m.runId)) pendingApprovalCount += 1;
      }
      if (m.sender === "assistant" && m.metaJson && m.createdAt >= latestAssistantTs) {
        latestAssistantTs = m.createdAt;
        try {
          const meta = JSON.parse(m.metaJson) as {
            activity?: { status?: string };
          };
          latestActivityStatus =
            typeof meta?.activity?.status === "string" ? meta.activity.status : null;
        } catch {
          latestActivityStatus = null;
        }
      }
    }

    let status: ThreadLiveStatus = "idle";
    if (runningCount > 0) status = "running";
    else if (pendingApprovalCount > 0) status = "pending_approval";
    else if (failedRunCount > 0 || latestActivityStatus === "failed") status = "error";
    else if (tMsgs.length > 0) status = "ok";

    return {
      ...thread,
      status,
      messageCount: tMsgs.length,
      runCount,
      failedRunCount,
      pendingApprovalCount,
    };
  });

  return NextResponse.json({ threads: enriched });
}

export async function POST(request: NextRequest) {
  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid thread payload" }, { status: 400 });
  }

  const actor = resolveActorFromHeaders(request.headers);
  const requestedTeamId = parsed.data.teamId?.trim().toLowerCase() || null;
  const safeTeamId =
    requestedTeamId && (actor.role === "admin" || actor.teamIds.includes(requestedTeamId))
      ? requestedTeamId
      : actor.teamIds[0] ?? null;
  const thread = await createThread({
    title: parsed.data.title ?? "New thread",
    agentProfileId: parsed.data.agentProfileId ?? "deep-researcher",
    role: actor.role,
    ownerUserId: actor.userId,
    teamId: safeTeamId,
    visibility: parsed.data.visibility ?? "private",
  });
  await appendAuditLog({
    actorRole: actor.role,
    action: "thread.created",
    targetType: "thread",
    targetId: thread.id,
    detail: {
      agentProfileId: thread.agentProfileId,
      visibility: thread.visibility,
      ownerUserId: actor.userId,
    },
  });
  return NextResponse.json({ thread }, { status: 201 });
}
