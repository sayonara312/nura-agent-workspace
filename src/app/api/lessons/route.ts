import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import {
  createAgentLesson,
  listAgentLessons,
  type LessonStatus,
} from "@/db/repository";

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

  const lessons = await listAgentLessons(statusFilter, 50);
  return NextResponse.json({ lessons });
}

export async function POST(request: NextRequest) {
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
  const lesson = await createAgentLesson({
    ...parsed.data,
    status: "draft",
  });

  return NextResponse.json({ lesson }, { status: 201 });
}
