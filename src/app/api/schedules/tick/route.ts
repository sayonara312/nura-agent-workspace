import { NextRequest, NextResponse } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import { getDueSchedules, markScheduleTriggered } from "@/db/repository";
import {
  requireAuthorization,
  verifyBearerToken,
} from "@/mastra/auth/api-guard";
import { minAgentRole, resolveAllowedMcpServers } from "@/mastra/auth/scopes";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import { redactSecrets } from "@/mastra/models/registry";
import { submitResearchRun } from "@/worker/submit-research-run";

/**
 * Cron tick endpoint (call every minute from Docker crond, Vercel Cron, or Inngest).
 * Protected by `CRON_SECRET` (`Authorization: Bearer <secret>`) when configured,
 * and falls back strictly to `infra`/`admin` RBAC when unset (never fail-open).
 * Advances `nextRunAt` before enqueueing so the same window never double-fires.
 * Each schedule is submitted on its own: a failed one is listed in `failed` and
 * the rest still run (500 only when none could be triggered).
 */
export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim() ?? "";
  let actorRole = "cron";

  if (cronSecret) {
    const authHeader = request.headers.get("authorization") ?? "";
    if (!verifyBearerToken(authHeader, cronSecret)) {
      await appendAuditLog({
        actorRole: "anonymous",
        action: "schedule.tick_denied",
        targetType: "schedule_tick",
        targetId: "global",
        detail: { reason: "invalid_cron_secret" },
      });
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  } else {
    const auth = await requireAuthorization(request, {
      permission: "canManageMcp",
      deniedAction: "schedule.tick_denied",
      targetType: "schedule_tick",
      targetId: "global",
      message: "Forbidden: configure CRON_SECRET or call as infra/admin.",
      detail: { cronSecretConfigured: false },
    });
    if (!auth.ok) return auth.response;
    actorRole = auth.role;
  }

  const now = new Date();
  const due = await getDueSchedules(now.toISOString());
  if (due.length > 0) {
    const readiness = checkLiveResearchReadiness();
    if (!readiness.ready) {
      return NextResponse.json(
        {
          error: readiness.message,
          code: "LIVE_KEYS_MISSING",
          missing: readiness.missing,
          dueCount: due.length,
        },
        { status: 503 },
      );
    }
  }
  const mode = "live" as const;
  const triggered: Array<{ scheduleId: string; name: string; runId: string }> = [];

  const failed: Array<{ scheduleId: string; name: string }> = [];

  for (const schedule of due) {
    try {
      const effectiveRole = minAgentRole(schedule.role, schedule.createdByRole);
      const { runId } = await submitResearchRun({
        job: {
          query: `[Schedule:${schedule.name}] ${schedule.query}`,
          maxSubAgents: schedule.maxSubAgents,
          mode,
          role: effectiveRole,
          allowedMcpServers: resolveAllowedMcpServers(effectiveRole),
        },
        onRunCreated: (id) => markScheduleTriggered(schedule, id, now),
      });
      triggered.push({ scheduleId: schedule.id, name: schedule.name, runId });
    } catch (err) {
      console.error(
        `[schedule-tick] schedule ${schedule.id} failed:`,
        redactSecrets(err instanceof Error ? err.message : String(err)),
      );
      failed.push({ scheduleId: schedule.id, name: schedule.name });
    }
  }

  await appendAuditLog({
    actorRole,
    action: "schedule.tick_executed",
    targetType: "schedule_tick",
    targetId: "global",
    detail: {
      dueCount: due.length,
      triggeredCount: triggered.length,
      ...(failed.length > 0 ? { failedCount: failed.length } : {}),
    },
  });

  return NextResponse.json(
    {
      checkedAt: now.toISOString(),
      dueCount: due.length,
      triggered,
      ...(failed.length > 0 ? { failed } : {}),
    },
    { status: failed.length > 0 && triggered.length === 0 ? 500 : 200 },
  );
}
