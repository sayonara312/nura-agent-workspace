import crypto from "node:crypto";
import { Cron } from "croner";
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { db, ensureDbInitialized } from "@/db";
import {
  autopilotActions,
  autopilotGrants,
  autopilotMemory,
  autopilotPhrases,
  autopilotRoutines,
  lifeItems,
  type AutopilotActionRow,
  type AutopilotPhraseRow,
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
  mayNotBeNew,
  parseChange,
  parseCorrection,
  readDay,
  splitCapture,
  titleHas,
  type ChangeRequest,
  type Correction,
  type When,
} from "./parser";
import { backupDatabase, listBackups } from "@/db/backup";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import { current, keyOf, parseFact, parseTeaching, recall, type Fact, type Taught } from "./memory";
import { completeQuestion, parseFollowUp } from "./context";
import { applyPhrase, learnPhrase } from "./phrases";
import { deadlineFrom, freeSlots, parseGoal, spread, type Goal } from "./planner";
import { completeMission, missingQuestion, needsPlace, parseMission, pastPurchase, toPayload, type Mission } from "./missions";
import { when } from "./format";
import { answer, parseQuestion, type Question } from "./questions";
import type { Rewrite } from "./understand";
import { EXPIRE_DAYS, convene, isQuiet, type TeamHistory } from "./specialists";
import { AUTOPILOT_TIME_ZONE, DAY_MS, fromLocal, localDay, localParts } from "./time";
import { ALWAYS_ASK, REQUIRED_STREAK, approvalStreak, canGrant, runsWithoutAsking } from "./trust";
import { ACTION_KINDS, actionPayloadSchema, type ActionKind, SPECIALIST_IDS, type ActionPayload, type ItemChange, type Memory, type SpecialistId, memorySchema } from "./types";

export class AutopilotError extends Error {
  constructor(
    readonly code: "TOO_MANY_ITEMS" | "NOTHING_TO_CAPTURE" | "NOT_ACTIONABLE" | "NOT_EARNED" | "SUPERSEDED",
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type StartResearch = (query: string, tracks?: number) => Promise<string>;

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
  phrases: AutopilotPhraseRow[];
  memory: Array<{ id: string; memory: Memory }>;
  /** Which parts can run now, so nothing fails by surprise. */
  foundation: { backup: string | null; ai: boolean; search: boolean; telegram: boolean };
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

/** Whatever the sentence leaves out stays as it was. */
function movedTo(
  item: { dueAt: string | null; allDay: boolean },
  to: When & { nextWeek?: boolean },
  now: Date,
): { dueAt: string; allDay: boolean } {
  if (to.relative) {
    const unit = to.relative[2] === "phut" ? 60_000 : 3_600_000;
    return { dueAt: new Date(now.getTime() + Number(to.relative[1]) * unit).toISOString(), allDay: false };
  }
  const was = item.dueAt && !item.allDay ? localParts(item.dueAt) : null;
  const wasDay = item.dueAt ? localDay(item.dueAt) : localDay(now);
  const day = to.nextWeek ? wasDay + 7 : (to.day ?? wasDay);
  const allDay = to.hour === null && was === null;
  const at = allDay
    ? fromLocal(day, 23, 59)
    : fromLocal(day, to.hour ?? was!.hour, to.hour === null ? was!.minute : to.minute);
  return { dueAt: at.toISOString(), allDay };
}

/** Turns "dời họp với Lan sang 10h" into proposals about real items; empty when nothing fits. */
async function resolveChange(request: ChangeRequest, now: Date, targetId?: string): Promise<ActionPayload[]> {
  const { op, words, at, to } = request;
  const allRoutines = await db.select().from(autopilotRoutines);
  await materializeRoutines(allRoutines, now);
  const active = (
    await db
      .select()
      .from(lifeItems)
      .where(and(eq(lifeItems.status, "open"), inArray(lifeItems.kind, ["event", "task"])))
  ).filter((i) => !targetId || i.id === targetId);
  // The exact words win; related ones ("gặp" for "họp") are a second try.
  const loose = ![...active, ...allRoutines].some((i) => titleHas(i.title, words));
  const fits = (title: string) => titleHas(title, words, loose);
  const open = active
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
      ({ dueAt, allDay } = movedTo(item, to, now));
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

async function memories(): Promise<Array<{ id: string; memory: Memory }>> {
  const rows = await db.select().from(autopilotMemory).orderBy(desc(autopilotMemory.createdAt));
  return current(rows.map((row) => ({ id: row.id, memory: memorySchema.parse(JSON.parse(row.memoryJson)) })));
}

/** Also drops the older answers it replaced: forgetting where someone lives must not bring back where they used to. */
export async function forgetMemory(id: string): Promise<void> {
  await ensureDbInitialized();
  const rows = await db.select().from(autopilotMemory);
  const target = rows.find((row) => row.id === id);
  if (!target) throw new AutopilotError("NOT_ACTIONABLE", "Memory not found.", 404);
  const key = (row: typeof target) => keyOf(memorySchema.parse(JSON.parse(row.memoryJson)));
  const same = rows.filter((row) => key(row) === key(target)).map((row) => row.id);
  await db.delete(autopilotMemory).where(inArray(autopilotMemory.id, same));
}

/** The date in Vietnam, as used in backup names. */
const dateName = (now: Date) => {
  const p = localParts(now);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.date).padStart(2, "0")}`;
};

export async function backUpNow(now = new Date()): Promise<boolean> {
  await ensureDbInitialized();
  return backupDatabase(dateName(now), true);
}

/** A failed backup is reported by its missing date, and never stops the user's work. */
async function backUpDaily(now: Date): Promise<void> {
  await backupDatabase(dateName(now)).catch((err: unknown) =>
    console.error("[autopilot] backup failed:", err instanceof Error ? err.message : String(err)),
  );
}

/** Creates the effect of an action. Rows reuse the action id, so undo needs no lookup. */
async function applyEffect(id: string, payload: ActionPayload, at: string, startResearch: StartResearch) {
  if (payload.kind === "research") {
    return payload.mission ? startResearch(payload.mission.brief, payload.mission.tracks) : startResearch(payload.title);
  }
  if (payload.kind === "routine") {
    await db
      .insert(autopilotRoutines)
      .values({ id, title: payload.title, cronExpression: payload.cron!, createdAt: at });
    return null;
  }
  if (payload.kind === "memory") {
    await db.insert(autopilotMemory).values({ id, memoryJson: JSON.stringify(payload.memory), createdAt: at });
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

/** One goal in, several dated steps out; every one of them waits for approval. */
async function planFor(segment: string, now: Date, ask?: Rewrite | null): Promise<{ payloads: ActionPayload[]; answer: string } | null> {
  const asked = focus().goal;
  let goal = parseGoal(segment, now);
  if (!goal && asked && now.getTime() - asked.at < TEACH_WINDOW_MS && parseCorrection(segment.replace(/^trước\s+/iu, ""), now).only === "time") {
    // The answer to "xong trước ngày nào?".
    goal = { ...asked.goal, before: readDay(segment, now) };
  }
  if (!goal) return null;
  focus().goal = null;

  const open = await db
    .select()
    .from(lifeItems)
    .where(and(eq(lifeItems.status, "open"), inArray(lifeItems.kind, ["event", "task"])));
  const before = goal.before ?? deadlineFrom(goal.topic, open, now);
  if (before === null) {
    focus().goal = { goal, at: now.getTime() };
    return { payloads: [], answer: `Bạn muốn xong “${goal.topic}” trước ngày nào?` };
  }
  const { hour, busy } = await timetable(now);
  const routines = await db.select().from(autopilotRoutines);
  const until = fromLocal(before, 0);
  const repeating = routines.flatMap((r) =>
    new Cron(r.cronExpression, { timezone: AUTOPILOT_TIME_ZONE }).nextRuns(60, now).filter((at) => at < until).map((at) => at.toISOString()),
  );
  const slots = freeSlots(before, [...busy, ...repeating], hour ?? 20, now);
  if (slots.length === 0) return { payloads: [], answer: `Tôi không còn thấy giờ trống nào trước hạn cho “${goal.topic}”.` };

  const useModel = ask !== null && (ask !== undefined || process.env.NURA_AUTOPILOT_AI !== undefined);
  const drafted = useModel
    ? await (await import("./understand")).draftPlan(goal, slots, open.map((i) => i.title), now, ask)
    : null;
  const steps = drafted ?? spread(goal, slots);
  const plan = { id: crypto.randomUUID(), goal: goal.topic, before };
  const short = goal.sessions !== null && steps.length < goal.sessions ? ` Lịch chỉ còn đủ chỗ cho ${steps.length} buổi.` : "";
  return {
    payloads: steps.map((s) => ({
      kind: "event", title: s.title, dueAt: s.at, allDay: false, amountVnd: null, cron: null, reasons: [], plan,
    })),
    answer: `Kế hoạch “${goal.topic}”: ${steps.length} buổi, xong trước ${when(fromLocal(before, 12).toISOString(), true, now)}.${short} Nói “ừ” để nhận cả kế hoạch.`,
  };
}

async function pendingOfPlan(planId: string): Promise<string[]> {
  const rows = await db
    .select()
    .from(autopilotActions)
    .where(and(eq(autopilotActions.source, "plan"), eq(autopilotActions.status, "pending")));
  return rows.map(toView).filter((a) => a.payload.plan?.id === planId).map((a) => a.id);
}

/** Decides every step that is still waiting; steps already decided one by one stay as they are. */
export async function decidePlan(planId: string, approve: boolean, startResearch: StartResearch, now = new Date()): Promise<number> {
  await ensureDbInitialized();
  const ids = await pendingOfPlan(planId);
  if (ids.length === 0) throw new AutopilotError("NOT_ACTIONABLE", "Nothing in this plan is pending.", 409);
  for (const id of ids) await (approve ? approveAction(id, startResearch, now) : rejectAction(id, now));
  return ids.length;
}

export interface Decided {
  action: "approve" | "reject";
  id: string;
}

interface Read {
  found: ActionPayload[];
  reply: string[];
  unsure: boolean;
}

/** "đẩy họp với Lan sang thứ 6" names an open item and says something more about it. */
async function mentionsExisting(segment: string, title: string): Promise<boolean> {
  const open = await db
    .select({ title: lifeItems.title })
    .from(lifeItems)
    .where(and(eq(lifeItems.status, "open"), inArray(lifeItems.kind, ["event", "task"])));
  return open.some((item) => {
    const words = normalizeTitle(item.title).split(" ");
    return words.length >= 2 && normalizeTitle(title) !== words.join(" ") && titleHas(segment, words);
  });
}

/** Asks for the one missing detail, or proposes the search with everything it needs. */
async function propose(mission: Mission, known: readonly Memory[], now: Date): Promise<Read> {
  const facts = known.filter((m): m is Fact => m.type === "fact");
  let ready = mission;
  let remembered: string | null = null;
  if (mission.missing && needsPlace(mission)) {
    const home = facts.find((f) => f.topic === "home")?.value;
    const past = await db
      .select()
      .from(autopilotActions)
      .where(and(eq(autopilotActions.kind, "research"), eq(autopilotActions.status, "executed")))
      .orderBy(desc(autopilotActions.createdAt))
      .limit(20);
    // What the user said about themselves first, then the last search they approved.
    const place = home ?? past.map((row) => toView(row).payload.mission).find((m) => m?.place && needsPlace(m))?.place;
    if (place) {
      ready = { ...mission, place: place.slice(0, 60), missing: false };
      remembered = home ? "nơi bạn ở" : "như lần trước";
    }
  }
  if (ready.missing) {
    focus().mission = { mission, at: now.getTime() };
    return { found: [], reply: [missingQuestion(mission)], unsure: false };
  }
  const spent = await db.select().from(lifeItems).where(eq(lifeItems.kind, "expense"));
  const memory = pastPurchase(ready, spent.filter((e) => e.status !== "dropped"));
  return { found: [toPayload(ready, now, { remembered, memory, facts })], reply: [], unsure: false };
}

/** Costs nothing. */
async function readByRules(segment: string, now: Date): Promise<Read> {
  const known = (await memories()).map((m) => m.memory);
  const told = recall(segment, known);
  if (told) return { found: [], reply: [told], unsure: false };
  const fact = parseFact(segment, now);
  if (fact) return { found: [fact], reply: [], unsure: false };
  const mission = parseMission(segment, known.filter((m): m is Taught => m.type === "skill"));
  if (mission) return propose(mission, known, now);
  const question = parseQuestion(segment, now);
  if (question) {
    focus().question = { value: question, at: now.getTime() };
    return { found: [], reply: [await answerQuestion(question, now)], unsure: false };
  }
  const request = parseChange(segment, now);
  const changes = request ? await resolveChange(request, now) : [];
  if (changes.length > 0) return { found: changes, reply: [], unsure: false };
  if (request?.op === "move" && mayNotBeNew(segment)) {
    return { found: [], reply: [`Tôi không thấy việc nào khớp với “${segment.slice(0, 120)}”, nên chưa đổi gì.`], unsure: true };
  }
  const found = parseCapture(segment, now);
  // The strongest hint that a sentence is not new is in the user's own data, not in any list of verbs.
  if (["event", "task", "note"].includes(found[0].kind) && found[0].reasons.length === 0 && (await mentionsExisting(segment, found[0].title))) {
    found[0] = { ...found[0], reasons: ["mentions_existing"] };
  }
  const plainNote = found[0].kind === "note" && segment.split(/\s+/).length >= 4 && !/^(ý tưởng|ghi chú|ghi lại|note)(?!\p{L})/iu.test(segment);
  return { found, reply: [], unsure: plainNote || found[0].reasons.some((r) => r === "not_new" || r === "mentions_existing") };
}

async function readByPhrase(segment: string, now: Date): Promise<Read | null> {
  for (const phrase of await db.select().from(autopilotPhrases).orderBy(desc(autopilotPhrases.uses))) {
    const sentence = applyPhrase(phrase, segment, now);
    const read = sentence ? await readByRules(sentence, now) : null;
    if (!read || read.found.length === 0 || read.found.some((p) => p.kind !== "change")) continue;
    const { pattern, meaning } = phrase;
    return {
      ...read,
      found: read.found.map((p) => ({ ...p, reasons: [...p.reasons, "rephrased" as const], phrase: { pattern, meaning } })),
    };
  }
  return null;
}

const TEACH_WINDOW_MS = 10 * 60_000;

/** "bữa khám răng huỷ giùm mình" was unclear; "huỷ khám răng" right after explains it. */
async function teach(plain: string, found: ActionPayload[], now: Date): Promise<void> {
  const { unclear } = focus();
  if (!unclear || now.getTime() - unclear.at > TEACH_WINDOW_MS || found.length !== 1) return;
  const [payload] = found;
  if (!payload.change) return;
  const phrase = learnPhrase(unclear.text, plain, payload.title, payload.change.op === "move", now);
  if (!phrase) return;
  payload.phrase = phrase;
  // Said again more plainly, so the first attempt is no longer a question.
  await db
    .update(autopilotActions)
    .set({ status: "rejected", decidedBy: "auto", resolvedAt: now.toISOString() })
    .where(and(eq(autopilotActions.id, unclear.id), eq(autopilotActions.status, "pending")));
}

const MAX_PHRASES = 200;

/** Learned only from what the user approved, and unlearned when they refuse or undo it. */
async function settlePhrase({ phrase }: ActionPayload, right: boolean, now: Date): Promise<void> {
  if (!phrase) return;
  if (!right) {
    await db.delete(autopilotPhrases).where(eq(autopilotPhrases.pattern, phrase.pattern));
    return;
  }
  await db
    .insert(autopilotPhrases)
    .values({ id: crypto.randomUUID(), ...phrase, uses: 1, createdAt: now.toISOString() })
    .onConflictDoUpdate({
      target: autopilotPhrases.pattern,
      set: { meaning: phrase.meaning, uses: sql`${autopilotPhrases.uses} + 1` },
    });
  const extra = await db
    .select({ id: autopilotPhrases.id })
    .from(autopilotPhrases)
    .orderBy(desc(autopilotPhrases.uses), desc(autopilotPhrases.createdAt))
    .limit(50)
    .offset(MAX_PHRASES);
  if (extra.length > 0) await db.delete(autopilotPhrases).where(inArray(autopilotPhrases.id, extra.map((e) => e.id)));
}

export async function forgetPhrase(id: string): Promise<void> {
  await ensureDbInitialized();
  const rows = await db.delete(autopilotPhrases).where(eq(autopilotPhrases.id, id)).returning();
  if (rows.length === 0) throw new AutopilotError("NOT_ACTIONABLE", "Phrase not found.", 404);
}

/** Lets a small model rephrase, then reads the result by the same rules. Null keeps the first reading. */
async function readWithHelp(segment: string, now: Date, ask?: Rewrite | null): Promise<Read | null> {
  if (ask === null || (ask === undefined && process.env.NURA_AUTOPILOT_AI === undefined)) return null;
  const { rewrite } = await import("./understand");
  const open = await db
    .select({ title: lifeItems.title })
    .from(lifeItems)
    .where(and(eq(lifeItems.status, "open"), inArray(lifeItems.kind, ["event", "task"])))
    .orderBy(desc(lifeItems.createdAt))
    .limit(40);
  const sentences = await rewrite(segment, [...new Set(open.map((i) => i.title))], now, ask);
  const found: ActionPayload[] = [];
  const reply: string[] = [];
  for (const sentence of sentences.flatMap(splitCapture)) {
    const read = await readByRules(sentence, now);
    // Still unclear, or a kind the user did not ask for: their own words are the better record.
    if (read.unsure || read.found.some((p) => p.kind === "note" || p.kind === "research")) return null;
    found.push(...read.found.map((p) => ({ ...p, reasons: [...p.reasons, "rephrased" as const] })));
    reply.push(...read.reply.map((line) => `Tôi hiểu là “${sentence}”\n${line}`));
  }
  return found.length + reply.length > 0 ? { found, reply, unsure: false } : null;
}

const YES_WINDOW_MS = 30 * 60_000;
const FOCUS_WINDOW_MS = 2 * 60 * 60_000;

interface Focus {
  ids: string[];
  at: number;
  question: { value: Question; at: number } | null;
  /** A goal still waiting for its deadline. */
  goal: { goal: Goal; at: number } | null;
  /** A search still waiting for the one detail it needs. */
  mission: { mission: Mission; at: number } | null;
  /** A sentence that was not understood, in case the user explains it next. */
  unclear: { text: string; id: string; at: number } | null;
}

/** What was last talked about. Shared through globalThis because Next bundles the web and Telegram separately. */
const focus = () =>
  ((globalThis as { __nuraFocus?: Focus }).__nuraFocus ??= { ids: [], at: 0, question: null, goal: null, mission: null, unclear: null });

export function setFocus(ids: string[], now: Date): void {
  Object.assign(focus(), { ids, at: now.getTime() });
}

export function rememberQuestion(value: Question, now: Date): void {
  focus().question = { value, at: now.getTime() };
}

const WHICH = "Bạn đang nói tới việc nào? Nói rõ tên giúp tôi nhé.";

/** Handles "ừ", "xong rồi", "dời nó sang 10h", "à nhầm, 50k", "còn tuần trước?". */
async function followUpOn(
  segment: string,
  startResearch: StartResearch,
  now: Date,
): Promise<{ payloads: ActionPayload[]; answers: string[]; decided?: Decided } | null> {
  const say = (line: string) => ({ payloads: [], answers: [line] });
  const { ids, at, question } = focus();
  const age = now.getTime() - at;

  if (question && now.getTime() - question.at < YES_WINDOW_MS) {
    const full = completeQuestion(segment, question.value);
    const next = full ? parseQuestion(full, now) : null;
    if (next) {
      focus().question = { value: next, at: now.getTime() };
      return say(await answerQuestion(next, now));
    }
  }

  const said = parseFollowUp(segment);
  if (!said) return null;
  const correction = said.type === "correct" ? parseCorrection(said.text, now) : null;
  // "không ăn tối 8h" is a sentence of its own, not a correction.
  if (said.type === "correct" && !correction!.only && !said.explicit) return null;

  const live = age >= 0 && age < FOCUS_WINDOW_MS ? ids : [];
  if (live.length === 0) return said.type === "correct" ? null : say(WHICH);
  const rows = await db.select().from(autopilotActions).where(inArray(autopilotActions.id, live));
  const actions = live.flatMap((id) => rows.filter((row) => row.id === id).map(toView));
  const pending = actions.filter((a) => a.status === "pending");

  if (said.type === "yes" || (said.type === "never_mind" && pending.length > 0) || (said.type === "cancel" && pending.length === 1)) {
    if (age >= YES_WINDOW_MS || pending.length === 0) return say("Không có đề xuất nào đang chờ câu trả lời này.");
    const plan = pending[0].payload.plan;
    if (plan && pending.every((a) => a.payload.plan?.id === plan.id)) {
      const yes = said.type === "yes";
      const count = await decidePlan(plan.id, yes, startResearch, now);
      return {
        payloads: [],
        answers: [yes ? `✓ Đã xếp ${count} buổi cho “${plan.goal}”` : `✕ Đã bỏ kế hoạch “${plan.goal}”`],
        decided: { action: yes ? "approve" : "reject", id: plan.id },
      };
    }
    if (pending.length > 1) return say(`Có ${pending.length} đề xuất đang chờ, bạn chọn từng cái giúp tôi nhé.`);
    const [{ id, payload }] = pending;
    if (said.type === "yes") {
      await approveAction(id, startResearch, now);
      return { payloads: [], answers: [`✓ Đã làm: ${payload.title}`], decided: { action: "approve", id } };
    }
    await rejectAction(id, now);
    return { payloads: [], answers: [`✕ Đã bỏ đề xuất: ${payload.title}`], decided: { action: "reject", id } };
  }

  if (live.length > 1) {
    return say(`Bạn đang nói tới việc nào: ${actions.map((a) => a.payload.title).slice(0, 5).join(", ") || "…"}?`);
  }

  if (pending.length === 1) {
    const { id, payload } = pending[0];
    if (said.type === "done") return say(`“${payload.title}” còn đang chờ bạn duyệt.`);
    const fixed = amend(payload, said.type === "move" ? parseCorrection(said.to, now) : correction!, now);
    if (!fixed) return say("Tôi chưa sửa được kiểu này. Bạn từ chối đề xuất rồi nói lại giúp tôi nhé.");
    // The corrected proposal replaces the old one, so only one can be approved.
    const closed = await db
      .update(autopilotActions)
      .set({ status: "rejected", decidedBy: "auto", resolvedAt: now.toISOString() })
      .where(and(eq(autopilotActions.id, id), eq(autopilotActions.status, "pending")))
      .returning();
    return closed.length > 0 ? { payloads: [fixed], answers: [] } : say(WHICH);
  }

  const action = actions[0];
  if (action && action.status !== "executed") return say(WHICH);
  const targetId = action?.payload.change?.targetId ?? live[0];
  const to = said.type === "move" ? parseCorrection(said.to, now) : correction;
  if (to && to.only !== "time") {
    return say("Việc này đã ghi rồi nên tôi chỉ đổi được ngày giờ. Bạn bấm Hoàn tác rồi nói lại giúp tôi nhé.");
  }
  const payloads = await resolveChange(
    {
      op: said.type === "done" ? "done" : to ? "move" : "cancel",
      words: [],
      at: { day: null, hour: null, minute: 0 },
      recurring: false,
      to: to ? { ...to.when, nextWeek: false } : null,
      reasons: [],
    },
    now,
    targetId,
  );
  return payloads.length > 0 ? { payloads, answers: [] } : say(WHICH);
}

/** Applies a correction to a proposal that is still waiting; null when it makes no sense there. */
function amend(payload: ActionPayload, { only, when, payload: said }: Correction, now: Date): ActionPayload | null {
  if (payload.kind === "routine" || payload.kind === "research" || payload.kind === "memory") return null;
  if (only === "amount") return payload.amountVnd === null ? null : { ...payload, amountVnd: said.amountVnd };
  const timed = when.relative !== null || when.day !== null || when.hour !== null;
  const moved = timed ? movedTo(payload, when, now) : { dueAt: payload.dueAt, allDay: payload.allDay };
  if (payload.kind === "change" && (only !== "time" || payload.change!.op !== "move")) return null;
  const isPast = moved.dueAt !== null && moved.dueAt <= now.toISOString();
  return {
    ...payload,
    ...moved,
    title: only ? payload.title : said.title,
    amountVnd: only ? payload.amountVnd : (said.amountVnd ?? payload.amountVnd),
    kind: payload.kind === "note" && timed ? (moved.allDay ? "task" : "event") : payload.kind,
    reasons: isPast && payload.kind !== "expense" ? ["in_past"] : [],
  };
}

export async function captureText(
  text: string,
  startResearch: StartResearch,
  now = new Date(),
  /** Tests pass a stand-in; otherwise the model is used only when the user has turned it on. */
  ask?: Rewrite | null,
): Promise<{ executed: number; pending: number; actions: ActionView[]; answers: string[]; decided?: Decided }> {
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
  let unclear: string | null = null;
  const safe = redactSecrets(text);
  const teaching = parseTeaching(safe);
  const segments = teaching ? [] : splitCapture(safe);
  if (teaching) payloads.push(teaching);
  const plan = segments.length === 1 ? await planFor(segments[0], now, ask) : null;
  if (plan) {
    payloads.push(...plan.payloads);
    answers.push(plan.answer);
  }
  // The answer to "ở khu vực nào?" only counts as the very next message.
  const waiting = focus().mission;
  focus().mission = null;
  const detail =
    waiting && segments.length === 1 && !plan && now.getTime() - waiting.at < TEACH_WINDOW_MS && !parseMission(segments[0]) && !parseQuestion(segments[0], now)
      ? parseFollowUp(segments[0])
        ? null
        : completeMission(waiting.mission, segments[0])
      : null;
  if (detail) payloads.push(...(await propose(detail, (await memories()).map((m) => m.memory), now)).found);
  if (waiting && segments.length === 1 && parseFollowUp(segments[0])?.type === "never_mind") {
    return { executed: 0, pending: 0, actions: [], answers: ["Vâng, tôi không tìm nữa."] };
  }
  // Only a message that is one short remark can lean on what was said before.
  const followUp = segments.length === 1 && !plan && !detail ? await followUpOn(segments[0], startResearch, now) : null;
  if (followUp?.decided) return { executed: 0, pending: 0, actions: [], answers: followUp.answers, decided: followUp.decided };
  if (followUp) {
    payloads.push(...followUp.payloads);
    answers.push(...followUp.answers);
  }
  for (const segment of followUp || plan || detail ? [] : segments) {
    const read = await readByRules(segment, now);
    // Cheapest first: what the user has taught, then the model.
    const better = read.unsure ? ((await readByPhrase(segment, now)) ?? (await readWithHelp(segment, now, ask))) : null;
    const { found, reply, unsure } = better ?? read;
    if (segments.length === 1) {
      if (unsure) unclear = segment;
      else await teach(segment, found, now);
    }
    payloads.push(...found);
    answers.push(...reply);
  }
  for (const payload of payloads) actionPayloadSchema.parse(payload);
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
      source: payload.plan ? "plan" : "capture",
      payloadJson: JSON.stringify(payload),
      createdAt: at,
    });
    if (!payload.plan && runsWithoutAsking(payload.kind, granted.has(payload.kind), payload.reasons)) {
      await executeAction(id, "auto", startResearch, now);
      result.executed += 1;
    } else {
      result.pending += 1;
    }
  }
  if (ids.length > 0) setFocus(ids, now);
  focus().unclear = unclear && ids.length === 1 ? { text: unclear, id: ids[0], at: now.getTime() } : null;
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
  if (by === "human") await settlePhrase(toView(claimed).payload, true, now);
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
  const { payload } = toView(row);
  // Refusing one of several alternatives says the item was wrong, not the wording.
  const siblings = payload.phrase
    ? (await db.select().from(autopilotActions).where(eq(autopilotActions.kind, "change"))).filter(
        (other) => other.id !== id && toView(other).payload.change?.group === payload.change?.group,
      )
    : [];
  if (siblings.length === 0) await settlePhrase(payload, false, now);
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
    await settlePhrase(payload, false, now);
    return row.kind;
  }
  await db.batch([
    db.delete(lifeItems).where(eq(lifeItems.id, id)),
    ...(row.source === "capture" ? [db.delete(autopilotGrants).where(eq(autopilotGrants.kind, row.kind))] : []),
    db.delete(autopilotRoutines).where(eq(autopilotRoutines.id, id)),
    db.delete(autopilotMemory).where(eq(autopilotMemory.id, id)),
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

/** The hour the user usually finishes things, and what is already on the calendar. */
async function timetable(now: Date): Promise<{ hour: number | null; busy: string[] }> {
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
  return { hour: productiveHour(finished.map((i) => i.doneAt!)), busy: open.map((i) => i.dueAt!) };
}

async function nextSlot(now: Date): Promise<AutopilotSnapshot["slot"]> {
  const { hour, busy } = await timetable(now);
  return { at: findSlot(hour ?? 9, busy, now), learned: hour !== null };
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
  const [rows, notes, steps] = await Promise.all([
    db.select().from(autopilotActions).where(eq(autopilotActions.source, "specialist")),
    db.select().from(lifeItems).where(eq(lifeItems.kind, "note")),
    db
      .select()
      .from(autopilotActions)
      .where(and(eq(autopilotActions.source, "plan"), eq(autopilotActions.status, "executed"))),
  ]);
  const plans = new Map(steps.map((row) => {
    const { plan, dueAt } = toView(row).payload;
    return [row.id, { ...plan!, planned: dueAt! }] as const;
  }));
  const waiting = await db.select().from(autopilotActions).where(eq(autopilotActions.status, "pending"));
  const offeredAt = waiting.map((row) => toView(row).payload).flatMap((p) => (p.dueAt && !p.allDay && p.kind !== "expense" ? [p.dueAt] : []));
  const offeredFor = new Set(waiting.flatMap((row) => toView(row).payload.change?.targetId ?? []));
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
  const proposals = convene({ now, items, notes, routines, plans, offeredAt, offeredFor, slot }, history);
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

/**
 * Yesterday's pill cannot be taken today, and a proposal for a time that has gone cannot
 * be agreed to. Left alone, both would pile up and bury what still matters.
 */
async function closeWhatHasPassed(now: Date): Promise<void> {
  await db
    .update(lifeItems)
    .set({ status: "dropped" })
    .where(
      and(
        isNotNull(lifeItems.routineId),
        eq(lifeItems.status, "open"),
        lt(lifeItems.dueAt, new Date(now.getTime() - DAY_MS / 2).toISOString()),
      ),
    );
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  const old = await db
    .select()
    .from(autopilotActions)
    .where(
      and(
        eq(autopilotActions.status, "pending"),
        inArray(autopilotActions.kind, ["event", "task", "change"]),
        lt(autopilotActions.createdAt, dayAgo),
      ),
    );
  const gone = old.filter(({ payloadJson }) => {
    const { dueAt } = JSON.parse(payloadJson) as ActionPayload;
    return dueAt !== null && dueAt < dayAgo;
  });
  if (gone.length === 0) return;
  await db
    .update(autopilotActions)
    .set({ status: "rejected", decidedBy: "auto", resolvedAt: now.toISOString() })
    .where(and(inArray(autopilotActions.id, gone.map((g) => g.id)), eq(autopilotActions.status, "pending")));
}

export async function loadSnapshot(now = new Date()): Promise<AutopilotSnapshot> {
  await ensureDbInitialized();
  const routines = await db.select().from(autopilotRoutines).orderBy(autopilotRoutines.createdAt);
  await materializeRoutines(routines, now);
  await closeWhatHasPassed(now);
  await backUpDaily(now);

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
    phrases: await db.select().from(autopilotPhrases).orderBy(desc(autopilotPhrases.uses)).limit(20),
    memory: await memories(),
    foundation: {
      backup: listBackups()[0]?.slice(5, 15) ?? null,
      ai: process.env.NURA_AUTOPILOT_AI?.trim().toLowerCase() === "on",
      search: checkLiveResearchReadiness().ready,
      telegram: Boolean(process.env.NURA_AUTOPILOT_TELEGRAM_TOKEN?.trim() && process.env.NURA_AUTOPILOT_TELEGRAM_CHAT_ID?.trim()),
    },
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
