import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { createSchedule, listSchedules } from "@/db/repository";

const createSchema = z.object({
  name: z.string().min(2).max(100),
  query: z.string().min(3).max(1000),
  cronExpression: z.string().min(9).max(80),
  timeZone: z.string().min(2).max(60).default("Asia/Ho_Chi_Minh"),
  role: z.enum(["viewer", "product", "infra", "admin"]).default("viewer"),
  maxSubAgents: z.number().int().min(1).max(5).default(3),
  enabled: z.boolean().default(true),
});

export async function GET() {
  await connection();
  const schedules = await listSchedules();
  return NextResponse.json({ schedules });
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
      { error: parsed.error.issues[0]?.message ?? "Invalid schedule input" },
      { status: 400 },
    );
  }

  try {
    const schedule = await createSchedule(parsed.data);
    return NextResponse.json({ schedule }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid cron expression" },
      { status: 400 },
    );
  }
}
