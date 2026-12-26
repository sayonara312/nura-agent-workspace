import { NextRequest, NextResponse } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import { getResearchRunById } from "@/db/repository";
import { resolveActorFromHeaders } from "@/mastra/auth/actor";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { CapabilityDeniedError } from "@/mastra/auth/capabilities";
import { authorizeAgentExecution } from "@/mastra/auth/choke-point";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import {
  SAFE_PROMPT_LEAK_FALLBACK,
  isPromptExtractionAttempt,
} from "@/mastra/security/prompt-guard";
import { submitResearchRun } from "@/worker/submit-research-run";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "run.replay_denied",
    targetType: "research_run",
    targetId: id,
    message: "Forbidden: only infra or admin can replay research runs.",
  });
  if (!auth.ok) return auth.response;

  const existing = await getResearchRunById(id);
  if (!existing) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }

  if (isPromptExtractionAttempt(existing.query)) {
    await appendAuditLog({
      actorRole: auth.role,
      action: "run.blocked_prompt_extraction",
      targetType: "research_run",
      targetId: id,
      detail: { reason: "prompt_extraction_attempt", replay: true },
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

  const actor = resolveActorFromHeaders(request.headers);
  const allowedMcpServers = resolveRunMcpScope(auth.role, undefined);
  let capabilities;
  try {
    capabilities = await authorizeAgentExecution({
      actor: { role: auth.role, userId: actor.userId },
      channel: { platform: "web", connectionId: "api_research" },
      agentId: "deep-researcher",
      requestedMcpServers: allowedMcpServers,
      maxSubAgents: existing.maxSubAgents,
      deniedAuditAction: "run.replay_capability_denied",
    });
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
    throw err;
  }
  const { runId, queue } = await submitResearchRun({
    ownerUserId: actor.userId,
    visibility: "private",
    capabilities,
    job: {
      query: existing.query,
      maxSubAgents: Math.min(existing.maxSubAgents, capabilities.maxSubAgents),
      mode: "live",
      role: capabilities.effectiveRole,
      agentId: capabilities.agentId,
      platform: "web",
      connectionId: "api_research",
      allowedMcpServers,
      allowedTools: capabilities.allowedTools,
      allowedSkills: capabilities.allowedSkills,
      allowDynamicSubAgents: capabilities.allowDynamicSubAgents,
    },
    audit: (newRunId) =>
      appendAuditLog({
        actorRole: auth.role,
        action: "run.replayed",
        targetType: "research_run",
        targetId: newRunId,
        detail: {
          sourceRunId: id,
          maxSubAgents: existing.maxSubAgents,
        },
      }),
  });

  return NextResponse.json(
    {
      runId,
      sourceRunId: id,
      status: "queued",
      queue: queue.provider,
    },
    { status: 202 },
  );
}
