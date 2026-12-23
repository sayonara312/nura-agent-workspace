import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import { resolveRoleFromHeaders } from "@/mastra/auth/scopes";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import {
  SAFE_PROMPT_LEAK_FALLBACK,
  isPromptExtractionAttempt,
} from "@/mastra/security/prompt-guard";
import { submitResearchRun } from "@/worker/submit-research-run";

const requestSchema = z.object({
  query: z.string().min(3, "Query must be at least 3 characters").max(1000),
  maxSubAgents: z.number().int().min(1).max(5).default(3),
  serverIds: z.array(z.string()).optional(),
});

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
  if (isPromptExtractionAttempt(parsed.data.query)) {
    await appendAuditLog({
      actorRole: role,
      action: "run.blocked_prompt_extraction",
      targetType: "research_run",
      targetId: "blocked",
      detail: { reason: "prompt_extraction_attempt" },
    });
    return NextResponse.json(
      {
        error: SAFE_PROMPT_LEAK_FALLBACK,
        code: "PROMPT_EXTRACTION_BLOCKED",
      },
      { status: 400 },
    );
  }
  const allowedMcpServers = resolveRunMcpScope(role, parsed.data.serverIds);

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

  const mode = "live" as const;
  const { runId, queue: enqueueInfo } = await submitResearchRun({
    job: {
      query: parsed.data.query,
      maxSubAgents: parsed.data.maxSubAgents,
      mode,
      role,
      allowedMcpServers,
    },
    audit: (id) =>
      appendAuditLog({
        actorRole: role,
        action: "run.created",
        targetType: "research_run",
        targetId: id,
        detail: {
          mode,
          maxSubAgents: parsed.data.maxSubAgents,
          allowedServerCount: allowedMcpServers ? allowedMcpServers.length : "all",
        },
      }),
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
