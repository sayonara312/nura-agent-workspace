import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import type { AgentRole } from "@/mastra/auth/scopes";
import {
  AutopilotError,
  approveAction,
  captureText,
  loadSnapshot,
  rejectAction,
  setAutonomy,
  setItemDone,
  undoAction,
} from "@/mastra/autopilot/service";
import { ACTION_KINDS } from "@/mastra/autopilot/types";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import { SAFE_PROMPT_LEAK_FALLBACK, isPromptExtractionAttempt } from "@/mastra/security/prompt-guard";
import { submitResearchRun } from "@/worker/submit-research-run";

const id = z.string().min(1).max(120);
const commandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("capture"), text: z.string().min(1).max(4000) }),
  z.object({ action: z.literal("approve"), id }),
  z.object({ action: z.literal("reject"), id }),
  z.object({ action: z.literal("undo"), id }),
  z.object({ action: z.literal("set_done"), id, done: z.boolean() }),
  z.object({ action: z.literal("set_autonomy"), kind: z.enum(ACTION_KINDS), auto: z.boolean() }),
]);

class ResearchRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Same gates as POST /api/research: leak guard, live keys, role-scoped MCP servers. */
async function startResearch(query: string, role: AgentRole): Promise<string> {
  if (isPromptExtractionAttempt(query)) {
    throw new ResearchRefusedError("PROMPT_EXTRACTION_BLOCKED", SAFE_PROMPT_LEAK_FALLBACK, 400);
  }
  const readiness = checkLiveResearchReadiness();
  if (!readiness.ready) throw new ResearchRefusedError("LIVE_KEYS_MISSING", readiness.message, 503);
  const { runId } = await submitResearchRun({
    job: { query, maxSubAgents: 3, mode: "live", role, allowedMcpServers: resolveRunMcpScope(role, undefined) },
    audit: (run) =>
      appendAuditLog({
        actorRole: role,
        action: "run.created",
        targetType: "research_run",
        targetId: run,
        detail: { mode: "live", maxSubAgents: 3, source: "autopilot" },
      }),
  });
  return runId;
}

/** Personal data (agenda, spending), so reading needs the same permission as deciding. */
export async function GET(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canDecideApprovals",
    deniedAction: "autopilot.read_denied",
    targetType: "autopilot",
    targetId: "all",
    message: "Forbidden: only infra or admin can use Autopilot.",
  });
  if (!auth.ok) return auth.response;
  return NextResponse.json(await loadSnapshot());
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canDecideApprovals",
    deniedAction: "autopilot.command_denied",
    targetType: "autopilot",
    targetId: "all",
    message: "Forbidden: only infra or admin can use Autopilot.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }
  const parsed = commandSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid command" }, { status: 400 });
  }

  const command = parsed.data;
  const research = (query: string) => startResearch(query, auth.role);
  // The audit trail records what happened, never the user's personal text.
  let detail: Record<string, unknown> = {};
  try {
    switch (command.action) {
      case "capture":
        detail = await captureText(command.text, research);
        break;
      case "approve":
        detail = { kind: await approveAction(command.id, research) };
        break;
      case "reject":
        detail = { kind: await rejectAction(command.id) };
        break;
      case "undo":
        detail = { kind: await undoAction(command.id) };
        break;
      case "set_done":
        await setItemDone(command.id, command.done);
        detail = { done: command.done };
        break;
      case "set_autonomy":
        await setAutonomy(command.kind, command.auto);
        detail = { auto: command.auto };
        break;
    }
  } catch (err) {
    if (err instanceof AutopilotError || err instanceof ResearchRefusedError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    throw err;
  }

  await appendAuditLog({
    actorRole: auth.role,
    action: `autopilot.${command.action}`,
    targetType: "autopilot",
    targetId: "id" in command ? command.id : "kind" in command ? command.kind : "inbox",
    detail,
  });
  return NextResponse.json({ result: detail, snapshot: await loadSnapshot() });
}
