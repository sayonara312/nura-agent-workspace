/**
 * The one way a research run is submitted: create the run record, write what
 * belongs to it, audit, then queue. If anything after the record fails, the run
 * is marked `failed` (never left `queued` with no job) and the error propagates.
 */
import { appendAuditLog } from "@/db/governance-repository";
import { createResearchRun, updateRunCheckpoint } from "@/db/repository";
import type { ThreadVisibility } from "@/mastra/auth/actor";
import {
  CapabilityDeniedError,
  buildCapabilityAuditDetail,
  type EffectiveCapabilities,
} from "@/mastra/auth/capabilities";
import { authorizeAgentExecution } from "@/mastra/auth/choke-point";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import type { AgentRole } from "@/mastra/auth/scopes";
import { sanitizeUntrustedContent } from "@/mastra/security/prompt-guard";
import { enqueueResearchJob } from "@/worker/queue";
import type { ResearchJobPayload } from "@/worker/research-worker";

export interface SubmitResearchRunInput {
  job: Omit<ResearchJobPayload, "runId">;
  /** Query kept on the run record when it differs from the queued one. */
  runQuery?: string;
  ownerUserId?: string | null;
  visibility?: ThreadVisibility;
  /** Pre-authorized decision from the single choke-point (optional). */
  capabilities?: EffectiveCapabilities;
  /** Records linked to the run that must exist before it is queued. */
  onRunCreated?: (runId: string) => Promise<unknown>;
  audit?: (runId: string) => Promise<unknown>;
}

export interface SubmitResearchRunDeps {
  authorizeExecution?: typeof authorizeAgentExecution;
  auditLog?: (entry: {
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    detail?: Record<string, unknown>;
  }) => Promise<unknown>;
  createRun?: (input: {
    query: string;
    mode: "live";
    maxSubAgents: number;
    ownerUserId?: string | null;
    role?: AgentRole;
    visibility?: ThreadVisibility;
  }) => Promise<string>;
  enqueueJob?: (payload: ResearchJobPayload) => Promise<{
    provider: string;
    enqueuedAt: string;
    externalJobId?: string;
  }>;
  markRunFailed?: (runId: string, errorMessage: string) => Promise<unknown>;
}

const markRunFailedInDb = (runId: string, errorMessage: string) =>
  updateRunCheckpoint(runId, { status: "failed", errorMessage });

export async function submitResearchRun(
  input: SubmitResearchRunInput,
  deps: SubmitResearchRunDeps = {},
): Promise<{ runId: string; queue: { provider: string; enqueuedAt: string } }> {
  const authorize = deps.authorizeExecution ?? authorizeAgentExecution;
  const auditLog = deps.auditLog ?? appendAuditLog;
  const createRun = deps.createRun ?? createResearchRun;
  const enqueueJob = deps.enqueueJob ?? enqueueResearchJob;
  const markRunFailed = deps.markRunFailed ?? markRunFailedInDb;
  const { job } = input;

  // Hard single choke-point BEFORE creating any DB record or queueing a job.
  let decision: EffectiveCapabilities;
  if (input.capabilities) {
    decision = input.capabilities;
    if (!decision.allowed) {
      await auditLog({
        actorRole: decision.effectiveRole,
        action: "run.capability_denied",
        targetType: "agent",
        targetId: decision.agentId || "unknown",
        detail: buildCapabilityAuditDetail(decision),
      });
      throw new CapabilityDeniedError(decision);
    }
  } else {
    decision = await authorize({
      actor: {
        role: (job.role as AgentRole | undefined) ?? "viewer",
        userId: input.ownerUserId ?? undefined,
      },
      channel: {
        platform: job.platform ?? "web",
        connectionId: job.connectionId,
      },
      agentId: job.agentId ?? "deep-researcher",
      requestedMcpServers: job.allowedMcpServers,
      requestedTools: job.allowedTools,
      requestedSkills: job.allowedSkills,
      allowDynamicSubAgents: job.allowDynamicSubAgents,
      maxSubAgents: job.maxSubAgents,
      deniedAuditAction: "run.capability_denied",
    });
  }

  const effectiveMcpServers =
    job.allowedMcpServers !== undefined && job.allowedMcpServers.length === 0
      ? []
      : resolveRunMcpScope(decision.effectiveRole, decision.allowedMcpServers);

  const boundedMaxSubAgents = decision.allowDynamicSubAgents
    ? Math.max(1, Math.min(job.maxSubAgents, decision.maxSubAgents))
    : 1;

  const governedJob: Omit<ResearchJobPayload, "runId"> = {
    ...job,
    role: decision.effectiveRole,
    agentId: decision.agentId,
    platform: decision.channel.platform,
    ...(decision.channel.connectionId
      ? { connectionId: decision.channel.connectionId }
      : {}),
    allowedMcpServers: effectiveMcpServers,
    allowedTools: decision.allowedTools,
    allowedSkills: decision.allowedSkills,
    allowDynamicSubAgents: decision.allowDynamicSubAgents,
    maxSubAgents: boundedMaxSubAgents,
    ...(decision.grantId ? { capabilityGrantId: decision.grantId } : {}),
  };

  const runId = await createRun({
    query: input.runQuery ?? governedJob.query,
    mode: governedJob.mode,
    maxSubAgents: governedJob.maxSubAgents,
    ownerUserId: input.ownerUserId ?? null,
    role: decision.effectiveRole,
    visibility: input.visibility ?? "private",
  });

  try {
    await input.onRunCreated?.(runId);
    await input.audit?.(runId);
    const queue = await enqueueJob({ runId, ...governedJob });
    return { runId, queue };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      await markRunFailed(
        runId,
        sanitizeUntrustedContent(message).sanitized.slice(0, 300),
      );
    } catch (markErr) {
      console.error("[submit-research-run] could not mark run failed:", markErr);
    }
    throw err;
  }
}
