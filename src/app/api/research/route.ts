import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { createResearchRun } from "@/db/repository";
import {
  resolveAllowedMcpServers,
  resolveRoleFromHeaders,
} from "@/mastra/auth/scopes";
import { enqueueResearchJob } from "@/worker/queue";

const requestSchema = z.object({
  query: z.string().min(3, "Query must be at least 3 characters").max(1000),
  maxSubAgents: z.number().int().min(1).max(5).default(3),
  serverIds: z.array(z.string()).optional(),
});

function hasLiveKeys(): boolean {
  const hasLlm =
    Boolean(process.env.OPENAI_API_KEY) ||
    Boolean(process.env.ANTHROPIC_API_KEY) ||
    Boolean(process.env.GOOGLE_API_KEY);
  return hasLlm && Boolean(process.env.TAVILY_API_KEY);
}

/**
 * Async submission endpoint:
 * 1. Validates input with Zod.
 * 2. Resolves caller role & intersects requested MCP servers (no escalation).
 * 3. Creates a `queued` run record in the database.
 * 4. Dispatches the job to the background worker queue.
 * 5. Returns 202 Accepted immediately so HTTP requests never time out.
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const role = resolveRoleFromHeaders(request.headers);
  const allowedMcpServers = resolveAllowedMcpServers(role, parsed.data.serverIds);

  const mode = hasLiveKeys() ? "live" : "demo";
  const runId = await createResearchRun({
    query: parsed.data.query,
    mode,
    maxSubAgents: parsed.data.maxSubAgents,
  });

  await appendAuditLog({
    actorRole: role,
    action: "run.created",
    targetType: "research_run",
    targetId: runId,
    detail: {
      mode,
      maxSubAgents: parsed.data.maxSubAgents,
      allowedServerCount: allowedMcpServers ? allowedMcpServers.length : "all",
    },
  });

  const enqueueInfo = await enqueueResearchJob({
    runId,
    query: parsed.data.query,
    maxSubAgents: parsed.data.maxSubAgents,
    mode,
    role,
    allowedMcpServers,
  });

  return NextResponse.json(
    {
      runId,
      mode,
      role,
      allowedMcpServers: allowedMcpServers ?? ["*"],
      status: "queued",
      queue: enqueueInfo.provider,
    },
    { status: 202 },
  );
}
