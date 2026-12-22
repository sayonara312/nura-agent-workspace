import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { createThread, listThreads } from "@/db/platform-repository";
import { resolveRoleFromHeaders } from "@/mastra/auth/scopes";

const createSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  agentProfileId: z.string().min(1).max(60).optional(),
});

export async function GET() {
  await connection();
  const threadList = await listThreads(40);
  return NextResponse.json({ threads: threadList });
}

export async function POST(request: NextRequest) {
  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid thread payload" }, { status: 400 });
  }

  const role = resolveRoleFromHeaders(request.headers);
  const thread = await createThread({
    title: parsed.data.title ?? "New thread",
    agentProfileId: parsed.data.agentProfileId ?? "deep-researcher",
    role,
  });
  await appendAuditLog({
    actorRole: role,
    action: "thread.created",
    targetType: "thread",
    targetId: thread.id,
    detail: { agentProfileId: thread.agentProfileId },
  });
  return NextResponse.json({ thread }, { status: 201 });
}
