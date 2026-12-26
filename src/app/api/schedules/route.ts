import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { getAgentProfileById } from "@/db/platform-repository";
import { createSchedule, listSchedules } from "@/db/repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { validateScheduleTemplate } from "@/mastra/schedules/resolve-job";

const scheduleParamsSchema = z
  .record(z.string().min(1).max(64), z.string().max(500))
  .nullable()
  .optional();

const createSchema = z.object({
  name: z.string().min(2).max(100),
  query: z.string().min(3).max(1000),
  cronExpression: z.string().min(9).max(80),
  timeZone: z.string().min(2).max(60).default("Asia/Ho_Chi_Minh"),
  role: z.enum(["viewer", "product", "infra", "admin"]).default("viewer"),
  maxSubAgents: z.number().int().min(1).max(5).default(3),
  agentId: z.string().min(1).max(80).nullable().optional(),
  params: scheduleParamsSchema,
  enabled: z.boolean().default(true),
});

export async function GET(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "schedule.list_denied",
    targetType: "schedule",
    targetId: "all",
    message: "Forbidden: only infra or admin can list schedules.",
  });
  if (!auth.ok) return auth.response;
  const schedules = await listSchedules();
  return NextResponse.json({ schedules });
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "schedule.create_denied",
    targetType: "schedule",
    targetId: "new",
    message: "Forbidden: only infra or admin can create schedules.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid schedule input" },
      { status: 400 },
    );
  }

  if (parsed.data.role === "admin" && auth.role !== "admin") {
    await appendAuditLog({
      actorRole: auth.role,
      action: "schedule.create_denied",
      targetType: "schedule",
      targetId: "new",
      detail: { reason: "role_escalation", requestedRole: parsed.data.role },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can create admin-scoped schedules." },
      { status: 403 },
    );
  }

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

  const normalizedParams =
    parsed.data.params && Object.keys(parsed.data.params).length > 0
      ? parsed.data.params
      : null;
  const templateCheck = validateScheduleTemplate(
    parsed.data.query,
    normalizedParams,
  );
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
    const schedule = await createSchedule({
      ...parsed.data,
      agentId: normalizedAgentId,
      paramsJson: normalizedParams ? JSON.stringify(normalizedParams) : null,
      createdByRole: auth.role,
    });
    await appendAuditLog({
      actorRole: auth.role,
      action: "schedule.created",
      targetType: "schedule",
      targetId: schedule.id,
      detail: {
        role: schedule.role,
        createdByRole: schedule.createdByRole,
        agentId: schedule.agentId,
        enabled: schedule.enabled,
      },
    });
    return NextResponse.json({ schedule }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid cron expression" },
      { status: 400 },
    );
  }
}
