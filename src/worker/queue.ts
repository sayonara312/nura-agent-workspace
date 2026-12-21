import {
  executeResearchJob,
  type ResearchJobPayload,
} from "./research-worker";

/**
 * Queue abstraction layer.
 * - Default ("local"): schedules execution asynchronously in the background
 *   using setImmediate() so local development works with zero extra services.
 * - Production ("inngest" | "trigger"): swap this branch to dispatch to a
 *   durable external worker without changing API routes or UI code.
 */
export async function enqueueResearchJob(
  payload: ResearchJobPayload,
): Promise<{ provider: "local"; enqueuedAt: string }> {
  const provider = process.env.QUEUE_PROVIDER ?? "local";

  if (provider !== "local") {
    throw new Error(
      `QUEUE_PROVIDER="${provider}" is not wired yet. Implement dispatch in src/worker/queue.ts (e.g. inngest.send or tasks.trigger).`,
    );
  }

  setImmediate(() => {
    executeResearchJob(payload).catch((err) => {
      console.error("[queue:local] unhandled worker error:", err);
    });
  });

  return {
    provider: "local",
    enqueuedAt: new Date().toISOString(),
  };
}
