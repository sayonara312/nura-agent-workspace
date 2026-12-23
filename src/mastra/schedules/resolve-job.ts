import { getAgentProfileById } from "@/db/platform-repository";
import type { ResearchScheduleRow } from "@/db/schema";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import { minAgentRole, resolveAllowedMcpServers } from "@/mastra/auth/scopes";
import type { ResearchJobPayload } from "@/worker/research-worker";

export interface ResolvedScheduleJob {
  job: Omit<ResearchJobPayload, "runId">;
  effectiveRole: ReturnType<typeof minAgentRole>;
  agentId: string | null;
  promptVersion: number | null;
}

/**
 * Resolves a schedule row into a least-privilege ResearchJobPayload.
 * When `schedule.agentId` is bound, loads the active agent profile (whose
 * `rolePrompt` mirrors the latest published/rolled-back immutable version in
 * `prompt_versions`) and intersects its MCP scope with `effectiveRole`.
 * Fails closed if a bound agent has been deleted or disabled.
 */
export async function resolveScheduleJob(
  schedule: ResearchScheduleRow,
): Promise<ResolvedScheduleJob> {
  const effectiveRole = minAgentRole(schedule.role, schedule.createdByRole);
  const boundAgentId = schedule.agentId?.trim() || null;

  if (!boundAgentId) {
    return {
      job: {
        query: `[Schedule:${schedule.name}] ${schedule.query}`,
        maxSubAgents: schedule.maxSubAgents,
        mode: "live",
        role: effectiveRole,
        allowedMcpServers: resolveAllowedMcpServers(effectiveRole),
      },
      effectiveRole,
      agentId: null,
      promptVersion: null,
    };
  }

  const agent = await getAgentProfileById(boundAgentId);
  if (!agent || !agent.enabled) {
    throw new Error(
      `Bound agent "${boundAgentId}" is missing or disabled for schedule "${schedule.name}".`,
    );
  }

  return {
    job: {
      query: `[Schedule:${schedule.name}] ${schedule.query}`,
      maxSubAgents: schedule.maxSubAgents,
      mode: "live",
      role: effectiveRole,
      allowedMcpServers: resolveRunMcpScope(
        effectiveRole,
        agent.allowedMcpServers,
      ),
      rolePrompt: agent.rolePrompt,
      modelRole: agent.modelRole,
      tokenBudget: agent.tokenBudget,
    },
    effectiveRole,
    agentId: agent.id,
    promptVersion: agent.promptVersion,
  };
}
