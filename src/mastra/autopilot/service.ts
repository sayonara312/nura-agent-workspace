import crypto from "node:crypto";
import { Cron } from "croner";
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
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
import {
  buildBriefing,
  detectHabits,
  findSlot,
  findStuck,
  productiveHour,
  type Briefing,
  type StuckItem,
} from "./insights";
import {
  MAX_CAPTURE_SEGMENTS,
  normalizeTitle,
  parseCapture,
  parseChange,
  splitCapture,
  type ChangeRequest,
} from "./parser";
import { answer, parseQuestion, type Question } from "./questions";
import { EXPIRE_DAYS, convene, isQuiet, type TeamHistory } from "./specialists";
import { AUTOPILOT_TIME_ZONE, DAY_MS, fromLocal, localDay, localParts } from "./time";
import { ALWAYS_ASK, REQUIRED_STREAK, approvalStreak, canGrant, runsWithoutAsking } from "./trust";
import { ACTION_KINDS, actionPayloadSchema, type ActionKind, SPECIALIST_IDS, type ActionPayload, type ItemChange, type SpecialistId } from "./types";

export class AutopilotError extends Error {
  constructor(
    readonly code: "TOO_MANY_ITEMS" | "NOTHING_TO_CAPTURE" | "NOT_ACTIONABLE" | "NOT_EARNED" | "SUPERSEDED",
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
  stuck: StuckItem[];
  team: Array<{ id: SpecialistId; quiet: boolean; accepted: number; proposed: number }>;
  /** Where a stuck item would go now. `learned` = based on the user's own completions. */
  slot: { at: string; learned: boolean };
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

const MAX_ALTERNATIVES = 4;

/** Turns "dời họp với Lan sang 10h" into proposals about real items; empty when nothing fits. */
async function resolveChange(request: ChangeRequest, now: Date): Promise<ActionPayload[]> {
  const { op, words, at, to } = request;
  const fits = (title: string) => {
    const have = new Set(normalizeTitle(title).split(" "));
    return words.every((w) => have.has(w));
  };
  const allRoutines = await db.select().from(autopilotRoutines);
  await materializeRoutines(allRoutines, now);
  const open = (
    await db
      .select()
      .from(lifeItems)
      .where(and(eq(lifeItems.status, "open"), inArray(lifeItems.kind, ["event", "task"])))
  )
    .filter((i) => fits(i.title))
    .filter((i) => at.day === null || (i.dueAt !== null && localDay(i.dueAt) === at.day))
    .filter((i) => {
      if (at.hour === null) return true;
      if (!i.dueAt || i.allDay) return false;
      const t = localParts(i.dueAt);
      return t.hour === at.hour && t.minute === at.minute;
    })
    .sort((a, b) => (a.dueAt ?? "9").localeCompare(b.dueAt ?? "9"));
  // One entry per routine: its next occurrence stands for the rest.
  const seen = new Set<string>();
  const items = open.filter((i) => !i.routineId || (!seen.has(i.routineId) && seen.add(i.routineId)));
  const routines =
    op === "cancel" && at.day === null && words.length > 0
      ? allRoutines.filter((r) => fits(r.title))
      : [];

  const group = crypto.randomUUID();
  const forRoutines = routines.map((r): ActionPayload => ({
    kind: "change",
    title: r.title,
    dueAt: null,
    allDay: false,
    amountVnd: null,
    cron: r.cronExpression,
    reasons: [],
    change: {
      op, target: "routine", targetId: r.id, group,
      before: { dueAt: null, allDay: false, postponedCount: 0, createdAt: r.createdAt },
    },
  }));
  if (request.recurring && forRoutines.length > 0) return forRoutines.slice(0, MAX_ALTERNATIVES);

  const forItems = items.map((item): ActionPayload => {
    let dueAt = item.dueAt;
    let allDay = item.allDay;
    const reasons = [...request.reasons];
    if (to) {
      if (to.relative) {
        const unit = to.relative[2] === "phut" ? 60_000 : 3_600_000;
        dueAt = new Date(now.getTime() + Number(to.relative[1]) * unit).toISOString();
        allDay = false;
      } else {
        // Whatever the sentence leaves out stays as it was.
        const was = item.dueAt && !item.allDay ? localParts(item.dueAt) : null;
        const wasDay = item.dueAt ? localDay(item.dueAt) : localDay(now);
        const day = to.nextWeek ? wasDay + 7 : (to.day ?? wasDay);
        allDay = to.hour === null && was === null;
        dueAt = (
          allDay
            ? fromLocal(day, 23, 59)
            : fromLocal(day, to.hour ?? was!.hour, to.hour === null ? was!.minute : to.minute)
        ).toISOString();
      }
      if (dueAt <= now.toISOString()) reasons.push("in_past");
    }
    return {
      kind: "change",
      title: item.title,
      dueAt,
      allDay,
      amountVnd: null,
      cron: null,
      reasons,
      change: {
        op, target: "item", targetId: item.id, group,
        before: { dueAt: item.dueAt, allDay: item.allDay, postponedCount: item.postponedCount, createdAt: item.createdAt },
      },
    };
  });
  return [...forItems, ...forRoutines].slice(0, MAX_ALTERNATIVES);
}

async function applyChange(actionId: string, payload: ActionPayload, change: ItemChange, at: string) {
  const { op, targetId, before } = change;
  let changed: unknown[];
  if (change.target === "routine") {
    changed = await db.delete(autopilotRoutines).where(eq(autopilotRoutines.id, targetId)).returning();
    await db
      .delete(lifeItems)
      .where(and(eq(lifeItems.routineId, targetId), eq(lifeItems.status, "open"), gt(lifeItems.dueAt, at)));
  } else {
    const later = payload.dueAt !== null && before.dueAt !== null && payload.dueAt > before.dueAt;
    changed = await db
      .update(lifeItems)
      .set(
        op === "cancel"
          ? { status: "dropped" }
          : op === "done"
            ? { status: "done", doneAt: at }
            : { dueAt: payload.dueAt, allDay: payload.allDay, postponedCount: before.postponedCount + (later ? 1 : 0) },
      )
      .where(
        and(
          eq(lifeItems.id, targetId),
          eq(lifeItems.status, "open"),
          // The user agreed to change what they saw; if it has moved since, ask again.
          before.dueAt === null ? isNull(lifeItems.dueAt) : eq(lifeItems.dueAt, before.dueAt),
        ),
      )
      .returning();
  }
  if (changed.length === 0) throw new AutopilotError("NOT_ACTIONABLE", "That item has changed since.", 409);

  const siblings = (
    await db
      .select()
      .from(autopilotActions)
      .where(and(eq(autopilotActions.kind, "change"), eq(autopilotActions.status, "pending"), ne(autopilotActions.id, actionId)))
  ).filter((row) => toView(row).payload.change?.group === change.group);
  if (siblings.length > 0) {
    await db
      .update(autopilotActions)
      .set({ status: "rejected", decidedBy: "auto", resolvedAt: at })
      .where(and(inArray(autopilotActions.id, siblings.map((s) => s.id)), eq(autopilotActions.status, "pending")));
  }
}

/** Returns false, changing nothing, when something newer has happened to the target. */
async function revertChange(
  payload: ActionPayload,
  { op, target, targetId, before }: ItemChange,
  appliedAt: string,
): Promise<boolean> {
  if (target === "routine") {
    // A routine shares its id with the action that created it; if that was undone, it must stay gone.
    const [origin] = await db.select().from(autopilotActions).where(eq(autopilotActions.id, targetId));
    if (origin?.status !== "executed") return false;
    await db
      .insert(autopilotRoutines)
      .values({ id: targetId, title: payload.title, cronExpression: payload.cron!, createdAt: before.createdAt })
      .onConflictDoNothing();
    return true;
  }
  const rows = await db
    .update(lifeItems)
    .set({ status: "open", doneAt: null, dueAt: before.dueAt, allDay: before.allDay, postponedCount: before.postponedCount })
    .where(
      and(
        eq(lifeItems.id, targetId),
        op === "cancel"
          ? eq(lifeItems.status, "dropped")
          : op === "done"
            ? and(eq(lifeItems.status, "done"), eq(lifeItems.doneAt, appliedAt))
            : and(eq(lifeItems.status, "open"), eq(lifeItems.dueAt, payload.dueAt!), eq(lifeItems.allDay, payload.allDay)),
      ),
    )
    .returning({ id: lifeItems.id });
  return rows.length > 0;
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
  if (payload.kind === "change") {
    await applyChange(id, payload, payload.change!, at);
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
): Promise<{ executed: number; pending: number; actions: ActionView[]; answers: string[] }> {
  const count = splitCapture(text).length;
  if (count === 0) throw new AutopilotError("NOTHING_TO_CAPTURE", "Nothing to capture.", 400);
  if (count > MAX_CAPTURE_SEGMENTS) {
    throw new AutopilotError("TOO_MANY_ITEMS", `At most ${MAX_CAPTURE_SEGMENTS} items at a time.`, 400);
  }
  await ensureDbInitialized();
  const granted = new Set((await db.select().from(autopilotGrants)).map((g) => g.kind));
  // Redact before parsing so a pasted key never reaches the database.
  const payloads: ActionPayload[] = [];
  const answers: string[] = [];
  for (const segment of splitCapture(redactSecrets(text))) {
    const question = parseQuestion(segment, now);
    if (question) {
      answers.push(await answerQuestion(question, now));
      continue;
    }
    const request = parseChange(segment, now);
    const changes = request ? await resolveChange(request, now) : [];
    const found = changes.length > 0 ? changes : parseCapture(segment, now);
    payloads.push(...found.map((p) => actionPayloadSchema.parse(p)));
  }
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
  return { ...result, actions: ids.map((id) => toView(rows.find((row) => row.id === id)!)), answers };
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
  const [before] = await db.select().from(autopilotActions).where(eq(autopilotActions.id, id));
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
  if (row.kind === "change") {
    const { payload } = toView(row);
    if (!(await revertChange(payload, payload.change!, before.resolvedAt!))) {
      await db
        .update(autopilotActions)
        .set({ status: "executed", resolvedAt: before.resolvedAt })
        .where(eq(autopilotActions.id, id));
      throw new AutopilotError("SUPERSEDED", "This item changed again later. Undo the newer change first.", 409);
    }
    return row.kind;
  }
  await db.batch([
    db.delete(lifeItems).where(eq(lifeItems.id, id)),
    ...(row.source === "capture" ? [db.delete(autopilotGrants).where(eq(autopilotGrants.kind, row.kind))] : []),
    db.delete(autopilotRoutines).where(eq(autopilotRoutines.id, id)),
    db
      .delete(lifeItems)
      .where(and(eq(lifeItems.routineId, id), eq(lifeItems.status, "open"), gt(lifeItems.dueAt, at))),
  ]);
  return row.kind;
}

/** Also reopens a dropped item (`done: false`). */
export async function setItemDone(id: string, done: boolean, now = new Date()): Promise<void> {
  await ensureDbInitialized();
  const rows = await db
    .update(lifeItems)
    .set({ status: done ? "done" : "open", doneAt: done ? now.toISOString() : null })
    .where(eq(lifeItems.id, id))
    .returning({ id: lifeItems.id });
  if (rows.length === 0) throw new AutopilotError("NOT_ACTIONABLE", "Item not found.", 404);
}

/** Moves an open item to `delayMs` from now and returns its new time. */
export async function snoozeItem(id: string, delayMs: number, now = new Date()): Promise<string> {
  const dueAt = new Date(now.getTime() + delayMs).toISOString();
  const rows = await db
    .update(lifeItems)
    .set({ dueAt, allDay: false, postponedCount: sql`${lifeItems.postponedCount} + 1` })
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
      .set({
        dueAt: fromLocal(target, hour, minute).toISOString(),
        postponedCount: sql`${lifeItems.postponedCount} + 1`,
      })
      .where(and(eq(lifeItems.id, item.id), eq(lifeItems.status, "open")));
  }
  return left.length;
}

async function nextSlot(now: Date): Promise<AutopilotSnapshot["slot"]> {
  const [finished, open] = await Promise.all([
    db
      .select({ doneAt: lifeItems.doneAt })
      .from(lifeItems)
      .where(and(eq(lifeItems.status, "done"), gte(lifeItems.doneAt, new Date(now.getTime() - 60 * DAY_MS).toISOString()))),
    db
      .select({ dueAt: lifeItems.dueAt })
      .from(lifeItems)
      .where(
        and(
          eq(lifeItems.status, "open"),
          inArray(lifeItems.kind, ["event", "task"]),
          eq(lifeItems.allDay, false),
          isNotNull(lifeItems.dueAt),
        ),
      ),
  ]);
  const hour = productiveHour(finished.map((i) => i.doneAt!));
  return { at: findSlot(hour ?? 9, open.map((i) => i.dueAt!), now), learned: hour !== null };
}

/** Gives a stuck item the next free slot, chosen here and never by the client. */
export async function scheduleItem(id: string, now = new Date()): Promise<string> {
  await ensureDbInitialized();
  const { at } = await nextSlot(now);
  const rows = await db
    .update(lifeItems)
    .set({ dueAt: at, allDay: false, postponedCount: 0 })
    .where(and(eq(lifeItems.id, id), eq(lifeItems.status, "open")))
    .returning({ id: lifeItems.id });
  if (rows.length === 0) throw new AutopilotError("NOT_ACTIONABLE", "Item is not open.", 409);
  return at;
}

/** Lets go of an item. The row stays, so `setItemDone(id, false)` brings it back. */
export async function dropItem(id: string): Promise<void> {
  await ensureDbInitialized();
  const rows = await db
    .update(lifeItems)
    .set({ status: "dropped" })
    .where(and(eq(lifeItems.id, id), eq(lifeItems.status, "open")))
    .returning({ id: lifeItems.id });
  if (rows.length === 0) throw new AutopilotError("NOT_ACTIONABLE", "Item is not open.", 409);
}

async function streakFor(kind: ActionKind): Promise<number> {
  const history = await db
    .select({ status: autopilotActions.status, decidedBy: autopilotActions.decidedBy })
    .from(autopilotActions)
    .where(
      and(
        eq(autopilotActions.kind, kind),
        ne(autopilotActions.status, "pending"),
        // Liking a suggestion says nothing about how well the user's own words were understood.
        eq(autopilotActions.source, "capture"),
      ),
    )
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

function occurrence(routine: AutopilotRoutineRow, at: Date, now: Date): LifeItemRow {
  return {
    id: `${routine.id}:${at.toISOString()}`,
    kind: "event",
    title: routine.title,
    dueAt: at.toISOString(),
    allDay: false,
    amountVnd: null,
    status: "open",
    routineId: routine.id,
    doneAt: null,
    postponedCount: 0,
    createdAt: now.toISOString(),
  };
}

async function answerQuestion(question: Question, now: Date): Promise<string> {
  const routines = await db.select().from(autopilotRoutines);
  await materializeRoutines(routines, now);
  const items = await db.select().from(lifeItems).where(ne(lifeItems.kind, "note"));
  // Routines are only written a day ahead, so later occurrences are worked out for the answer.
  const known = new Set(items.map((i) => i.id));
  const until = question.type === "agenda" ? fromLocal(question.to + 1, 0) : new Date(now.getTime() + 32 * DAY_MS);
  const ahead =
    question.type === "spend"
      ? []
      : routines.flatMap((r) =>
          new Cron(r.cronExpression, { timezone: AUTOPILOT_TIME_ZONE })
            .nextRuns(400, now)
            .filter((at) => at < until)
            .map((at) => occurrence(r, at, now))
            .filter((o) => !known.has(o.id)),
        );
  return answer(question, [...items, ...ahead], now);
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
      rows.push(occurrence(routine, at, now));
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

/** Lets the specialists look, stores what the coordinator lets through, and reports on the team. */
async function consultTeam(
  items: readonly LifeItemRow[],
  routines: readonly AutopilotRoutineRow[],
  slot: string,
  now: Date,
): Promise<AutopilotSnapshot["team"]> {
  // An unanswered suggestion goes stale; expiring is not a refusal.
  await db
    .update(autopilotActions)
    .set({ status: "rejected", decidedBy: "auto", resolvedAt: now.toISOString() })
    .where(
      and(
        eq(autopilotActions.source, "specialist"),
        eq(autopilotActions.status, "pending"),
        lt(autopilotActions.createdAt, new Date(now.getTime() - EXPIRE_DAYS * DAY_MS).toISOString()),
      ),
    );
  const [rows, notes] = await Promise.all([
    db.select().from(autopilotActions).where(eq(autopilotActions.source, "specialist")),
    db.select().from(lifeItems).where(eq(lifeItems.kind, "note")),
  ]);
  const history = rows.map((row): TeamHistory => {
    const by = toView(row).payload.by!.id;
    return {
      by,
      key: row.dedupeKey!.slice(`${by}:`.length),
      status: row.status,
      decidedBy: row.decidedBy,
      createdAt: row.createdAt,
      resolvedAt: row.resolvedAt,
    };
  });
  const proposals = convene({ now, items, notes, routines, slot }, history);
  if (proposals.length > 0) {
    await db
      .insert(autopilotActions)
      .values(
        proposals.map(({ by, key, why, payload }) => ({
          id: crypto.randomUUID(),
          kind: payload.kind,
          status: "pending" as const,
          source: "specialist" as const,
          payloadJson: JSON.stringify(actionPayloadSchema.parse({ ...payload, by: { id: by, why: why.slice(0, 500) } })),
          dedupeKey: `${by}:${key}`,
          createdAt: now.toISOString(),
        })),
      )
      .onConflictDoNothing();
  }
  return SPECIALIST_IDS.map((id) => ({
    id,
    quiet: isQuiet(id, history, now),
    accepted: history.filter((h) => h.by === id && h.status === "executed").length,
    proposed: history.filter((h) => h.by === id).length + proposals.filter((p) => p.by === id).length,
  }));
}

export async function loadSnapshot(now = new Date()): Promise<AutopilotSnapshot> {
  await ensureDbInitialized();
  const routines = await db.select().from(autopilotRoutines).orderBy(autopilotRoutines.createdAt);
  await materializeRoutines(routines, now);

  const items = await db
    .select()
    .from(lifeItems)
    .where(ne(lifeItems.kind, "note"));

  const habits = detectHabits(items, routines.map((r) => r.title), now);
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

  const slot = await nextSlot(now);
  const team = await consultTeam(items, routines, slot.at, now);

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
    stuck: findStuck(items, now).slice(0, 3),
    slot,
    team,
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
