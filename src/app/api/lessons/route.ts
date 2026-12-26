import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import {
  createAgentLessonWithMeta,
  DEFAULT_LESSON_TTL_DAYS,
  getApprovedLessonsForContext,
  listAgentLessons,
  type LessonStatus,
} from "@/db/repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const MAX_ACTIVE_LESSONS = 5;

const createSchema = z.object({
  domain: z.string().min(2).max(60).default("general"),
  kind: z.enum(["lesson", "skill_draft"]).default("lesson"),
  title: z.string().min(3).max(120),
  failurePattern: z.string().min(3).max(400),
  lessonRule: z.string().min(5).max(500),
  sourceRunId: z.string().optional().nullable(),
});

const STATUS_VALUES = new Set<LessonStatus>(["draft", "approved", "rejected"]);

export async function GET(request: Request) {
  await connection();
  const { searchParams } = new URL(request.url);
  const rawStatus = searchParams.get("status") as LessonStatus | null;
  const statusFilter =
    rawStatus && STATUS_VALUES.has(rawStatus) ? rawStatus : undefined;

  const [lessons, activeLessons] = await Promise.all([
    listAgentLessons(statusFilter, 200),
    getApprovedLessonsForContext(MAX_ACTIVE_LESSONS, DEFAULT_LESSON_TTL_DAYS),
  ]);
  return NextResponse.json({
    lessons,
    activeIds: activeLessons.map((l) => l.id),
    ttlDays: DEFAULT_LESSON_TTL_DAYS,
    maxActive: MAX_ACTIVE_LESSONS,
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    allowedRoles: ["product", "infra", "admin"],
    deniedAction: "lesson.create_denied",
    targetType: "agent_lesson",
    targetId: "new",
    message: "Forbidden: viewers cannot create lesson drafts.",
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
      { error: parsed.error.issues[0]?.message ?? "Invalid lesson payload" },
      { status: 400 },
    );
  }

  // Always enters as "draft" so every lesson passes human review before activation
  const { lesson, duplicate } = await createAgentLessonWithMeta({
    ...parsed.data,
    status: "draft",
  });

  await appendAuditLog({
    actorRole: auth.role,
    action: duplicate ? "lesson.duplicate_skipped" : "lesson.created",
    targetType: "agent_lesson",
    targetId: lesson.id,
    detail: { domain: lesson.domain, kind: lesson.kind, status: lesson.status, duplicate },
  });

  return NextResponse.json({ lesson, duplicate }, { status: duplicate ? 200 : 201 });
}
