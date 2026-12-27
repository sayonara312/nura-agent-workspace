/** Pure functions over the user's items: habit detection and the daily briefing. */
import type { LifeItemRow } from "@/db/schema";
import { normalizeTitle } from "./parser";
import { DAY_MS, fromLocal, localDay, localParts } from "./time";

export const MIN_REPEATS = 3;
const CONFLICT_WINDOW_MS = 30 * 60_000;

export interface Habit {
  key: string;
  title: string;
  cron: string;
}

/** The same title on 3+ dates whose last gaps are all 1 day or all 7 days. */
export function detectHabits(items: readonly LifeItemRow[], routineTitles: readonly string[], now: Date): Habit[] {
  const covered = new Set(routineTitles.map(normalizeTitle));
  const groups = new Map<string, LifeItemRow[]>();
  for (const item of items) {
    if (item.status === "dropped" || item.routineId || !item.dueAt || (item.kind !== "event" && item.kind !== "task")) continue;
    const key = normalizeTitle(item.title);
    if (key && !covered.has(key)) groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  const habits: Habit[] = [];
  for (const [key, group] of groups) {
    const byDay = new Map(group.map((item) => [localDay(item.dueAt!), item]));
    const recent = [...byDay.keys()].sort((a, b) => a - b).slice(-MIN_REPEATS);
    if (recent.length < MIN_REPEATS) continue;
    const gaps = new Set(recent.slice(1).map((day, i) => day - recent[i]));
    const gap = gaps.size === 1 ? [...gaps][0] : 0;
    if (gap !== 1 && gap !== 7) continue;
    // Something that has stopped is no longer a habit.
    if (localDay(now) - recent[recent.length - 1] > gap * 2) continue;
    const last = byDay.get(recent[recent.length - 1])!;
    const { hour, minute, weekday } = localParts(last.dueAt!);
    const time = last.allDay ? "0 8" : `${minute} ${hour}`;
    habits.push({ key, title: last.title, cron: `${time} * * ${gap === 7 ? weekday : "*"}` });
  }
  return habits;
}

export const STUCK_POSTPONES = 3;
export const STUCK_WAIT_DAYS = 3;
const MIN_COMPLETIONS = 5;
const SLOT_GAP_MS = 60 * 60_000;

/** The waking hour in which the user most often finishes things, or null without enough evidence. */
export function productiveHour(doneAt: readonly string[]): number | null {
  const hours = doneAt.map((at) => localParts(at).hour).filter((h) => h >= 7 && h <= 21);
  if (hours.length < MIN_COMPLETIONS) return null;
  const counts = new Map<number, number>();
  for (const h of hours) counts.set(h, (counts.get(h) ?? 0) + 1);
  // Ties go to the earlier hour.
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
}

/** First free moment, trying the preferred hour and then its neighbours, day by day. */
export function findSlot(hour: number, busy: readonly string[], now: Date): string {
  const taken = busy.map((at) => Date.parse(at));
  const today = localDay(now);
  for (let day = today; day < today + 14; day += 1) {
    for (const shift of [0, 1, -1, 2, -2]) {
      const h = hour + shift;
      if (h < 7 || h > 21) continue;
      const at = fromLocal(day, h).getTime();
      if (at < now.getTime() + SLOT_GAP_MS / 2) continue;
      if (taken.every((t) => Math.abs(t - at) >= SLOT_GAP_MS)) return new Date(at).toISOString();
    }
  }
  return fromLocal(today + 14, hour).toISOString();
}

export interface StuckItem {
  id: string;
  title: string;
  reason: "postponed" | "waiting";
  /** Times postponed, or days waited. */
  count: number;
}

/** Things put off 3+ times, then undated tasks nobody touched for 3+ days. */
export function findStuck(items: readonly LifeItemRow[], now: Date): StuckItem[] {
  const stuck: StuckItem[] = [];
  for (const item of items) {
    if (item.status !== "open" || item.routineId || (item.kind !== "event" && item.kind !== "task")) continue;
    const waited = Math.floor((now.getTime() - Date.parse(item.createdAt)) / DAY_MS);
    if (item.postponedCount >= STUCK_POSTPONES) {
      stuck.push({ id: item.id, title: item.title, reason: "postponed", count: item.postponedCount });
    } else if (!item.dueAt && waited >= STUCK_WAIT_DAYS) {
      stuck.push({ id: item.id, title: item.title, reason: "waiting", count: waited });
    }
  }
  return stuck.sort((a, b) => a.reason.localeCompare(b.reason) || b.count - a.count);
}

export type Focus =
  | { type: "conflict"; titles: [string, string]; at: string }
  | { type: "overdue"; title: string; count: number }
  | { type: "next"; title: string; at: string; allDay: boolean }
  | { type: "clear" };

export interface Briefing {
  focus: Focus;
  spentThisMonth: number;
  /** Same number of days into the previous month, for a fair comparison. */
  spentLastMonthToDate: number;
}

export function lastMonthStart(now: Date): Date {
  const { date } = localParts(now);
  const lastOfPrevious = localDay(now) - date;
  return fromLocal(lastOfPrevious - localParts(fromLocal(lastOfPrevious, 12)).date + 1, 0);
}

export function buildBriefing(items: readonly LifeItemRow[], now: Date): Briefing {
  const today = localDay(now);
  const monthStart = today - localParts(now).date + 1;
  const previousStart = localDay(lastMonthStart(now));
  const daysIn = today - monthStart;

  let spentThisMonth = 0;
  let spentLastMonthToDate = 0;
  for (const item of items) {
    if (item.kind !== "expense" || !item.dueAt || !item.amountVnd) continue;
    const day = localDay(item.dueAt);
    if (day >= monthStart && day <= today) spentThisMonth += item.amountVnd;
    else if (day >= previousStart && day < monthStart && day - previousStart <= daysIn) {
      spentLastMonthToDate += item.amountVnd;
    }
  }

  const nowIso = now.toISOString();
  const open = items
    .filter((i) => (i.kind === "event" || i.kind === "task") && i.status === "open" && i.dueAt)
    .sort((a, b) => a.dueAt!.localeCompare(b.dueAt!));
  const upcoming = open.filter((i) => i.dueAt! > nowIso);
  const overdue = open.filter((i) => i.dueAt! <= nowIso);
  const timed = upcoming.filter((i) => !i.allDay);
  const clash = timed.findIndex(
    (item, i) => i > 0 && Date.parse(item.dueAt!) - Date.parse(timed[i - 1].dueAt!) < CONFLICT_WINDOW_MS,
  );

  let focus: Focus = { type: "clear" };
  if (clash > 0) {
    focus = { type: "conflict", titles: [timed[clash - 1].title, timed[clash].title], at: timed[clash].dueAt! };
  } else if (overdue.length > 0) {
    focus = { type: "overdue", title: overdue[0].title, count: overdue.length };
  } else if (upcoming.length > 0) {
    focus = { type: "next", title: upcoming[0].title, at: upcoming[0].dueAt!, allDay: upcoming[0].allDay };
  }
  return { focus, spentThisMonth, spentLastMonthToDate };
}
