/**
 * The one way a research run is submitted: create the run record, write what
 * belongs to it, audit, then queue. If anything after the record fails, the run
 * is marked `failed` (never left `queued` with no job) and the error propagates.
 */
import { createResearchRun, updateRunCheckpoint } from "@/db/repository";
import { sanitizeUntrustedContent } from "@/mastra/security/prompt-guard";
import { enqueueResearchJob } from "@/worker/queue";
import type { ResearchJobPayload } from "@/worker/research-worker";

export interface SubmitResearchRunInput {
  job: Omit<ResearchJobPayload, "runId">;
  /** Query kept on the run record when it differs from the queued one. */
  runQuery?: string;
  /** Records linked to the run that must exist before it is queued. */
  onRunCreated?: (runId: string) => Promise<unknown>;
  audit?: (runId: string) => Promise<unknown>;
}

export interface SubmitResearchRunDeps {
  createRun?: (input: {
    query: string;
    mode: "live";
    maxSubAgents: number;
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
  const createRun = deps.createRun ?? createResearchRun;
  const enqueueJob = deps.enqueueJob ?? enqueueResearchJob;
  const markRunFailed = deps.markRunFailed ?? markRunFailedInDb;
  const { job } = input;

  const runId = await createRun({
    query: input.runQuery ?? job.query,
    mode: job.mode,
    maxSubAgents: job.maxSubAgents,
  });

  try {
    await input.onRunCreated?.(runId);
    await input.audit?.(runId);
    const queue = await enqueueJob({ runId, ...job });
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
