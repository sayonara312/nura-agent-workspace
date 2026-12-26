import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { getAgentProfileById } from "@/db/platform-repository";
import {
  deleteSchedule,
  getScheduleById,
  markScheduleTriggered,
  updateSchedule,
} from "@/db/repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { CapabilityDeniedError } from "@/mastra/auth/capabilities";
import { authorizeAgentExecution } from "@/mastra/auth/choke-point";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import { recordScheduleRunInThread } from "@/mastra/schedules/record-schedule-thread";
import {
  parseScheduleParams,
  resolveScheduleJob,
  validateScheduleTemplate,
} from "@/mastra/schedules/resolve-job";
import { submitResearchRun } from "@/worker/submit-research-run";

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().min(2).max(100).optional(),
  query: z.string().min(3).max(1000).optional(),
  cronExpression: z.string().min(9).max(80).optional(),
  timeZone: z.string().min(2).max(60).optional(),
  role: z.enum(["viewer", "product", "infra", "admin"]).optional(),
  maxSubAgents: z.number().int().min(1).max(5).optional(),
  agentId: z.string().min(1).max(80).nullable().optional(),
  params: z
    .record(z.string().min(1).max(64), z.string().max(500))
    .nullable()
    .optional(),
  triggerNow: z.boolean().optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "schedule.update_denied",
    targetType: "schedule",
    targetId: id,
    message: "Forbidden: only infra or admin can modify schedules.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid patch payload" },
      { status: 400 },
    );
  }

  if (parsed.data.role === "admin" && auth.role !== "admin") {
    await appendAuditLog({
      actorRole: auth.role,
      action: "schedule.update_denied",
      targetType: "schedule",
      targetId: id,
      detail: { reason: "role_escalation", requestedRole: parsed.data.role },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can assign admin role to a schedule." },
      { status: 403 },
    );
  }

  const existing = await getScheduleById(id);
  if (!existing) {
    return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
  }

  if (existing.role === "admin" && auth.role !== "admin") {
    await appendAuditLog({
      actorRole: auth.role,
      action: parsed.data.triggerNow ? "schedule.trigger_denied" : "schedule.update_denied",
      targetType: "schedule",
      targetId: id,
      detail: { reason: "role_escalation", targetRole: existing.role },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can modify or trigger admin-scoped schedules." },
      { status: 403 },
    );
  }

  if (parsed.data.triggerNow) {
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
    const now = new Date();
    let resolved: Awaited<ReturnType<typeof resolveScheduleJob>>;
    try {
      resolved = await resolveScheduleJob(existing, now);
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to resolve bound agent profile.",
        },
        { status: 400 },
      );
    }
    let capabilities;
    try {
      capabilities = await authorizeAgentExecution({
        actor: { role: resolved.effectiveRole, userId: "system:schedule" },
        channel: { platform: "schedule", connectionId: id },
        agentId: resolved.agentId ?? "deep-researcher",
        requestedMcpServers: resolved.job.allowedMcpServers,
        requestedTools: resolved.job.allowedTools,
        requestedSkills: resolved.job.allowedSkills,
        allowDynamicSubAgents: resolved.job.allowDynamicSubAgents,
        maxSubAgents: resolved.job.maxSubAgents,
        deniedAuditAction: "schedule.capability_denied",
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
    const { runId } = await submitResearchRun({
      ownerUserId: "system:schedule",
      visibility: "schedule",
      capabilities,
      job: resolved.job,
      audit: (runId) =>
        appendAuditLog({
          actorRole: auth.role,
          action: "schedule.triggered",
          targetType: "schedule",
          targetId: id,
          detail: {
            runId,
            role: existing.role,
            createdByRole: existing.createdByRole,
            effectiveRole: resolved.effectiveRole,
            agentId: resolved.agentId,
            promptVersion: resolved.promptVersion,
          },
        }),
    });
    // Only after queueing, so a failed trigger leaves the schedule as it was.
    const schedule = await markScheduleTriggered(existing, runId, now);
    const threadId = await recordScheduleRunInThread({
      schedule: existing,
      resolved,
      runId,
      trigger: "manual",
    });
    return NextResponse.json({ schedule, runId, threadId });
  }

  if (parsed.data.agentId !== undefined) {
    const normalizedAgentId = parsed.data.agentId?.trim() || null;
    if (normalizedAgentId) {
      const agent = await getAgentProfileById(normalizedAgentId);
      if (!agent || !agent.enabled) {
        return NextResponse.json(
          { error: `Agent profile "${normalizedAgentId}" not found or disabled.` },
          { status: 400 },
        );
      }
    }
  }

  const nextParams =
    parsed.data.params !== undefined
      ? parsed.data.params && Object.keys(parsed.data.params).length > 0
        ? parsed.data.params
        : null
      : parseScheduleParams(existing.paramsJson);
  const nextQuery = parsed.data.query ?? existing.query;
  const templateCheck = validateScheduleTemplate(nextQuery, nextParams);
  if (!templateCheck.ok) {
    return NextResponse.json(
      {
        error: `Undefined template parameter(s): ${templateCheck.missingKeys
          .map((k) => `{{${k}}}`)
          .join(", ")}`,
      },
      { status: 400 },
    );
  }

  try {
    const { params: rawParams, ...restPatch } = parsed.data;
    const schedule = await updateSchedule(id, {
      ...restPatch,
      ...(rawParams !== undefined
        ? { paramsJson: nextParams ? JSON.stringify(nextParams) : null }
        : {}),
    });
    if (!schedule) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
    }
    await appendAuditLog({
      actorRole: auth.role,
      action: "schedule.updated",
      targetType: "schedule",
      targetId: id,
      detail: {
        fields: Object.keys(parsed.data),
        role: schedule.role,
        agentId: schedule.agentId,
      },
    });
    return NextResponse.json({ schedule });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update schedule" },
      { status: 400 },
    );
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(req, {
    permission: "canManageMcp",
    deniedAction: "schedule.delete_denied",
    targetType: "schedule",
    targetId: id,
    message: "Forbidden: only infra or admin can delete schedules.",
  });
  if (!auth.ok) return auth.response;

  const existing = await getScheduleById(id);
  if (!existing) {
    return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
  }
  if (existing.role === "admin" && auth.role !== "admin") {
    await appendAuditLog({
      actorRole: auth.role,
      action: "schedule.delete_denied",
      targetType: "schedule",
      targetId: id,
      detail: { reason: "role_escalation", targetRole: existing.role },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can delete admin-scoped schedules." },
      { status: 403 },
    );
  }

  const ok = await deleteSchedule(id);
  if (!ok) {
    return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "schedule.deleted",
    targetType: "schedule",
    targetId: id,
  });
  return NextResponse.json({ deleted: true });
}
