/** Questions about the user's own data: recognised by rules, answered from the rows, never guessed. */
import type { LifeItemRow } from "@/db/schema";
import { money, pad, when } from "./format";
import { foldVietnamese, readDay, titleHas } from "./parser";
import { localDay, localParts } from "./time";

export type Question =
  | { type: "spend"; from: number; to: number; label: string; words: string[]; about: string }
  | { type: "agenda"; from: number; to: number; label: string; hours: [number, number] | null; free: boolean }
  | { type: "when"; words: string[] };

const HOURS: Record<string, [number, number]> = { "sáng": [5, 11], "trưa": [11, 14], "chiều": [12, 18], "tối": [18, 24] };
const SPEND = /\b(tieu|chi|xai|ton)\b.*\b(bao nhieu|het may|nhieu (?:chua|khong|ko))\b|\bbao nhieu tien\b/;
const TOTAL = /^(tong chi|chi tieu)\b/;
const FREE = /\b(ranh|ban) (khong|ko)\b|\bco (ranh|ban)\b/;
const AGENDA = /\b(co|lam|phai lam|ban|con)( viec| lich| hen)? (gi|nhung gi)\b|^(xem )?lich (hom|ngay|mai|tuan|thu|chu)\b/;
const WHEN = /\b(khi nao|chung nao|luc nao|may gio|bao gio|ngay nao|hom nao)\b/;
const FILLER = new Set(
  ("toi minh da dang se la thi co cho vao luc het may bao nhieu tien tieu chi xai ton roi vay the nhi khi nao gio ngay hom nay qua " +
    "tong chung nhieu chua khong ko tuan thang nay truoc sau lich viec cuoc voi can phai mua cong").split(" "),
);

/** `text` keeps the accents, so "chợ" is not mistaken for "cho". */
const wordsOf = (folded: string, text: string) =>
  [...folded.replace(/\btat ca\b/g, "      ").matchAll(/[a-z0-9]+/g)]
    .filter((m) => !FILLER.has(m[0]) || text.slice(m.index, m.index + m[0].length) === "chợ")
    .map((m) => m[0]);

export function parseQuestion(raw: string, now: Date): Question | null {
  const text = raw.normalize("NFC").trim().toLowerCase();
  const folded = foldVietnamese(text);
  // Suppositions, and things to ask or look into, contain question words without asking anything here.
  if (/^(neu|nhac|hoi|nghien cuu|tim|xem|kiem tra|tra)\b/.test(folded)) return null;
  const today = localDay(now);
  const { weekday, date } = localParts(now);
  const monday = today - ((weekday + 6) % 7);
  const monthStart = today - date + 1;

  if (SPEND.test(folded) || TOTAL.test(folded)) {
    const words = wordsOf(folded, text);
    // Folding keeps indices, so the user's own accents can be quoted back.
    const about = words.map((w) => text.slice(folded.search(new RegExp(`\\b${w}\\b`))).slice(0, w.length)).join(" ");
    if (/\btuan truoc\b/.test(folded)) return { type: "spend", from: monday - 7, to: monday - 1, label: "Tuần trước", words, about };
    if (/\btuan nay\b/.test(folded)) return { type: "spend", from: monday, to: today, label: "Tuần này", words, about };
    if (/\bthang truoc\b/.test(folded)) {
      const last = monthStart - 1;
      const length = localParts(new Date(last * 86_400_000)).date;
      return { type: "spend", from: last - length + 1, to: last, label: "Tháng trước", words, about };
    }
    if (/\bhom nay\b/.test(folded)) return { type: "spend", from: today, to: today, label: "Hôm nay", words, about };
    if (/\bhom qua\b/.test(folded)) return { type: "spend", from: today - 1, to: today - 1, label: "Hôm qua", words, about };
    // Any other named period is one this cannot add up, so it says nothing rather than the wrong month.
    if (/\b(nam|quy)\b|\bthang \d/.test(folded) || readDay(text, now) !== null) return null;
    return { type: "spend", from: monthStart, to: today, label: "Tháng này", words, about };
  }

  const free = FREE.test(folded);
  if (free || AGENDA.test(folded)) {
    const period = Object.keys(HOURS).find((p) => new RegExp(`(?<!\\p{L})${p}(?!\\p{L})`, "u").test(text));
    const hours = period ? HOURS[period] : null;
    if (/\btuan nay\b/.test(folded)) return { type: "agenda", from: today, to: monday + 6, label: "Tuần này", hours, free };
    if (/^\W*tuan sau\b/.test(folded)) return { type: "agenda", from: monday + 7, to: monday + 13, label: "Tuần sau", hours, free };
    const day = readDay(text, now);
    if (day === null) return null;
    const p = localParts(new Date(day * 86_400_000));
    const name = day === today ? "Hôm nay" : day === today + 1 ? "Mai" : `Ngày ${pad(p.date)}/${pad(p.month)}`;
    return { type: "agenda", from: day, to: day, label: period ? `${name}, buổi ${period}` : name, hours, free };
  }

  if (WHEN.test(folded)) {
    const words = wordsOf(folded, text);
    return words.length > 0 ? { type: "when", words } : null;
  }
  return null;
}

/** `items` must include routine occurrences for the period asked about. */
export function answer(question: Question, items: readonly LifeItemRow[], now: Date): string {
  const fits = (item: LifeItemRow, words: string[]) => titleHas(item.title, words, true);

  if (question.type === "spend") {
    const { from, to, label, words } = question;
    const rows = items.filter((i) => {
      if (i.kind !== "expense" || !i.dueAt || !i.amountVnd) return false;
      const day = localDay(i.dueAt);
      return day >= from && day <= to && fits(i, words);
    });
    const about = words.length > 0 ? ` khớp với “${question.about}”` : "";
    if (rows.length === 0) return `${label} tôi chưa ghi khoản chi nào${about}.`;
    const total = rows.reduce((sum, i) => sum + i.amountVnd!, 0);
    const top = [...rows].sort((a, b) => b.amountVnd! - a.amountVnd!).slice(0, 3);
    return `${label} bạn đã chi ${money(total)}${about}, ${rows.length} khoản. Lớn nhất: ${top.map((i) => `${i.title} ${money(i.amountVnd!)}`).join(", ")}.`;
  }

  const open = items
    .filter((i) => i.status === "open" && (i.kind === "event" || i.kind === "task") && i.dueAt)
    .sort((a, b) => a.dueAt!.localeCompare(b.dueAt!));

  if (question.type === "when") {
    const matches = open.filter((i) => fits(i, question.words));
    const next = matches.find((i) => i.dueAt! > now.toISOString()) ?? matches.at(-1);
    if (!next) return "Tôi không thấy việc nào khớp trong lịch.";
    return `${next.title}: ${when(next.dueAt!, next.allDay, now)}${next.dueAt! <= now.toISOString() ? " (đã qua)" : ""}.`;
  }

  const { from, to, label, hours, free } = question;
  const rows = open.filter((i) => {
    const day = localDay(i.dueAt!);
    if (day < from || day > to) return false;
    if (i.allDay) return !free;
    const { hour } = localParts(i.dueAt!);
    return !hours || (hour >= hours[0] && hour < hours[1]);
  });
  if (rows.length === 0) return `${label}: lịch của bạn đang trống.`;
  const list = rows.slice(0, 10).map((i) => `${when(i.dueAt!, i.allDay, now)} ${i.title}`).join("; ");
  return `${label} có ${rows.length} việc: ${list}${rows.length > 10 ? "…" : ""}.`;
}
