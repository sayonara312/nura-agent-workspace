/**
 * A team of small specialists. Each one watches a single part of life and may only
 * propose, always with a reason; approval, undo and audit stay in the service.
 * To add a part: add an id, add an entry to SPECIALISTS, and give it a name in messages.ts.
 */
import type { AutopilotRoutineRow, LifeItemRow } from "@/db/schema";
import { normalizeTitle, titleHas } from "./parser";
import { deadlineFrom, freeSlots } from "./planner";
import { DAY_MS, fromLocal, localDay, localParts } from "./time";
import { SPECIALIST_IDS, type ActionPayload, type SpecialistId } from "./types";

export interface Context {
  now: Date;
  /** Everything except notes, dropped items included. */
  items: readonly LifeItemRow[];
  notes: readonly LifeItemRow[];
  routines: readonly AutopilotRoutineRow[];
  /** Items that are a step of a plan, by item id. */
  plans: ReadonlyMap<string, { id: string; goal: string; before: number; planned: string }>;
  /** Proposals still waiting: the times they offer, and the items they would change. */
  offeredAt: readonly string[];
  offeredFor: ReadonlySet<string>;
  /** Next free moment at the user's productive hour. */
  slot: string;
}

export interface Proposal {
  /** Stable for the same situation, so it is proposed once. */
  key: string;
  why: string;
  payload: Omit<ActionPayload, "by">;
}

type Observe = (context: Context) => Proposal[];

const BIG_DAY = 5;
const make = (over: Partial<ActionPayload> & Pick<ActionPayload, "kind" | "title">): Proposal["payload"] => ({
  dueAt: null, allDay: false, amountVnd: null, cron: null, reasons: [], ...over, title: over.title.slice(0, 200),
});
const alive = (i: LifeItemRow) => i.status !== "dropped" && (i.kind === "event" || i.kind === "task") && i.dueAt !== null;
const upcoming = ({ items, now }: Context) =>
  items.filter((i) => alive(i) && i.status === "open" && i.dueAt! > now.toISOString());

const MISSED_AFTER_MS = 2 * 3_600_000;

/** Repairs a plan when a step was missed, while there is still time before its deadline. */
const replan: Observe = ({ items, plans, offeredAt, offeredFor, now }) =>
  items
    .filter((i) => i.status === "open" && !i.allDay && i.dueAt !== null && plans.has(i.id))
    .filter((i) => Date.parse(i.dueAt!) < now.getTime() - MISSED_AFTER_MS)
    .sort((a, b) => a.dueAt!.localeCompare(b.dueAt!))
    .flatMap((i) => {
      const { id, goal, before, planned } = plans.get(i.id)!;
      const others = items.filter((o) => o.id !== i.id && o.status === "open" && o.dueAt && plans.get(o.id)?.id === id);
      const earlier = others.filter((o) => plans.get(o.id)!.planned < planned);
      // Tickets are not booked before the dates are settled: the earlier step is placed first.
      if (earlier.some((o) => offeredFor.has(o.id))) return [];
      const busy = items.filter((o) => alive(o) && o.status === "open" && !o.allDay && o.id !== i.id).map((o) => o.dueAt!).concat(offeredAt);
      const slots = freeSlots(before, busy, localParts(i.dueAt!).hour, now);
      const inOrder = slots.filter((s) => earlier.every((o) => o.dueAt! < s.at));
      const next = others.filter((o) => plans.get(o.id)!.planned > planned && o.dueAt! > now.toISOString()).map((o) => o.dueAt!);
      const slot = inOrder.find((s) => next.every((at) => s.at < at)) ?? inOrder[0];
      if (!slot) return [];
      const left = before - localDay(now);
      return [{
        key: `${i.id}:${i.dueAt}`,
        why: `Buổi này trong kế hoạch “${goal}” đã lỡ, nhưng còn ${left} ngày. Dời sang đây thì vẫn kịp.`,
        payload: make({
          kind: "change",
          title: i.title,
          dueAt: slot.at,
          change: {
            op: "move", target: "item", targetId: i.id, group: `replan:${i.id}`.slice(0, 60),
            before: { dueAt: i.dueAt, allDay: false, postponedCount: i.postponedCount, createdAt: i.createdAt },
          },
        }),
      }];
    });

/** Makes room to prepare the evening before something that matters. */
const prep: Observe = (context) => {
  const matters =
    /(?<!\p{L})(phỏng vấn|thuyết trình|bảo vệ|kiểm tra cuối kỳ|đi thi|thi (?:cuối|giữa|học|đại|bằng|lái)|bay|ra mắt|ký hợp đồng|demo)(?!\p{L})/iu;
  return upcoming(context)
    .filter((i) => !i.allDay && !i.routineId && matters.test(i.title) && !/^chuẩn bị/i.test(i.title))
    .filter((i) => ![...context.plans.values()].some(({ goal }) => deadlineFrom(goal, [i], context.now) !== null))
    .filter(
      (i) =>
        !context.items.some((o) => {
          const words = normalizeTitle(o.title).split(" ").filter((w) => !/^\d+$/.test(w));
          return words.length > 2 && words[0] === "chuan" && words[1] === "bi" && titleHas(i.title, words.slice(2));
        }),
    )
    .flatMap((i) => {
      const evening = fromLocal(localDay(i.dueAt!) - 1, 20);
      if (evening <= context.now || Date.parse(i.dueAt!) - context.now.getTime() > 3 * DAY_MS) return [];
      return [{
        key: i.id,
        why: `Sắp tới có “${i.title}”. Dành tối hôm trước để chuẩn bị thì hôm đó đỡ vội.`,
        payload: make({ kind: "event", title: `chuẩn bị: ${i.title}`, dueAt: evening.toISOString() }),
      }];
    });
};

/** Lightens an overfull day by moving the newest thing in it to the next day. */
const energy: Observe = (context) => {
  const today = localDay(context.now);
  const out: Proposal[] = [];
  for (let day = today; day <= today + 3; day += 1) {
    const busy = upcoming(context).filter((i) => !i.allDay && localDay(i.dueAt!) === day);
    const tomorrow = upcoming(context).filter((i) => !i.allDay && localDay(i.dueAt!) === day + 1);
    if (busy.length < BIG_DAY || tomorrow.length >= BIG_DAY - 1) continue;
    const item = busy.filter((i) => !i.routineId).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.dueAt!.localeCompare(a.dueAt!))[0];
    if (!item) continue;
    out.push({
      key: String(day),
      why: `Ngày này có tới ${busy.length} việc hẹn giờ, hôm sau chỉ có ${tomorrow.length}. Dời bớt một việc cho dễ thở nhé?`,
      payload: make({
        kind: "change",
        title: item.title,
        dueAt: new Date(Date.parse(item.dueAt!) + DAY_MS).toISOString(),
        change: {
          op: "move", target: "item", targetId: item.id, group: `energy:${day}`,
          before: { dueAt: item.dueAt, allDay: false, postponedCount: item.postponedCount, createdAt: item.createdAt },
        },
      }),
    });
  }
  return out;
};

/** Spots a payment made once a month around the same date and offers to remember it. */
const money: Observe = ({ items, routines, now }) => {
  const covered = new Set(routines.map((r) => normalizeTitle(r.title)));
  const month = (iso: string) => localParts(iso).year * 12 + localParts(iso).month;
  const groups = new Map<string, LifeItemRow[]>();
  for (const i of items) {
    if (i.kind !== "expense" || i.status === "dropped" || !i.dueAt) continue;
    const key = normalizeTitle(i.title);
    if (key && !covered.has(key)) groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  const current = month(now.toISOString());
  return [...groups].flatMap(([key, rows]) => {
    const months = new Map(rows.map((r) => [month(r.dueAt!), r]));
    if (months.size !== rows.length || months.size < 2) return [];
    const last = Math.max(...months.keys());
    if (last < current - 1 || !months.has(last - 1)) return [];
    const recent = [months.get(last)!, months.get(last - 1)!];
    const dates = recent.map((r) => localParts(r.dueAt!).date);
    if (Math.abs(dates[0] - dates[1]) > 4) return [];
    const date = Math.min(...dates, 28);
    return [{
      key,
      why: `Hai tháng liền bạn đều chi khoản này quanh ngày ${date}. Tôi nhắc trước để khỏi trễ nhé?`,
      payload: make({ kind: "routine", title: recent[0].title, cron: `0 8 ${date} * *` }),
    }];
  });
};

const KIN = "bố|ba|mẹ|má|ông|bà|anh|chị|em|cô|chú|bác|dì|cậu";
const PERSON = new RegExp(
  `(?<!\\p{L})(?:[Vv]ới|[Gg]ọi(?: điện)?(?: cho)?|[Gg]ặp|[Tt]hăm) ((?:${KIN})(?: \\p{Lu}\\p{L}*)?|\\p{Lu}\\p{L}*(?: \\p{Lu}\\p{L}*)*)(?!\\p{L})`,
  "u",
);

/** Notices someone who used to appear regularly and has gone quiet. */
const people: Observe = (context) => {
  const nowIso = context.now.toISOString();
  const today = localDay(context.now);
  const met = new Map<string, { name: string; days: Set<number>; ahead: boolean }>();
  for (const i of context.items) {
    if (!alive(i)) continue;
    const name = PERSON.exec(i.title.normalize("NFC"))?.[1];
    if (!name) continue;
    const entry = met.get(normalizeTitle(name)) ?? { name, days: new Set<number>(), ahead: false };
    if (i.dueAt! > nowIso) entry.ahead ||= i.status === "open";
    else entry.days.add(localDay(i.dueAt!));
    met.set(normalizeTitle(name), entry);
  }
  return [...met].flatMap(([key, { name, days, ahead }]) => {
    if (ahead || days.size < 3) return [];
    const sorted = [...days].sort((a, b) => a - b);
    const usual = (sorted[sorted.length - 1] - sorted[0]) / (sorted.length - 1);
    const silent = today - sorted[sorted.length - 1];
    if (silent < Math.max(14, usual * 2)) return [];
    return [{
      key: `${key}:${sorted[sorted.length - 1]}`,
      why: `Trước đây khoảng ${Math.max(1, Math.round(usual))} ngày bạn lại gặp hoặc gọi ${name} một lần. Giờ đã ${silent} ngày rồi.`,
      payload: make({ kind: "event", title: `gọi ${name}`, dueAt: context.slot }),
    }];
  });
};

/** Rescues an idea that has been lying in the notes. */
const ideas: Observe = ({ notes, now, slot }) =>
  notes
    .filter((n) => n.status === "open" && /^(ý tưởng|muốn|thử|hay là|nên)(?!\p{L})/iu.test(n.title.normalize("NFC")))
    .filter((n) => now.getTime() - Date.parse(n.createdAt) >= 7 * DAY_MS)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((n) => ({
      key: n.id,
      why: `Bạn ghi ý này ${Math.floor((now.getTime() - Date.parse(n.createdAt)) / DAY_MS)} ngày trước mà chưa đụng tới. Thử bắt đầu một chút nhé?`,
      payload: make({ kind: "event", title: `bắt đầu: ${n.title.replace(/^ý tưởng\s*:?\s*/iu, "") || n.title}`, dueAt: slot }),
    }));

/**
 * Offers a yearly reminder a week before a birthday or anniversary. Death anniversaries
 * ("giỗ") follow the lunar calendar, so a fixed solar date would be wrong; they are left out.
 */
const family: Observe = ({ items, routines }) => {
  const covered = new Set(routines.map((r) => normalizeTitle(r.title)));
  return items
    .filter((i) => alive(i) && !i.routineId && /^(sinh nhật|k[ỷỉ] niệm)\s+\S/iu.test(i.title.normalize("NFC")))
    .flatMap((i) => {
      const { date, month } = localParts(i.dueAt!);
      const ahead = localParts(new Date(localDay(i.dueAt!) * DAY_MS - 7 * DAY_MS));
      const title = `chuẩn bị ${i.title.slice(0, 150)} (${date}/${month})`;
      if (covered.has(normalizeTitle(title))) return [];
      return [{
        key: `${normalizeTitle(i.title)}:${date}/${month}`,
        why: `Ngày này năm nào cũng có. Tôi nhắc trước một tuần mỗi năm để bạn kịp chuẩn bị nhé?`,
        payload: make({ kind: "routine", title, cron: `0 8 ${ahead.date} ${ahead.month} *` }),
      }];
    });
};

const LATE_NIGHTS = 3;

/** Sees things being finished deep in the night, several nights in a week. */
const health: Observe = ({ items, now }) => {
  const today = localDay(now);
  const nights = new Set<number>();
  for (const i of items) {
    if (i.status !== "done" || !i.doneAt) continue;
    const { hour } = localParts(i.doneAt);
    // Two in the morning still belongs to the night before.
    const night = hour >= 23 ? localDay(i.doneAt) : hour < 4 ? localDay(i.doneAt) - 1 : null;
    if (night !== null && night >= today - 7) nights.add(night);
  }
  if (nights.size < LATE_NIGHTS) return [];
  const tonight = fromLocal(today, 22);
  const bedtime = tonight > now ? tonight : fromLocal(today + 1, 22);
  return [{
    key: String(Math.floor((today + 3) / 7)),
    why: `Trong một tuần qua có ${nights.size} đêm bạn còn làm việc sau 23 giờ. Tối nay nghỉ sớm một hôm nhé?`,
    payload: make({ kind: "event", title: "nghỉ sớm", dueAt: bedtime.toISOString() }),
  }];
};

/** Days to wait before each review, counted from the previous one. */
const REVIEW_AFTER = [1, 3, 7, 16];
const STUDY = /^(?:ôn lại:|(?:học|ôn|luyện)(?=\s+\S+\s+\S)(?!\s+(?:phí|bổng|sinh|kỳ|kì)(?!\p{L})))\s+/iu;

/** Brings back what was studied just before it would be forgotten. */
const learning: Observe = ({ items, now, slot }) => {
  const topics = new Map<string, { title: string; days: Set<number>; planned: boolean }>();
  for (const i of items) {
    const title = i.title.normalize("NFC");
    if (i.kind === "expense" || i.status === "dropped" || i.routineId || !STUDY.test(title)) continue;
    const topic = title.replace(STUDY, "");
    const key = normalizeTitle(topic);
    const entry = topics.get(key) ?? { title: topic, days: new Set<number>(), planned: false };
    if (i.status === "open") entry.planned = true;
    else entry.days.add(localDay(i.doneAt ?? i.dueAt ?? i.createdAt));
    topics.set(key, entry);
  }
  return [...topics].flatMap(([key, { title, days, planned }]) => {
    const wait = REVIEW_AFTER[days.size - 1];
    if (planned || wait === undefined) return [];
    const since = localDay(now) - Math.max(...days);
    if (since < wait) return [];
    return [{
      key: `${key}:${days.size}`,
      why: `Bạn học phần này ${since} ngày trước. Ôn lần ${days.size} lúc này thì nhớ lâu hơn nhiều.`,
      payload: make({ kind: "event", title: `ôn lại: ${title}`, dueAt: slot }),
    }];
  });
};

const SPECIALISTS: Record<SpecialistId, Observe> = { replan, prep, energy, money, family, health, learning, people, ideas };
/** Tied to a date that is about to pass, so these never wait their turn. */
const URGENT = new Set<SpecialistId>(["replan", "prep", "energy"]);

export const MAX_NEW_PER_DAY = 2;
export const MAX_WAITING = 3;
export const EXPIRE_DAYS = 3;
const QUIET_AFTER = 3;
const QUIET_DAYS = 30;

/** Past proposals, any order. */
export interface TeamHistory {
  by: SpecialistId;
  key: string;
  status: "pending" | "executed" | "rejected" | "undone";
  decidedBy: "human" | "auto" | null;
  createdAt: string;
  resolvedAt: string | null;
}

/** Three refusals in a row and a specialist keeps quiet for a month. */
export function isQuiet(id: SpecialistId, history: readonly TeamHistory[], now: Date): boolean {
  const answered = history
    .filter((h) => h.by === id && h.resolvedAt && h.decidedBy === "human")
    .sort((a, b) => b.resolvedAt!.localeCompare(a.resolvedAt!))
    .slice(0, QUIET_AFTER);
  return (
    answered.length === QUIET_AFTER &&
    answered.every((h) => h.status !== "executed") &&
    now.getTime() - Date.parse(answered[0].resolvedAt!) < QUIET_DAYS * DAY_MS
  );
}

/** The coordinator: asks everyone, then lets only a few through. */
export function convene(context: Context, history: readonly TeamHistory[]): Array<Proposal & { by: SpecialistId }> {
  const today = localDay(context.now);
  const room = Math.min(
    MAX_NEW_PER_DAY - history.filter((h) => localDay(h.createdAt) === today).length,
    MAX_WAITING - history.filter((h) => h.status === "pending").length,
  );
  if (room <= 0) return [];
  const known = new Set(history.map((h) => `${h.by}:${h.key}`));
  const chosen: Array<Proposal & { by: SpecialistId }> = [];
  // After the urgent ones, whoever has been silent longest goes first; otherwise the top of the list would always win.
  const lastSpoke = (id: SpecialistId) =>
    URGENT.has(id) ? "" : history.reduce((last, h) => (h.by === id && h.createdAt > last ? h.createdAt : last), "0");
  const order = [...SPECIALIST_IDS].sort((a, b) => (lastSpoke(a) < lastSpoke(b) ? -1 : lastSpoke(a) > lastSpoke(b) ? 1 : 0));
  for (const by of order) {
    if (isQuiet(by, history, context.now)) continue;
    try {
      // One voice each, so no part of life drowns out the others.
      const first = SPECIALISTS[by](context).find(
        (p) => !known.has(`${by}:${p.key}`) && !chosen.some((c) => c.payload.dueAt !== null && c.payload.dueAt === p.payload.dueAt),
      );
      if (first) chosen.push({ ...first, by });
    } catch (err) {
      // One broken specialist must not silence the rest.
      console.error(`[autopilot] specialist ${by}:`, err instanceof Error ? err.message : String(err));
    }
  }
  return chosen.slice(0, room);
}
