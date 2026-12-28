import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { resolveActorFromHeaders } from "@/mastra/auth/actor";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import {
  AutopilotError,
  approveAction,
  captureText,
  dropItem,
  decidePlan,
  backUpNow,
  forgetMemory,
  forgetPhrase,
  loadSnapshot,
  rejectAction,
  scheduleItem,
  setAutonomy,
  setItemDone,
  undoAction,
} from "@/mastra/autopilot/service";
import { ResearchRefusedError, startAutopilotResearch } from "@/mastra/autopilot/start-research";
import { ACTION_KINDS } from "@/mastra/autopilot/types";

const id = z.string().min(1).max(120);
const commandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("capture"), text: z.string().min(1).max(4000) }),
  z.object({ action: z.literal("approve"), id }),
  z.object({ action: z.literal("reject"), id }),
  z.object({ action: z.literal("undo"), id }),
  z.object({ action: z.literal("schedule"), id }),
  z.object({ action: z.literal("drop"), id }),
  z.object({ action: z.literal("forget_phrase"), id }),
  z.object({ action: z.literal("forget_memory"), id }),
  z.object({ action: z.literal("backup") }),
  z.object({ action: z.literal("approve_plan"), id }),
  z.object({ action: z.literal("reject_plan"), id }),
  z.object({ action: z.literal("set_done"), id, done: z.boolean() }),
  z.object({ action: z.literal("set_autonomy"), kind: z.enum(ACTION_KINDS), auto: z.boolean() }),
]);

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
  const { userId } = resolveActorFromHeaders(request.headers);
  const research = (query: string, tracks?: number) =>
    startAutopilotResearch(query, { role: auth.role, userId, source: "web" }, tracks);
  // The audit trail records what happened, never the user's personal text.
  let detail: Record<string, unknown> = {};
  let answers: string[] = [];
  try {
    switch (command.action) {
      case "capture": {
        const result = await captureText(command.text, research);
        answers = result.answers;
        detail = { executed: result.executed, pending: result.pending, answered: answers.length, ...(result.decided && { decided: result.decided }) };
        break;
      }
      case "approve":
        detail = { kind: await approveAction(command.id, research) };
        break;
      case "reject":
        detail = { kind: await rejectAction(command.id) };
        break;
      case "undo":
        detail = { kind: await undoAction(command.id) };
        break;
      case "schedule":
        detail = { at: await scheduleItem(command.id) };
        break;
      case "drop":
        await dropItem(command.id);
        break;
      case "approve_plan":
      case "reject_plan":
        detail = { steps: await decidePlan(command.id, command.action === "approve_plan", research) };
        break;
      case "forget_phrase":
        await forgetPhrase(command.id);
        break;
      case "forget_memory":
        await forgetMemory(command.id);
        break;
      case "backup":
        detail = { saved: await backUpNow() };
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
  return NextResponse.json({ result: detail, answers, snapshot: await loadSnapshot() });
}
