/**
 * Turns one goal into a plan of several steps. Code works out which times are free;
 * a model, when allowed, only picks from those and names the steps. Whatever it
 * returns is checked here, so a plan can never clash, miss its deadline or invent a time.
 */
import { z } from "zod";
import { WEEKDAYS, pad } from "./format";
import { normalizeTitle, readDay, titleHas } from "./parser";
import { PLAYBOOK_LENGTH, hasPlaybook, playbookSteps } from "./playbooks";
import { fromLocal, localDay, localParts } from "./time";

export const MAX_STEPS = 8;
const MAX_DAYS = 60;
const GAP_MS = 60 * 60_000;
const PER_DAY = 2;
const FULL_DAY = 5;

export interface Goal {
  topic: string;
  sessions: number | null;
  /** Steps go on days before this one; null when the user has not said. */
  before: number | null;
}

const GOAL = /^(?:(?:hãy |giúp )?(?:(?:tôi|mình|em) )?(?:lên|lập|làm|xây dựng) (?:một |cái )?kế hoạch(?: để| cho)?|mục tiêu(?: là)?\s*:?)\s+(\S.*)$/iu;
const SESSIONS = /[,\s]*(?<!\p{L})(\d{1,2}) (?:buổi|bước|lần)(?!\p{L})/iu;
const WITHIN = /[,\s]*(?<!\p{L})trong (?:vòng )?(\d{1,2}) (ngày|tuần)(?: tới| nữa)?(?!\p{L})/iu;
const BEFORE = /[,\s]*(?<!\p{L})(?:trước|cho kịp|kịp)\s+((?:ngày )?[^,]+)$/iu;

export const isGoal = (text: string) => GOAL.test(text.normalize("NFC").trim());

export function parseGoal(raw: string, now: Date): Goal | null {
  const m = GOAL.exec(raw.normalize("NFC").trim().replace(/[.!\s]+$/, ""));
  if (!m) return null;
  let topic = m[1];
  const sessions = SESSIONS.exec(topic);
  if (sessions) topic = topic.replace(sessions[0], "");
  let before: number | null = null;
  const within = WITHIN.exec(topic);
  if (within) {
    before = localDay(now) + Number(within[1]) * (within[2].toLowerCase() === "tuần" ? 7 : 1) + 1;
    topic = topic.replace(within[0], "");
  }
  const until = BEFORE.exec(topic);
  const day = until && before === null ? readDay(until[1], now) : null;
  if (until && day !== null) {
    before = day;
    topic = topic.replace(until[0], "");
  }
  topic = topic.replace(/^[\s,:]+|[\s,:]+$/g, "").slice(0, 120);
  if (!topic) return null;
  return { topic, sessions: sessions ? Math.min(MAX_STEPS, Math.max(1, Number(sessions[1]))) : null, before };
}

/** "chuẩn bị phỏng vấn" when "phỏng vấn ở FPT" is on the calendar: the deadline is already known. */
export function deadlineFrom(topic: string, open: ReadonlyArray<{ title: string; dueAt: string | null }>, now: Date): number | null {
  const words = normalizeTitle(topic).split(" ").filter((w) => !["chuan", "bi", "cho", "on", "de", "buoi", "cuoc"].includes(w));
  if (words.length === 0) return null;
  const event = open
    .filter((i) => i.dueAt && i.dueAt > now.toISOString() && titleHas(i.title, words))
    .sort((a, b) => a.dueAt!.localeCompare(b.dueAt!))[0];
  return event ? localDay(event.dueAt!) : null;
}

export interface Slot {
  at: string;
  day: number;
}

/** Free times before the deadline, best hour of each day first, leaving full days alone. */
export function freeSlots(before: number, busy: readonly string[], hour: number, now: Date): Slot[] {
  const taken = busy.map((at) => Date.parse(at));
  const today = localDay(now);
  const slots: Slot[] = [];
  for (let day = today; day < Math.min(before, today + MAX_DAYS); day += 1) {
    if (busy.filter((at) => localDay(at) === day).length >= FULL_DAY) continue;
    const ofDay: number[] = [];
    // A step snoozed to 23:30 says nothing about when the user likes to work.
    for (const h of [hour >= 7 && hour <= 21 ? hour : 20, 20, 9, 15, 19, 10, 14, 16, 8, 21].filter((x, i, all) => all.indexOf(x) === i)) {
      const at = fromLocal(day, h).getTime();
      if (at < now.getTime() + GAP_MS) continue;
      if ([...taken, ...ofDay].every((t) => Math.abs(t - at) >= GAP_MS)) ofDay.push(at);
      if (ofDay.length === PER_DAY) break;
    }
    slots.push(...ofDay.map((at) => ({ at: new Date(at).toISOString(), day })));
  }
  return slots;
}

export interface Step {
  title: string;
  at: string;
}

/** Without a model: known steps when there is a playbook, spread evenly over the time there is. */
export function spread(goal: Goal, slots: readonly Slot[]): Step[] {
  const days = [...new Set(slots.map((s) => s.day))];
  const wanted = goal.sessions ?? (hasPlaybook(goal.topic) ? PLAYBOOK_LENGTH : null) ?? Math.min(5, Math.max(2, Math.ceil(days.length / 2)));
  const count = Math.min(wanted, slots.length);
  const first = days.map((d) => slots.find((s) => s.day === d)!);
  // One a day while days last; only then a second one on the same day.
  const picked =
    count <= first.length
      ? Array.from({ length: count }, (_, i) => first[Math.floor(((i + 0.5) * first.length) / count)])
      : [...first, ...slots.filter((s) => !first.includes(s))].slice(0, count);
  const named = count > 0 ? playbookSteps(goal.topic, count) : null;
  return picked
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((s, i) => ({ title: named ? named[i] : count > 1 ? `${goal.topic} (${i + 1}/${count})` : goal.topic, at: s.at }));
}

export const draftSchema = z.object({
  steps: z.array(z.object({ slot: z.number().int(), title: z.string().trim().min(2).max(100) })).min(1).max(MAX_STEPS),
});

const MAX_OFFERED = 24;
/** Thinned evenly, so a long period still reaches its end. */
export const offered = (slots: readonly Slot[]): Slot[] =>
  slots.length <= MAX_OFFERED
    ? [...slots]
    : Array.from({ length: MAX_OFFERED }, (_, i) => slots[Math.floor((i * slots.length) / MAX_OFFERED)]);

export function describeSlots(slots: readonly Slot[]): string {
  return slots
    .map((s, i) => {
      const p = localParts(s.at);
      return `${i + 1}. ${WEEKDAYS[p.weekday]} ${pad(p.date)}/${pad(p.month)} ${pad(p.hour)}:${pad(p.minute)}`;
    })
    .join("\n");
}

/** The critic: returns the steps, or what is wrong in words the model can act on. */
export function checkDraft(raw: unknown, goal: Goal, slots: readonly Slot[]): Step[] | string {
  const parsed = draftSchema.safeParse(raw);
  if (!parsed.success) return `Sai định dạng, cần 1 đến ${MAX_STEPS} bước, mỗi bước có slot và title.`;
  const { steps } = parsed.data;
  if (steps.some((s) => !slots[s.slot - 1])) return `Chỉ được chọn slot từ 1 đến ${slots.length}.`;
  if (new Set(steps.map((s) => s.slot)).size !== steps.length) return "Mỗi slot chỉ dùng cho một bước.";
  if (new Set(steps.map((s) => normalizeTitle(s.title))).size !== steps.length) return "Các bước phải khác nhau.";
  if (goal.sessions !== null && steps.length !== goal.sessions) return `Người dùng muốn đúng ${goal.sessions} bước.`;
  return steps
    .map((s) => ({ title: s.title.replace(/\s+/g, " "), at: slots[s.slot - 1].at }))
    .sort((a, b) => a.at.localeCompare(b.at));
}
