import crypto from "node:crypto";
import { Cron } from "croner";
import { and, desc, eq, gt, gte, inArray, isNull, ne, or } from "drizzle-orm";
import { db, ensureDbInitialized } from "@/db";
import {
  autopilotActions,
  autopilotGrants,
  autopilotRoutines,
  lifeItems,
  type AutopilotActionRow,
  type AutopilotRoutineRow,
  type LifeItemRow,
} from "@/db/schema";
import { redactSecrets } from "@/mastra/models/registry";
import { buildBriefing, detectHabits, lastMonthStart, type Briefing } from "./insights";
import { MAX_CAPTURE_SEGMENTS, normalizeTitle, parseCapture, splitCapture } from "./parser";
import { AUTOPILOT_TIME_ZONE, DAY_MS, fromLocal, localDay, localParts } from "./time";
import { ALWAYS_ASK, REQUIRED_STREAK, approvalStreak, canGrant, runsWithoutAsking } from "./trust";
import { ACTION_KINDS, actionPayloadSchema, type ActionKind, type ActionPayload } from "./types";

export class AutopilotError extends Error {
  constructor(
    readonly code: "TOO_MANY_ITEMS" | "NOTHING_TO_CAPTURE" | "NOT_ACTIONABLE" | "NOT_EARNED",
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type StartResearch = (query: string) => Promise<string>;

export interface ActionView extends Omit<AutopilotActionRow, "payloadJson" | "dedupeKey"> {
  payload: ActionPayload;
}

export interface TrustView {
  kind: ActionKind;
  level: "ask" | "auto" | "always_ask";
  streak: number;
  required: number;
  canGrant: boolean;
}

export interface AutopilotSnapshot {
  now: string;
  briefing: Briefing;
  pending: ActionView[];
  activity: ActionView[];
  agenda: LifeItemRow[];
  notes: LifeItemRow[];
  routines: Array<AutopilotRoutineRow & { nextAt: string | null }>;
  trust: TrustView[];
}

function toView(row: AutopilotActionRow): ActionView {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    decidedBy: row.decidedBy,
    source: row.source,
    runId: row.runId,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    payload: actionPayloadSchema.parse(JSON.parse(row.payloadJson)),
  };
}

/** Creates the effect of an action. Rows reuse the action id, so undo needs no lookup. */
async function applyEffect(id: string, payload: ActionPayload, at: string, startResearch: StartResearch) {
  if (payload.kind === "research") return startResearch(payload.title);
  if (payload.kind === "routine") {
    await db
      .insert(autopilotRoutines)
      .values({ id, title: payload.title, cronExpression: payload.cron!, createdAt: at });
    return null;
  }
  await db.insert(lifeItems).values({
    id,
    kind: payload.kind,
    title: payload.title,
    dueAt: payload.dueAt,
    allDay: payload.allDay,
    amountVnd: payload.amountVnd,
    status: "open",
    routineId: null,
    createdAt: at,
  });
  return null;
}

export async function captureText(
  text: string,
  startResearch: StartResearch,
  now = new Date(),
): Promise<{ executed: number; pending: number; actions: ActionView[] }> {
  const count = splitCapture(text).length;
  if (count === 0) throw new AutopilotError("NOTHING_TO_CAPTURE", "Nothing to capture.", 400);
  if (count > MAX_CAPTURE_SEGMENTS) {
    throw new AutopilotError("TOO_MANY_ITEMS", `At most ${MAX_CAPTURE_SEGMENTS} items at a time.`, 400);
  }
  await ensureDbInitialized();
  const granted = new Set((await db.select().from(autopilotGrants)).map((g) => g.kind));
  // Redact before parsing so a pasted key never reaches the database.
  const payloads = parseCapture(redactSecrets(text), now).map((p) => actionPayloadSchema.parse(p));
  const at = now.toISOString();
  const result = { executed: 0, pending: 0 };
  const ids: string[] = [];

  for (const payload of payloads) {
    const id = crypto.randomUUID();
    ids.push(id);
    await db.insert(autopilotActions).values({
      id,
      kind: payload.kind,
      status: "pending",
      source: "capture",
      payloadJson: JSON.stringify(payload),
      createdAt: at,
    });
    if (runsWithoutAsking(payload.kind, granted.has(payload.kind), payload.reasons)) {
      await executeAction(id, "auto", startResearch, now);
      result.executed += 1;
    } else {
      result.pending += 1;
    }
  }
  const rows = await db.select().from(autopilotActions).where(inArray(autopilotActions.id, ids));
  return { ...result, actions: ids.map((id) => toView(rows.find((row) => row.id === id)!)) };
}

async function executeAction(id: string, by: "human" | "auto", startResearch: StartResearch, now: Date) {
  const at = now.toISOString();
  // Claim first: a double click or a second tab loses here and changes nothing.
  const [claimed] = await db
    .update(autopilotActions)
    .set({ status: "executed", decidedBy: by, resolvedAt: at })
    .where(and(eq(autopilotActions.id, id), eq(autopilotActions.status, "pending")))
    .returning();
  if (!claimed) throw new AutopilotError("NOT_ACTIONABLE", "This proposal is no longer pending.", 409);
  try {
    const runId = await applyEffect(id, toView(claimed).payload, at, startResearch);
    if (runId) await db.update(autopilotActions).set({ runId }).where(eq(autopilotActions.id, id));
  } catch (err) {
    await db
      .update(autopilotActions)
      .set({ status: "pending", decidedBy: null, resolvedAt: null })
      .where(eq(autopilotActions.id, id));
    throw err;
  }
  return claimed.kind;
}

export async function approveAction(id: string, startResearch: StartResearch, now = new Date()) {
  await ensureDbInitialized();
  return executeAction(id, "human", startResearch, now);
}

export async function rejectAction(id: string, now = new Date()): Promise<ActionKind> {
  await ensureDbInitialized();
  const [row] = await db
    .update(autopilotActions)
    .set({ status: "rejected", decidedBy: "human", resolvedAt: now.toISOString() })
    .where(and(eq(autopilotActions.id, id), eq(autopilotActions.status, "pending")))
    .returning();
  if (!row) throw new AutopilotError("NOT_ACTIONABLE", "This proposal is no longer pending.", 409);
  return row.kind;
}

/** Reverses an executed action and takes away the autonomy of its kind. */
export async function undoAction(id: string, now = new Date()): Promise<ActionKind> {
  await ensureDbInitialized();
  const at = now.toISOString();
  const [row] = await db
    .update(autopilotActions)
    .set({ status: "undone", resolvedAt: at })
    .where(
      and(
        eq(autopilotActions.id, id),
        eq(autopilotActions.status, "executed"),
        // A started research run has already spent money; it is cancelled from its own page.
        ne(autopilotActions.kind, "research"),
      ),
    )
    .returning();
  if (!row) throw new AutopilotError("NOT_ACTIONABLE", "This action cannot be undone.", 409);
  await db.batch([
    db.delete(autopilotGrants).where(eq(autopilotGrants.kind, row.kind)),
    db.delete(lifeItems).where(eq(lifeItems.id, id)),
    db.delete(autopilotRoutines).where(eq(autopilotRoutines.id, id)),
    db
      .delete(lifeItems)
      .where(and(eq(lifeItems.routineId, id), eq(lifeItems.status, "open"), gt(lifeItems.dueAt, at))),
  ]);
  return row.kind;
}

export async function setItemDone(id: string, done: boolean): Promise<void> {
  await ensureDbInitialized();
  const rows = await db
    .update(lifeItems)
    .set({ status: done ? "done" : "open" })
    .where(eq(lifeItems.id, id))
    .returning({ id: lifeItems.id });
  if (rows.length === 0) throw new AutopilotError("NOT_ACTIONABLE", "Item not found.", 404);
}

/** Moves an open item to `delayMs` from now and returns its new time. */
export async function snoozeItem(id: string, delayMs: number, now = new Date()): Promise<string> {
  const dueAt = new Date(now.getTime() + delayMs).toISOString();
  const rows = await db
    .update(lifeItems)
    .set({ dueAt, allDay: false })
    .where(and(eq(lifeItems.id, id), eq(lifeItems.status, "open")))
    .returning({ id: lifeItems.id });
  if (rows.length === 0) throw new AutopilotError("NOT_ACTIONABLE", "Item is not open.", 409);
  return dueAt;
}

/**
 * Moves what was left open on local day `day` to the next day, keeping its clock time.
 * Routine items stay: tomorrow already has its own. An old button moves things to today.
 */
export async function postponeOpenItems(day: number, now = new Date()): Promise<number> {
  const target = Math.max(day + 1, localDay(now));
  const open = await db
    .select()
    .from(lifeItems)
    .where(and(eq(lifeItems.status, "open"), inArray(lifeItems.kind, ["event", "task"]), isNull(lifeItems.routineId)));
  const left = open.filter((i) => i.dueAt && i.dueAt <= (i.allDay ? fromLocal(day, 23, 59) : now).toISOString() && localDay(i.dueAt) <= day);
  for (const item of left) {
    const { hour, minute } = localParts(item.dueAt!);
    await db
      .update(lifeItems)
      .set({ dueAt: fromLocal(target, hour, minute).toISOString() })
      .where(and(eq(lifeItems.id, item.id), eq(lifeItems.status, "open")));
  }
  return left.length;
}

async function streakFor(kind: ActionKind): Promise<number> {
  const history = await db
    .select({ status: autopilotActions.status, decidedBy: autopilotActions.decidedBy })
    .from(autopilotActions)
    .where(and(eq(autopilotActions.kind, kind), ne(autopilotActions.status, "pending")))
    .orderBy(desc(autopilotActions.resolvedAt))
    .limit(200);
  return approvalStreak(history);
}

export async function setAutonomy(kind: ActionKind, auto: boolean, now = new Date()): Promise<void> {
  await ensureDbInitialized();
  if (!auto) {
    await db.delete(autopilotGrants).where(eq(autopilotGrants.kind, kind));
    return;
  }
  if (!canGrant(kind, await streakFor(kind))) {
    throw new AutopilotError("NOT_EARNED", "This kind has not earned autonomy.", 409);
  }
  await db.insert(autopilotGrants).values({ kind, grantedAt: now.toISOString() }).onConflictDoNothing();
}

/**
 * Creates routine items for the 24h either side of now. The id is derived from
 * routine + time, so running this again, or twice at once, adds nothing.
 */
async function materializeRoutines(routines: readonly AutopilotRoutineRow[], now: Date) {
  const until = now.getTime() + DAY_MS;
  const rows: LifeItemRow[] = [];
  for (const routine of routines) {
    const from = new Date(Math.max(Date.parse(routine.createdAt), now.getTime() - DAY_MS));
    for (const at of new Cron(routine.cronExpression, { timezone: AUTOPILOT_TIME_ZONE }).nextRuns(3, from)) {
      if (at.getTime() > until) break;
      rows.push({
        id: `${routine.id}:${at.toISOString()}`,
        kind: "event",
        title: routine.title,
        dueAt: at.toISOString(),
        allDay: false,
        amountVnd: null,
        status: "open",
        routineId: routine.id,
        createdAt: now.toISOString(),
      });
    }
  }
  if (rows.length === 0) return;
  // The user may already have entered the same thing by hand for that time.
  const slot = (item: LifeItemRow) => `${item.dueAt} ${normalizeTitle(item.title)}`;
  const existing = await db.select().from(lifeItems).where(inArray(lifeItems.dueAt, rows.map((r) => r.dueAt!)));
  const taken = new Set(existing.map(slot));
  const missing = rows.filter((row) => !taken.has(slot(row)));
  if (missing.length > 0) await db.insert(lifeItems).values(missing).onConflictDoNothing();
}

export async function loadSnapshot(now = new Date()): Promise<AutopilotSnapshot> {
  await ensureDbInitialized();
  const routines = await db.select().from(autopilotRoutines).orderBy(autopilotRoutines.createdAt);
  await materializeRoutines(routines, now);

  const items = await db
    .select()
    .from(lifeItems)
    .where(
      and(
        ne(lifeItems.kind, "note"),
        or(isNull(lifeItems.dueAt), gte(lifeItems.dueAt, lastMonthStart(now).toISOString()), eq(lifeItems.status, "open")),
      ),
    );

  const habits = detectHabits(items, routines.map((r) => r.title));
  if (habits.length > 0) {
    await db
      .insert(autopilotActions)
      .values(
        habits.map((habit) => ({
          id: crypto.randomUUID(),
          kind: "routine" as const,
          status: "pending" as const,
          source: "habit" as const,
          payloadJson: JSON.stringify({
            kind: "routine",
            title: habit.title,
            dueAt: null,
            allDay: false,
            amountVnd: null,
            cron: habit.cron,
            reasons: [],
          } satisfies ActionPayload),
          dedupeKey: `habit:${habit.key}`,
          createdAt: now.toISOString(),
        })),
      )
      .onConflictDoNothing();
  }

  const [pending, activity, notes, grants, streaks] = await Promise.all([
    db.select().from(autopilotActions).where(eq(autopilotActions.status, "pending"))
      .orderBy(desc(autopilotActions.createdAt)).limit(100),
    db.select().from(autopilotActions).where(ne(autopilotActions.status, "pending"))
      .orderBy(desc(autopilotActions.resolvedAt)).limit(12),
    db.select().from(lifeItems).where(eq(lifeItems.kind, "note"))
      .orderBy(desc(lifeItems.createdAt)).limit(8),
    db.select().from(autopilotGrants),
    Promise.all(ACTION_KINDS.map(streakFor)),
  ]);
  const granted = new Set(grants.map((g) => g.kind));

  return {
    now: now.toISOString(),
    briefing: buildBriefing(items, now),
    pending: pending.map(toView),
    activity: activity.map(toView),
    agenda: items
      .filter((i) => i.status === "open" && (i.kind === "event" || i.kind === "task"))
      .sort((a, b) => (a.dueAt ?? "9").localeCompare(b.dueAt ?? "9")),
    notes,
    routines: routines.map((r) => ({
      ...r,
      nextAt: new Cron(r.cronExpression, { timezone: AUTOPILOT_TIME_ZONE }).nextRun(now)?.toISOString() ?? null,
    })),
    trust: ACTION_KINDS.map((kind, i) => ({
      kind,
      level: ALWAYS_ASK.has(kind) ? "always_ask" : granted.has(kind) ? "auto" : "ask",
      streak: Math.min(streaks[i], REQUIRED_STREAK),
      required: REQUIRED_STREAK,
      canGrant: canGrant(kind, streaks[i]) && !granted.has(kind),
    })),
  };
}
