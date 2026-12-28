import { appendAuditLog } from "@/db/governance-repository";
import { CapabilityDeniedError } from "@/mastra/auth/capabilities";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import type { AgentRole } from "@/mastra/auth/scopes";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import { SAFE_PROMPT_LEAK_FALLBACK, isPromptExtractionAttempt } from "@/mastra/security/prompt-guard";
import { submitResearchRun } from "@/worker/submit-research-run";

export class ResearchRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface AutopilotResearchActor {
  role: AgentRole;
  userId: string;
  source: "web" | "telegram";
}

/** Same gates as POST /api/research: leak guard, live keys, role-scoped MCP servers, channel grants. */
export async function startAutopilotResearch(query: string, actor: AutopilotResearchActor, tracks = 3): Promise<string> {
  const { role, userId, source } = actor;
  if (isPromptExtractionAttempt(query)) {
    throw new ResearchRefusedError("PROMPT_EXTRACTION_BLOCKED", SAFE_PROMPT_LEAK_FALLBACK, 400);
  }
  const readiness = checkLiveResearchReadiness();
  if (!readiness.ready) throw new ResearchRefusedError("LIVE_KEYS_MISSING", readiness.message, 503);
  // submitResearchRun authorizes the actor against agent profile and channel grants.
  const { runId } = await submitResearchRun({
    ownerUserId: userId,
    visibility: source === "web" ? "private" : "channel",
    job: { query, maxSubAgents: tracks, mode: "live", role, platform: source, allowedMcpServers: resolveRunMcpScope(role, undefined) },
    audit: (run) =>
      appendAuditLog({
        actorRole: role,
        action: "run.created",
        targetType: "research_run",
        targetId: run,
        detail: { mode: "live", maxSubAgents: tracks, source: "autopilot" },
      }),
  }).catch((err: unknown) => {
    if (err instanceof CapabilityDeniedError) throw new ResearchRefusedError("CAPABILITY_DENIED", err.message, 403);
    throw err;
  });
  return runId;
}
