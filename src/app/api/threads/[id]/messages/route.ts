import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import {
  addThreadMessage,
  getAgentProfileById,
  getThreadWithMessages,
  listSkills,
} from "@/db/platform-repository";
import {
  ActorForbiddenError,
  canWriteThread,
  resolveActorFromHeaders,
} from "@/mastra/auth/actor";
import { CapabilityDeniedError } from "@/mastra/auth/capabilities";
import { authorizeAgentExecution } from "@/mastra/auth/choke-point";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import {
  buildCleanResearchQuery,
  formatClarifyingMessage,
  routeChatIntent,
} from "@/mastra/chat/intent-router";
import { BudgetExceededError } from "@/mastra/governance/budget";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import {
  executeUnifiedAgent,
  RuntimeTimeoutError,
} from "@/mastra/runtime/unified-runtime";
import {
  SAFE_PROMPT_LEAK_FALLBACK,
  isPromptExtractionAttempt,
} from "@/mastra/security/prompt-guard";
import { selectSkillsForQuery } from "@/mastra/skills/loader";
import { submitResearchRun } from "@/worker/submit-research-run";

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
 * 5. Enqueues an async background run and links it to an assistant message,
 *    carrying the agent's role prompt, model role and token budget.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id: threadId } = await context.params;
  const actor = resolveActorFromHeaders(request.headers);
  let existing: Awaited<ReturnType<typeof getThreadWithMessages>>;
  try {
    existing = await getThreadWithMessages(threadId, actor);
  } catch (err) {
    if (err instanceof ActorForbiddenError) {
      await appendAuditLog({
        actorRole: actor.role,
        action: "thread.message_denied",
        targetType: "thread",
        targetId: threadId,
        detail: { reason: "ownership_mismatch", actorUserId: actor.userId },
      });
      return NextResponse.json(
        { error: "Forbidden: you do not have permission to post to this thread." },
        { status: 403 },
      );
    }
    throw err;
  }
  if (!existing) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }
  if (!canWriteThread(actor, existing.thread)) {
    await appendAuditLog({
      actorRole: actor.role,
      action: "thread.message_denied",
      targetType: "thread",
      targetId: threadId,
      detail: { reason: "write_forbidden", actorUserId: actor.userId },
    });
    return NextResponse.json(
      { error: "Forbidden: you do not have permission to post to this thread." },
      { status: 403 },
    );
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

  const role = actor.role;

  // Unified choke-point check: (web, actor) ∩ channel_grant ∩ role policy ∩ agent policy
  const capabilities = await authorizeAgentExecution({
    actor: { role, userId: actor.userId, teamId: existing.thread.teamId ?? actor.teamIds[0] },
    channel: { platform: "web" },
    agent: {
      id: agentProfile.id,
      enabled: agentProfile.enabled,
      requestedMcpServers: agentProfile.allowedMcpServers,
      requestedTools: agentProfile.allowedTools,
      requestedSkills: agentProfile.skillIds,
      allowDynamicSubAgents: agentProfile.allowDynamicSubAgents,
      maxSubAgents: agentProfile.maxSubAgents,
    },
    maxSubAgents: parsed.data.maxSubAgents,
    deniedAuditAction: "thread.capability_denied",
    throwOnDeny: false,
  });
  if (!capabilities.allowed) {
    return NextResponse.json(
      {
        error: "Forbidden: you do not have permission to invoke this agent.",
        code: "AGENT_ACCESS_DENIED",
        deniedReasons: capabilities.deniedReasons,
      },
      { status: 403 },
    );
  }

  if (isPromptExtractionAttempt(parsed.data.content)) {
    await appendAuditLog({
      actorRole: role,
      action: "thread.blocked_prompt_extraction",
      targetType: "thread",
      targetId: threadId,
      detail: { reason: "prompt_extraction_attempt" },
    });
    return NextResponse.json(
      {
        error: SAFE_PROMPT_LEAK_FALLBACK,
        code: "PROMPT_EXTRACTION_BLOCKED",
      },
      { status: 400 },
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

  // Build compact multi-turn context from last 6 messages
  const recentHistory = existing.messages.slice(-6);
  const historyBlock =
    recentHistory.length > 0
      ? recentHistory
          .map((m) => `${m.sender.toUpperCase()}: ${m.content.slice(0, 260)}`)
          .join("\n")
      : "";

  const decision = await routeChatIntent({
    content: parsed.data.content,
    history: recentHistory.map((m) => ({
      sender: m.sender,
      content: m.content,
    })),
    agentName: agentProfile.name,
  });

  if (decision.intent === "direct_reply" || decision.intent === "clarify") {
    const isVi =
      /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(
        parsed.data.content,
      ) || /\b(chao|cam on|giup|toi|minh|ban)\b/i.test(parsed.data.content);

    const userMessage = await addThreadMessage({
      threadId,
      sender: "user",
      content: parsed.data.content,
    });
    const replyContent =
      decision.intent === "direct_reply"
        ? (decision.directReply?.trim() ?? "")
        : formatClarifyingMessage(decision.clarifyingQuestions, isVi);

    const assistantMessage = await addThreadMessage({
      threadId,
      sender: "assistant",
      content: replyContent,
      meta: {
        intent: decision.intent,
        reason: decision.reason,
        agentId: agentProfile.id,
        agentName: agentProfile.name,
        promptVersion: agentProfile.promptVersion,
        skillsLoaded: [],
        role,
      },
    });

    await appendAuditLog({
      actorRole: role,
      action: "thread.message_replied",
      targetType: "thread",
      targetId: threadId,
      detail: {
        intent: decision.intent,
        reason: decision.reason,
        agentId: agentProfile.id,
        runCreated: false,
      },
    });

    return NextResponse.json(
      {
        threadId,
        intent: decision.intent,
        runId: null,
        userMessage,
        assistantMessage,
        skillsLoaded: [],
        role,
        allowedMcpServers: [],
      },
      { status: 200 },
    );
  }

  if (decision.intent === "tool_agent") {
    const userMessage = await addThreadMessage({
      threadId,
      sender: "user",
      content: parsed.data.content,
    });

    try {
      const result = await executeUnifiedAgent({
        agentId: agentProfile.id,
        mode: "tool_agent",
        message: parsed.data.content,
        threadId,
        actor,
        capabilities,
        history: recentHistory.map((m) => ({
          sender: m.sender,
          content: m.content,
        })),
        contextMeta: {
          platform: "web",
          channelId: threadId,
          teamId: existing.thread.teamId ?? undefined,
          visibility: existing.thread.visibility,
        },
      });

      const assistantMessage = await addThreadMessage({
        threadId,
        sender: "assistant",
        content: result.reply,
        meta: {
          intent: "tool_agent",
          reason: decision.reason,
          agentId: result.agentId,
          agentName: result.agentName,
          promptVersion: agentProfile.promptVersion,
          modelUsed: result.modelUsed,
          skillsLoaded: [],
          role,
          allowedMcpServers: result.allowedMcpServers ?? ["*"],
          toolCalls: result.toolCalls,
          pendingApprovals: result.pendingApprovals,
          activity: result.activity,
        },
      });

      await appendAuditLog({
        actorRole: role,
        action: "thread.message_tool_agent_replied",
        targetType: "thread",
        targetId: threadId,
        detail: {
          intent: "tool_agent",
          reason: decision.reason,
          agentId: result.agentId,
          runId: result.runId,
          modelUsed: result.modelUsed,
          toolCallCount: result.toolCalls.length,
          pendingApprovalCount: result.pendingApprovals.length,
        },
      });

      return NextResponse.json(
        {
          threadId,
          intent: "tool_agent",
          runId: null,
          userMessage,
          assistantMessage,
          skillsLoaded: [],
          role,
          allowedMcpServers: result.allowedMcpServers ?? ["*"],
          pendingApprovals: result.pendingApprovals,
        },
        { status: 200 },
      );
    } catch (err) {
      if (err instanceof CapabilityDeniedError) {
        return NextResponse.json(
          {
            error: err.message,
            code: "CAPABILITY_DENIED",
            deniedReasons: err.decision.deniedReasons,
          },
          { status: 403 },
        );
      }
      if (err instanceof BudgetExceededError) {
        return NextResponse.json(
          {
            error: err.message,
            code: "BUDGET_EXCEEDED",
            approvalRequestId: err.approvalRequestId,
          },
          { status: 402 },
        );
      }
      if (err instanceof RuntimeTimeoutError) {
        return NextResponse.json(
          {
            error: err.message,
            code: "RUNTIME_TIMEOUT",
          },
          { status: 504 },
        );
      }
      throw err;
    }
  }

  const allSkills = await listSkills();

  const skillMatch = selectSkillsForQuery(
    parsed.data.content,
    allSkills,
    capabilities.allowedSkills,
  );

  // Zero privilege escalation: channel/user ∩ agent servers ∩ caller RBAC role
  const allowedMcpServers = resolveRunMcpScope(
    capabilities.effectiveRole,
    capabilities.allowedMcpServers,
  );

  const userMessage = await addThreadMessage({
    threadId,
    sender: "user",
    content: parsed.data.content,
  });

  // Clean query without `[Agent:...]` prefix so the planner never mistakes
  // agent metadata for the research topic.
  const composedQuery = buildCleanResearchQuery({
    content: parsed.data.content,
    priorHistory: historyBlock,
    skillPromptBlock: skillMatch.promptBlock,
    researchBrief: decision.researchBrief,
  });

  const mode = "live" as const;
  let assistantMessage: Awaited<ReturnType<typeof addThreadMessage>> | undefined;
  const { runId } = await submitResearchRun({
    // The run keeps what the user typed; the job gets the composed context.
    runQuery: parsed.data.content,
    ownerUserId: existing.thread.ownerUserId ?? actor.userId,
    visibility: existing.thread.visibility,
    capabilities,
    job: {
      query: composedQuery,
      maxSubAgents: Math.min(parsed.data.maxSubAgents, capabilities.maxSubAgents),
      mode,
      role: capabilities.effectiveRole,
      agentId: agentProfile.id,
      platform: "web",
      allowedMcpServers,
      allowedTools: capabilities.allowedTools,
      allowedSkills: capabilities.allowedSkills,
      allowDynamicSubAgents: capabilities.allowDynamicSubAgents,
      rolePrompt: agentProfile.rolePrompt,
      modelRole: agentProfile.modelRole,
      tokenBudget: agentProfile.tokenBudget,
    },
    onRunCreated: async (id) => {
      assistantMessage = await addThreadMessage({
        threadId,
        sender: "assistant",
        content: "",
        runId: id,
        meta: {
          intent: "deep_research",
          agentId: agentProfile.id,
          agentName: agentProfile.name,
          promptVersion: agentProfile.promptVersion,
          skillsLoaded: skillMatch.loaded.map((s) => s.id),
          role,
        },
      });
    },
    audit: (id) =>
      appendAuditLog({
        actorRole: role,
        action: "thread.message_created",
        targetType: "thread",
        targetId: threadId,
        detail: {
          runId: id,
          intent: "deep_research",
          agentId: agentProfile.id,
          allowedServerCount: allowedMcpServers ? allowedMcpServers.length : "all",
        },
      }),
  });

  return NextResponse.json(
    {
      threadId,
      intent: "deep_research",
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
