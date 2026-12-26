import {
  addThreadMessage,
  findOrCreateExternalThread,
} from "@/db/platform-repository";
import type { ResearchScheduleRow } from "@/db/schema";
import { redactSecrets } from "@/mastra/models/registry";
import type { ResolvedScheduleJob } from "./resolve-job";

/**
 * Ensures every scheduled run (cron or manual trigger) appears in Trò chuyện (`/`)
 * under one persistent thread per schedule (`platform: "schedule"`).
 * Best-effort: logs redacted errors without aborting an already-queued run.
 */
export async function recordScheduleRunInThread(input: {
  schedule: ResearchScheduleRow;
  resolved: ResolvedScheduleJob;
  runId: string;
  trigger: "cron" | "manual";
}): Promise<string | null> {
  const { schedule, resolved, runId, trigger } = input;
  try {
    const thread = await findOrCreateExternalThread({
      platform: "schedule",
      connectionId: "schedule",
      externalChannelId: "schedules",
      externalThreadId: schedule.id,
      externalUserId: trigger === "cron" ? "cron" : "operator",
      ownerUserId: trigger === "cron" ? "system:schedule" : "system:operator",
      visibility: "schedule",
      title: schedule.name.trim().slice(0, 120) || "Lịch chạy",
      agentProfileId: resolved.agentId,
      role: resolved.effectiveRole,
    });

    await addThreadMessage({
      threadId: thread.id,
      sender: "user",
      content: `[${trigger === "cron" ? "Lịch chạy tự động" : "Chạy thủ công"}] ${resolved.resolvedQuery}`,
      meta: {
        platform: "schedule",
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        trigger,
      },
    });

    await addThreadMessage({
      threadId: thread.id,
      sender: "assistant",
      content: "",
      runId,
      meta: {
        platform: "schedule",
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        trigger,
        agentId: resolved.agentId,
        agentName: resolved.agentId ?? "Nura Scheduler",
        promptVersion: resolved.promptVersion,
      },
    });

    return thread.id;
  } catch (err) {
    console.error(
      `[schedule-thread] failed to persist run ${runId} for schedule ${schedule.id}:`,
      redactSecrets(err instanceof Error ? err.message : String(err)),
    );
    return null;
  }
}
