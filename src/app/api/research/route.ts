import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { resolveActorFromHeaders } from "@/mastra/auth/actor";
import { CapabilityDeniedError } from "@/mastra/auth/capabilities";
import { authorizeAgentExecution } from "@/mastra/auth/choke-point";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import {
  SAFE_PROMPT_LEAK_FALLBACK,
  isPromptExtractionAttempt,
} from "@/mastra/security/prompt-guard";
import { submitResearchRun } from "@/worker/submit-research-run";

const requestSchema = z.object({
  query: z.string().min(3, "Query must be at least 3 characters").max(1000),
  maxSubAgents: z.number().int().min(1).max(5).default(3),
  serverIds: z.array(z.string()).optional(),
});

/**
 * Async submission endpoint:
 * 1. Validates input with Zod.
 * 2. Resolves caller role & intersects requested MCP servers (no escalation).
 * 3. Creates a `queued` run record in the database.
 * 4. Dispatches the job to the background worker queue.
 * 5. Returns 202 Accepted immediately so HTTP requests never time out.
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const actor = resolveActorFromHeaders(request.headers);
  const role = actor.role;
  if (isPromptExtractionAttempt(parsed.data.query)) {
    await appendAuditLog({
      actorRole: role,
      action: "run.blocked_prompt_extraction",
      targetType: "research_run",
      targetId: "blocked",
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
  const allowedMcpServers = resolveRunMcpScope(role, parsed.data.serverIds);

  let capabilities;
  try {
    capabilities = await authorizeAgentExecution({
      actor: { role, userId: actor.userId, teamId: actor.teamIds[0] },
      channel: { platform: "web", connectionId: "api_research" },
      agentId: "deep-researcher",
      requestedMcpServers: allowedMcpServers,
      maxSubAgents: parsed.data.maxSubAgents,
      deniedAuditAction: "run.capability_denied",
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

  const mode = "live" as const;
  const effectiveMcp = resolveRunMcpScope(
    capabilities.effectiveRole,
    capabilities.allowedMcpServers,
  );
  const { runId, queue: enqueueInfo } = await submitResearchRun({
    ownerUserId: actor.userId,
    visibility: "private",
    capabilities,
    job: {
      query: parsed.data.query,
      maxSubAgents: Math.min(parsed.data.maxSubAgents, capabilities.maxSubAgents),
      mode,
      role: capabilities.effectiveRole,
      agentId: capabilities.agentId,
      platform: "web",
      connectionId: "api_research",
      allowedMcpServers: effectiveMcp,
      allowedTools: capabilities.allowedTools,
      allowedSkills: capabilities.allowedSkills,
      allowDynamicSubAgents: capabilities.allowDynamicSubAgents,
    },
    audit: (id) =>
      appendAuditLog({
        actorRole: capabilities.effectiveRole,
        action: "run.created",
        targetType: "research_run",
        targetId: id,
        detail: {
          mode,
          maxSubAgents: Math.min(parsed.data.maxSubAgents, capabilities.maxSubAgents),
          allowedServerCount: effectiveMcp ? effectiveMcp.length : "all",
          ...(capabilities.grantId ? { grantId: capabilities.grantId } : {}),
        },
      }),
  });

  return NextResponse.json(
    {
      runId,
      mode,
      role: capabilities.effectiveRole,
      allowedMcpServers: effectiveMcp ?? ["*"],
      status: "queued",
      queue: enqueueInfo.provider,
    },
    { status: 202 },
  );
}
