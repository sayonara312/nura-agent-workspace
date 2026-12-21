import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { createSkill, listSkills } from "@/db/platform-repository";

const createSchema = z.object({
  id: z.string().min(2).max(48).optional(),
  name: z.string().min(2).max(80),
  description: z.string().min(2).max(240),
  instructions: z.string().min(5).max(5000),
  tags: z.array(z.string()).default([]),
});

export async function GET() {
  await connection();
  const skills = await listSkills();
  return NextResponse.json({ skills });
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
      { error: parsed.error.issues[0]?.message ?? "Invalid skill payload" },
      { status: 400 },
    );
  }

  try {
    const skill = await createSkill(parsed.data);
    return NextResponse.json({ skill }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create skill" },
      { status: 400 },
    );
  }
}
