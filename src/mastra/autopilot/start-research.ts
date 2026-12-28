import { appendAuditLog } from "@/db/governance-repository";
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

/** Same gates as POST /api/research: leak guard, live keys, role-scoped MCP servers. */
export async function startAutopilotResearch(query: string, role: AgentRole, tracks = 3): Promise<string> {
  if (isPromptExtractionAttempt(query)) {
    throw new ResearchRefusedError("PROMPT_EXTRACTION_BLOCKED", SAFE_PROMPT_LEAK_FALLBACK, 400);
  }
  const readiness = checkLiveResearchReadiness();
  if (!readiness.ready) throw new ResearchRefusedError("LIVE_KEYS_MISSING", readiness.message, 503);
  const { runId } = await submitResearchRun({
    job: { query, maxSubAgents: tracks, mode: "live", role, allowedMcpServers: resolveRunMcpScope(role, undefined) },
    audit: (run) =>
      appendAuditLog({
        actorRole: role,
        action: "run.created",
        targetType: "research_run",
        targetId: run,
        detail: { mode: "live", maxSubAgents: tracks, source: "autopilot" },
      }),
  });
  return runId;
}
