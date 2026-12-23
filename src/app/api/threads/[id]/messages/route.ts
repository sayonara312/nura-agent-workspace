import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import {
  addThreadMessage,
  getAgentProfileById,
  getThreadWithMessages,
  listSkills,
} from "@/db/platform-repository";
import { createResearchRun } from "@/db/repository";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import { resolveRoleFromHeaders } from "@/mastra/auth/scopes";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import { selectSkillsForQuery } from "@/mastra/skills/loader";
import { enqueueResearchJob } from "@/worker/queue";

const messageSchema = z.object({
  content: z.string().min(2).max(2000),
  agentProfileId: z.string().optional(),
  maxSubAgents: z.number().int().min(1).max(5).default(3),
});

/**
 * Multi-turn thread message endpoint:
 * 1. Saves the user message to the thread.
 * 2. Loads recent thread history for follow-up context.
 * 3. Loads progressive-disclosure Skills matching the query.
 * 4. Intersects agent MCP scope with caller RBAC role (zero escalation).
 * 5. Enqueues an async background run and links it to an assistant message.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id: threadId } = await context.params;
  const existing = await getThreadWithMessages(threadId);
  if (!existing) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = messageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid message" },
      { status: 400 },
    );
  }

  const selectedAgentId =
    parsed.data.agentProfileId ??
    existing.thread.agentProfileId ??
    "deep-researcher";
  const agentProfile = await getAgentProfileById(selectedAgentId);
  if (!agentProfile) {
    return NextResponse.json(
      { error: "Agent not found", code: "AGENT_NOT_FOUND" },
      { status: 404 },
    );
  }
  if (!agentProfile.enabled) {
    return NextResponse.json(
      { error: "Agent is disabled", code: "AGENT_DISABLED" },
      { status: 409 },
    );
  }

  const readiness = checkLiveResearchReadiness();
  if (!readiness.ready) {
    return NextResponse.json(
      {
        error: readiness.message,
        code: "LIVE_KEYS_MISSING",
        missing: readiness.missing,
      },
      { status: 503 },
    );
  }

  const role = resolveRoleFromHeaders(request.headers);
  const allSkills = await listSkills();

  const skillMatch = selectSkillsForQuery(
    parsed.data.content,
    allSkills,
    agentProfile.skillIds,
  );

  // Zero privilege escalation: agent servers ∩ caller RBAC role
  const allowedMcpServers = resolveRunMcpScope(role, agentProfile.allowedMcpServers);

  const userMessage = await addThreadMessage({
    threadId,
    sender: "user",
    content: parsed.data.content,
  });

  // Build compact multi-turn context from last 6 messages
  const recentHistory = existing.messages.slice(-6);
  const historyBlock =
    recentHistory.length > 0
      ? recentHistory
          .map((m) => `${m.sender.toUpperCase()}: ${m.content.slice(0, 260)}`)
          .join("\n")
      : "";

  const composedQueryParts: string[] = [];
  composedQueryParts.push(
    `[Agent:${agentProfile.name} v${agentProfile.promptVersion}]`,
  );
  if (skillMatch.promptBlock) {
    composedQueryParts.push(skillMatch.promptBlock);
  }
  if (historyBlock) {
    composedQueryParts.push(`Prior conversation:\n${historyBlock}`);
  }
  composedQueryParts.push(parsed.data.content);

  const mode = "live" as const;
  const runId = await createResearchRun({
    query: parsed.data.content,
    mode,
    maxSubAgents: parsed.data.maxSubAgents,
  });

  const assistantMessage = await addThreadMessage({
    threadId,
    sender: "assistant",
    content: "",
    runId,
    meta: {
      agentId: agentProfile.id,
      agentName: agentProfile.name,
      promptVersion: agentProfile.promptVersion,
      skillsLoaded: skillMatch.loaded.map((s) => s.id),
      role,
    },
  });

  await appendAuditLog({
    actorRole: role,
    action: "thread.message_created",
    targetType: "thread",
    targetId: threadId,
    detail: {
      runId,
      agentId: agentProfile.id,
      allowedServerCount: allowedMcpServers ? allowedMcpServers.length : "all",
    },
  });

  await enqueueResearchJob({
    runId,
    query: composedQueryParts.join("\n\n"),
    maxSubAgents: parsed.data.maxSubAgents,
    mode,
    role,
    allowedMcpServers,
  });

  return NextResponse.json(
    {
      threadId,
      runId,
      userMessage,
      assistantMessage,
      skillsLoaded: skillMatch.loaded.map((s) => s.id),
      role,
      allowedMcpServers: allowedMcpServers ?? ["*"],
    },
    { status: 202 },
  );
}
