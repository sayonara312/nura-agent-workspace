/**
 * Deterministic Vietnamese capture parser: free text in, structured intents out.
 * No LLM and no I/O, so the browser runs the same code for its live preview.
 * Anything it had to guess is reported in `reasons`, which always forces a human check.
 */
import { dayFromDate, fromLocal, localDay, localParts } from "./time";
import { MAX_AMOUNT_VND, type ActionPayload, type UncertaintyReason } from "./types";

export const MAX_CAPTURE_SEGMENTS = 20;

function foldChar(char: string): string {
  const base = char.normalize("NFD")[0].toLowerCase()[0];
  return base === "đ" ? "d" : base;
}

/** Lowercases and strips accents one UTF-16 unit at a time, keeping indices aligned with NFC input. */
export function foldVietnamese(text: string): string {
  return text.normalize("NFC").split("").map(foldChar).join("");
}

/**
 * Words that become a different word once accents are dropped ("tối"/"tôi",
 * "sáng"/"sang"). When the user types accents, the matched word must be exact.
 */
const ACCENTED: Record<string, string> = {
  sang: "sáng", trua: "trưa", chieu: "chiều", toi: "tối", dem: "đêm", mai: "mai",
  mot: "mốt", thu: "thứ", tu: "tư", nam: "năm", bay: "bảy", cu: "củ", den: "đến",
  chi: "chi", mua: "mua", tra: "trả", tieu: "tiêu", an: "ăn", uong: "uống", goi: "gọi",
  dat: "đặt", nhac: "nhắc", nop: "nộp", gui: "gửi", don: "dọn", sua: "sửa", nua: "nữa",
};

const DAY_TOKEN = "(?:thu [2-7](?!\\d)|thu (?:hai|ba|tu|nam|sau|bay)|chu nhat|cn)";
const DAY_LIST = `${DAY_TOKEN}(?:\\s*(?:,|va)\\s*(?:${DAY_TOKEN}|[2-7](?!\\d)))*`;
const PERIOD = "(sang|trua|chieu|toi|dem)";
const DEFAULT_HOUR: Record<string, number> = { sang: 8, trua: 12, chieu: 14, toi: 19, dem: 22 };
// "9h 25/12" is nine o'clock on the 25th, not 9:25.
const CLOCK = "([01]?\\d|2[0-3])(?::([0-5]\\d)|\\s?(?:h|gio)(?:\\s?([0-5]\\d|ruoi)(?!\\s?/\\s?\\d|\\s?thang))?|g([0-5]\\d))(?!\\w)";
const CLOCK_NO_GROUPS = CLOCK.replace(/\((?!\?)/g, "(?:");

const SPEND_VERBS = /\b(chi|tieu|mua|tra|an|uong|dong tien|nap|do xang|het|thanh toan)\b/;
const INCOME = /\b(nhan luong|luong ve|thu nhap|hoan tien|duoc thuong|ban duoc)\b/;
const TASK_VERBS =
  /^(mua|goi|gui|nop|lam|viet|dat|tra|don|nhac|can|phai|nho|kiem tra|sua|chuan bi|hoan thanh|thanh toan|dang ky|gia han|lien he|dua|don dep|giat|hoc|doc)\b/;
const RESEARCH = /^(nghien cuu|tim hieu|phan tich|so sanh)\s+\S/;

function weekdaysOf(text: string): number[] {
  const words: Record<string, number> = { hai: 1, ba: 2, tu: 3, nam: 4, sau: 5, bay: 6 };
  const out = new Set<number>();
  for (const m of text.matchAll(/chu nhat|cn|[2-7]|\b(?:hai|ba|tu|nam|sau|bay)\b/g)) {
    if (m[0] === "cn" || m[0] === "chu nhat") out.add(0);
    else out.add(words[m[0]] ?? Number(m[0]) - 1);
  }
  return [...out].sort();
}

class Segment {
  readonly text: string;
  readonly folded: string;
  private search: string;
  private readonly accented: boolean;
  private readonly hidden = new Set<number>();

  constructor(raw: string) {
    this.text = raw.normalize("NFC").trim();
    this.folded = foldVietnamese(this.text);
    this.search = this.folded;
    this.accented = /[\u0300-\u036f]/.test(this.text.normalize("NFD")) || /đ/i.test(this.text);
  }

  private accentsMatch(start: number, end: number): boolean {
    if (!this.accented) return true;
    for (const word of this.folded.slice(start, end).matchAll(/[a-z]+/g)) {
      const expected = ACCENTED[word[0]];
      if (!expected) continue;
      const at = start + word.index;
      if (this.text.slice(at, at + word[0].length).toLowerCase() !== expected) return false;
    }
    return true;
  }

  find(pattern: RegExp | string, accept?: (match: RegExpExecArray) => boolean) {
    const re = new RegExp(typeof pattern === "string" ? pattern : pattern.source, "g");
    for (const m of this.search.matchAll(re)) {
      if (this.accentsMatch(m.index, m.index + m[0].length) && (!accept || accept(m))) return m;
    }
    return null;
  }

  /** Finds a phrase and consumes it; `keepInTitle` only hides it from later searches. */
  take(pattern: RegExp | string, accept?: (match: RegExpExecArray) => boolean, keepInTitle = false) {
    const m = this.find(pattern, accept);
    if (!m) return null;
    const end = m.index + m[0].length;
    this.search =
      this.search.slice(0, m.index) + "|".repeat(m[0].length) + this.search.slice(end);
    if (!keepInTitle) this.hide(m);
    return m;
  }

  hide(m: RegExpExecArray) {
    for (let i = m.index; i < m.index + m[0].length; i += 1) this.hidden.add(i);
  }

  /** Folded words that no phrase has consumed. */
  remaining(): string[] {
    return this.search.match(/[a-z0-9]+/g) ?? [];
  }

  title(): string {
    let out = this.text.split("").map((c, i) => (this.hidden.has(i) ? " " : c)).join("");
    out = out.replace(/\s+/g, " ").replace(/^[\s,.:–-]+|[\s,:–-]+$/g, "");
    const lead = foldVietnamese(out).match(/^(hay )?(nhac)( (toi|minh|em|anh))?( (la|rang|viec))?\s+(?=\S)/);
    // "nhắc anh Minh gửi" is about Minh; "nhắc anh gửi" is about the user.
    const names = lead?.[4] && /^\p{Lu}/u.test(out.slice(lead[0].length));
    if (lead && !names && !/^nhạc/i.test(out)) out = out.slice(lead[0].length);
    out = out.replace(/^nhớ (?=\S+ \S)/iu, "");
    out = out.replace(/\s+(lúc|vào|luc|vao)$/i, "").trim();
    return (out || this.text).slice(0, 200);
  }
}

const isPlausible = (vnd: number) => vnd > 0 && vnd <= MAX_AMOUNT_VND;

function takeAmount(seg: Segment): { value: number; match: RegExpExecArray } | null {
  const scaled = seg.take(/\b(\d+(?:[.,]\d{1,3})?)\s?(k|nghin|ngan|trieu|tr|cu)(\d{1,3})?(?!\w)/, undefined, true);
  if (scaled) {
    const unit = /^(k|n)/.test(scaled[2]) ? 1_000 : 1_000_000;
    const tail = scaled[3] ? Number(`0.${scaled[3]}`) : 0;
    const value = Math.round((Number(scaled[1].replace(",", ".")) + tail) * unit);
    return isPlausible(value) ? { value, match: scaled } : null;
  }
  const plain =
    seg.take(/\b(\d{1,3}(?:[.,]\d{3})+)\s?(?:dong|vnd|d)?(?!\w)/, undefined, true) ??
    seg.take(/\b(\d{4,12})\s?(?:dong|vnd|d)(?!\w)/, undefined, true);
  if (!plain) return null;
  const value = Number(plain[1].replace(/[.,]/g, ""));
  return isPlausible(value) ? { value, match: plain } : null;
}

function to24h(hour: number, period: string | undefined, reasons: Set<UncertaintyReason>): number {
  if ((period === "chieu" || period === "toi" || period === "dem") && hour > 0 && hour < 12) return hour + 12;
  if (period === "dem" && hour === 12) return 24;
  if (period === "trua" && hour <= 2) return hour + 12;
  if (!period && hour >= 1 && hour <= 6) {
    reasons.add("ambiguous_hour");
    return hour + 12;
  }
  return hour;
}

export interface When {
  relative: RegExpExecArray | null;
  day: number | null;
  hour: number | null;
  minute: number;
}

/** Consumes every date and time phrase in the segment. */
function readWhen(
  seg: Segment,
  now: Date,
  reasons: Set<UncertaintyReason>,
  { recurring = false, spent = false, period }: { recurring?: boolean; spent?: boolean; period?: string } = {},
): When {
  const today = localDay(now);
  const nowParts = localParts(now);
  let saidDay: number | null = null;
  const relative = seg.take(/\b(\d{1,3}) ?(phut|tieng|gio) nua\b/);
  const clockPhrase = `(?:\\b(?:luc|vao) )?\\b${CLOCK}(?:\\s?(?:-|den)\\s?${CLOCK_NO_GROUPS})?`;
  // Second try covers "9h tôi họp", where the accent check rules out "tối".
  const clock = relative
    ? null
    : (seg.take(`${clockPhrase}\\s${PERIOD}\\b`) ?? seg.take(clockPhrase));
  if (clock?.[5]) {
    period = clock[5];
    // "20h tối nay": the clock phrase took "tối", so its other half is read here.
    const end = clock.index + clock[0].length;
    const rest = seg.take(/ (?:nay|qua(?=$| \|))(?![a-z])/, (m) => m.index === end);
    if (rest) saidDay = rest[0].trim() === "nay" ? today : today - 1;
  }

  let day = saidDay;
  if (!recurring && !relative && day === null) {
    const near = seg.take(`\\b(?:(?:${PERIOD}|ngay|hom) ?)?(mai|nay|qua|kia|mot)\\b`, (m) => {
      const word = m[2];
      const prefixed = Boolean(m[0].trim() !== word);
      if (prefixed) return !(m[0].startsWith("hom") && word === "mot") && !(m[0].startsWith("ngay") && word === "qua");
      if (word !== "mai") return false;
      // "gọi cho Mai" is a person; "mai gọi" and "Mai gọi" are tomorrow.
      return m.index === 0 || seg.text[m.index] === "m";
    });
    if (near) {
      if (near[1]) period ??= near[1];
      day = today + { mai: 1, nay: 0, qua: -1, kia: 2, mot: 2 }[near[2] as "mai"];
    }
    const later = day === null ? seg.take(/\b(\d{1,3}) (ngay|tuan) nua\b/) : null;
    if (later) day = today + Number(later[1]) * (later[2] === "tuan" ? 7 : 1);

    const numeric =
      day === null
        ? seg.take(/(?:\bngay )?\b(\d{1,2})(?:\/| thang )(\d{1,2})(?:\/(\d{4}))?(?![\d/a-z]| (?:ngay|tuan|lan|nguoi|trieu|tr|nghin|ngan|ty|k|dong)\b)/, (m) =>
            dayFromDate(m[3] ? +m[3] : 2028, +m[2], +m[1]) !== null)
        : null;
    if (numeric) {
      const [, d, m, y] = numeric;
      day = dayFromDate(y ? +y : nowParts.year, +m, +d);
      // No year given: a date already gone means next year, unless money was spent on it.
      if (!y && !spent && (day === null || day < today)) day = dayFromDate(nowParts.year + 1, +m, +d);
    }

    const weekday = day === null ? seg.take(`\\b(${DAY_TOKEN})( tuan sau| tuan nay| nay)?`) : null;
    if (weekday) {
      const target = weekdaysOf(weekday[1])[0];
      if (weekday[2] === " tuan sau") {
        const monday = today - ((nowParts.weekday + 6) % 7);
        day = monday + 7 + ((target + 6) % 7);
      } else {
        day = today + ((target - nowParts.weekday + 7) % 7);
      }
    }
    if (day === null && seg.take(/\bcuoi tuan( nay)?\b/)) day = today + ((6 - nowParts.weekday + 7) % 7);
    if (day === null && seg.take(/\btuan sau\b/)) day = today + 7;
  }
  if (!period) period = seg.take(`^[|\\s]*${PERIOD}\\b`)?.[1];

  let hour: number | null = null;
  let minute = 0;
  if (clock) {
    hour = to24h(Number(clock[1]), period, reasons);
    const min = clock[2] ?? clock[3] ?? clock[4];
    minute = min === "ruoi" ? 30 : Number(min ?? 0);
  } else if (period) {
    hour = DEFAULT_HOUR[period];
  }
  return { relative, day, hour, minute };
}

/**
 * Runs before understanding: this parser can only create things, so a sentence that
 * cancels, changes, asks, supposes or quotes would be turned into its opposite.
 */
const NOT_NEW = [
  "^(?:huỷ|hủy|hoãn|dời|lùi|dịch|xoá|xóa|thôi|ngừng|ngưng|dừng)",
  "(?:đừng|không|chưa|khỏi|nếu|bao nhiêu|khi nào|lúc nào|tại sao|vì sao)",
  "đổi .*(?:sang|thành)",
  "(?:dời|chuyển|lùi|dịch|hoãn) (?:sang|tới|đến|qua|vào|xuống|lên)",
  "^cho .+ (?:sang|xuống|lên)",
  "chừng nào|thế nào|ra sao|ai không|gì không|mấy giờ|nhiều chưa",
  "rồi(?=\\s*(?:nhé|nha|ạ|đó|đấy)?\\s*[.!]*$)",
  "(?:nói|bảo|hứa|kể|nghe) (?:là|rằng|sẽ)",
];
const notNewPattern = (sources: string[]) => new RegExp(`(?<![\\p{L}])(?:${sources.join("|")})(?![\\p{L}])|\\?\\s*$`, "iu");
const NOT_NEW_ACCENTED = notNewPattern(NOT_NEW);
const NOT_NEW_PLAIN = notNewPattern(NOT_NEW.map(foldVietnamese));

export function mayNotBeNew(raw: string): boolean {
  const text = raw.normalize("NFC").trim();
  const accented = foldVietnamese(text) !== text.toLowerCase();
  return (accented ? NOT_NEW_ACCENTED : NOT_NEW_PLAIN).test(text);
}

function parseSegment(raw: string, now: Date): ActionPayload {
  const seg = new Segment(raw);
  const reasons = new Set<UncertaintyReason>();
  const today = localDay(now);
  const nowParts = localParts(now);
  const amount = takeAmount(seg);
  const base = { title: "", dueAt: null, allDay: false, amountVnd: null, cron: null };

  // --- Recurrence -------------------------------------------------------
  let period: string | undefined;
  let days: string | null = null;
  const daily = seg.take(/\b(?:moi|hang) (ngay|sang|trua|chieu|toi|dem)\b/);
  const weekly = daily
    ? null
    : (seg.take(`\\b(?:(?:moi|hang) tuan(?: vao)? |moi )(${DAY_LIST})`) ??
      seg.take(`\\b(${DAY_LIST}) (?:moi|hang) tuan\\b`));
  const monthly =
    daily || weekly
      ? null
      : (seg.take(/\bngay (\d{1,2}) (?:moi|hang) thang\b/, (m) => +m[1] >= 1 && +m[1] <= 31) ??
        seg.take(/\b(?:moi|hang) thang(?: vao)? ngay (\d{1,2})\b/, (m) => +m[1] >= 1 && +m[1] <= 31));
  const bareWeekly = daily || weekly || monthly ? null : seg.take(/\b(?:moi|hang) tuan\b/);
  if (daily) {
    period = daily[1] === "ngay" ? undefined : daily[1];
    days = "* * *";
  } else if (weekly) {
    days = `* * ${weekdaysOf(weekly[1]).join(",")}`;
  } else if (monthly) {
    days = `${Number(monthly[1])} * *`;
  } else if (bareWeekly) {
    days = `* * ${nowParts.weekday}`;
    reasons.add("missing_day");
  }

  const { relative, day, hour, minute } = readWhen(seg, now, reasons, {
    recurring: days !== null,
    spent: amount !== null,
    period,
  });

  if (days) {
    return {
      ...base,
      kind: "routine",
      title: seg.title(),
      cron: `${minute} ${(hour ?? 8) % 24} ${days}`,
      reasons: [...reasons],
    };
  }

  // --- When -------------------------------------------------------------
  let due: Date | null = null;
  let allDay = false;
  if (relative) {
    due = new Date(now.getTime() + Number(relative[1]) * (relative[2] === "phut" ? 60_000 : 3_600_000));
  } else if (hour !== null) {
    due = fromLocal(day ?? today, hour, minute);
    if (day === null && due <= now) {
      due = fromLocal(today + 1, hour, minute);
      reasons.add("time_passed");
    }
  } else if (day !== null) {
    due = fromLocal(day, 23, 59);
    allDay = true;
  }

  // --- What -------------------------------------------------------------
  if (amount && INCOME.test(seg.folded)) {
    return { ...base, kind: "note", title: seg.text.slice(0, 200), reasons: [] };
  }
  // "trưa nay ăn hết 60k" was said in the morning, but the money is already gone.
  if (amount && due && due > now && localDay(due) === today && SPENT.test(seg.text)) due = now;
  const isFuture = due !== null && (allDay ? localDay(due) > today : due > now);
  if (amount && !isFuture) {
    seg.hide(amount.match);
    const title = seg.title().replace(/^(vừa mới|vừa|mới|đã)\s+(?=\S)/iu, "").replace(/^(chi|tiêu)\s+(?=\S)/i, "").replace(/\s+hết$/i, "");
    if (!seg.find(SPEND_VERBS)) reasons.add("amount_only");
    return {
      ...base,
      kind: "expense",
      title,
      amountVnd: amount.value,
      dueAt: (due ?? now).toISOString(),
      allDay,
      reasons: [...reasons],
    };
  }
  if (due && !isFuture && !(allDay && localDay(due) === today)) reasons.add("in_past");
  const kind = due
    ? allDay ? "task" : "event"
    : RESEARCH.test(seg.folded) ? "research"
    : TASK_VERBS.test(seg.folded) ? "task"
    : "note";
  return {
    ...base,
    kind,
    title: kind === "research" ? seg.text.slice(0, 200) : seg.title(),
    dueAt: due?.toISOString() ?? null,
    allDay,
    reasons: [...reasons],
  };
}

export function splitCapture(text: string): string[] {
  return text.split(/[;\n]+/).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
}

const SPENT = /(?<!\p{L})(?:hết|vừa|mới|đã)(?!\p{L})/iu;
const DAY_NAME = "(?:thứ (?:[2-7]|hai|ba|tư|năm|sáu|bảy)|chủ nhật)";

/** Turns a few everyday shapes into the ones the grammar below knows. */
function plain(segment: string): string {
  return segment
    .normalize("NFC")
    .replace(/(?<![\d/])(\d{1,2}) rưỡi(?= (?:sáng|trưa|chiều|tối|đêm))/giu, "$1h30")
    .replace(/(?<![\d/])(\d{1,3})p(?= nữa(?!\p{L}))/giu, "$1 phút")
    .replace(/(?:mùng|mồng) (?=\d{1,2}(?!\d))/giu, "ngày ")
    .replace(new RegExp(`(mỗi|hàng|hằng) (sáng|trưa|chiều|tối) (${DAY_NAME})(?!\\p{L})`, "giu"), "$1 $3 $2")
    .replace(new RegExp(`^cứ (?=(${DAY_NAME})?)(.+?) (?:là|thì) (.+)$`, "iu"), (_, day, time, what) =>
      /(?:\d\s?(?:h|giờ|:)|sáng|trưa|chiều|tối)/iu.test(time) || day ? (day ? `mỗi ${time} ${what}` : `${time} mỗi ngày ${what}`) : _,
    );
}

export function parseCapture(text: string, now: Date): ActionPayload[] {
  return splitCapture(text).map((segment) => {
    const payload = parseSegment(plain(segment), now);
    // Show the whole sentence: a title with words taken out could hide the "không".
    return mayNotBeNew(segment)
      ? { ...payload, title: segment.normalize("NFC").slice(0, 200), reasons: [...payload.reasons, "not_new" as const] }
      : payload;
  });
}

export interface ChangeRequest {
  op: "cancel" | "move" | "done";
  /** Words the existing title must contain. */
  words: string[];
  /** Narrows down the target when the sentence names its time. */
  at: { day: number | null; hour: number | null; minute: number };
  recurring: boolean;
  to: (When & { nextWeek: boolean }) | null;
  reasons: UncertaintyReason[];
}

const CHANGE_PATTERNS: Array<[ChangeRequest["op"], string]> = [
  ["move", "^(?:dời|chuyển|đổi|hoãn|lùi|dịch|cho)\\s+(.+)\\s+(?:sang|tới|đến|qua|thành|vào|xuống|lên)\\s+(.+)$"],
  ["move", "^(.+)\\s+(?:dời|chuyển|đổi|hoãn|lùi|dịch)\\s+(?:sang|tới|đến|qua|thành|vào|xuống|lên)\\s+(.+)$"],
  ["done", "^(?:đã\\s+)?(?:làm\\s+)?xong\\s+(.+)$"],
  ["done", "^(?:đã\\s+)?(.+)\\s+xong(?:\\s+rồi)?$"],
  ["cancel", "^(?:thôi,?\\s+)?không\\s+(.+)\\s+nữa$"],
  ["cancel", "^(?:huỷ|hủy|xoá|xóa|bỏ|thôi|ngừng|ngưng|dừng|đừng)\\s+(.+)$"],
  ["done", "^(?:đã|vừa|mới)\\s+(.+?)(?:\\s+rồi)?$"],
  ["done", "^(.+)\\s+rồi$"],
];
const FILLER = new Set("lich viec cuoc cai buoi nhac nho toi minh nua voi nhe di gio roi can phai duoc vua moi da".split(" "));

/** Reads a sentence about something that already exists. Finding that thing is the caller's job. */
export function parseChange(raw: string, now: Date): ChangeRequest | null {
  const text = raw.normalize("NFC").trim().replace(/[.!]+$/, "").replace(/ (?:nhé|nha|ạ|đó|đấy)$/iu, "");
  const folded = foldVietnamese(text);
  const accented = folded !== text.toLowerCase();
  for (const [op, source] of CHANGE_PATTERNS) {
    const m = new RegExp(accented ? source : foldVietnamese(source.replaceAll("\\s", " ")), "iu").exec(accented ? text : folded);
    if (!m) continue;
    const reasons = new Set<UncertaintyReason>();
    let to: ChangeRequest["to"] = null;
    if (op === "move") {
      const nextWeek = /^tuan sau$/.test(foldVietnamese(m[2]));
      to = { ...readWhen(new Segment(m[2]), now, reasons), nextWeek };
      if (!nextWeek && !to.relative && to.day === null && to.hour === null) continue;
    }
    const target = new Segment(m[1]);
    const recurring =
      target.take(/\b(?:moi|hang) (?:ngay|sang|trua|chieu|toi|dem|tuan|thang)\b/) !== null || /\bnua$/.test(folded);
    const { day, hour, minute } = readWhen(target, now, new Set());
    const words = target.remaining().filter((w) => !FILLER.has(w));
    if (words.length === 0 && day === null && hour === null) continue;
    return { op, words, at: { day, hour, minute }, recurring, to, reasons: [...reasons] };
  }
  return null;
}

const SAME: Record<string, string> = { gap: "hop", hen: "hop", meeting: "hop", meet: "hop", call: "goi", gui: "nop" };
const same = (word: string) => SAME[word] ?? word;

/** Whether a title contains every word; with `loose`, "gặp Lan" also finds "họp với Lan". */
export function titleHas(title: string, words: readonly string[], loose = false): boolean {
  const have = normalizeTitle(title).split(" ");
  const known = new Set(loose ? have.map(same) : have);
  return words.every((w) => known.has(loose ? same(w) : w));
}

export interface Correction {
  /** Set when the text is nothing but a time or nothing but an amount. */
  only: "time" | "amount" | null;
  when: When;
  payload: ActionPayload;
}

/** Reads what follows "à nhầm". */
export function parseCorrection(text: string, now: Date): Correction {
  const seg = new Segment(text);
  const when = readWhen(seg, now, new Set());
  const [payload] = parseCapture(text, now);
  const words = seg.remaining();
  const timed = when.relative !== null || when.day !== null || when.hour !== null;
  const money = words.length > 0 && words.every((w) => /^\d*(?:k|tr|d|dong|vnd|trieu|nghin|ngan|ruoi|ty)?\d*$/.test(w));
  return { only: timed && words.length === 0 ? "time" : payload?.amountVnd && money ? "amount" : null, when, payload };
}

/** The calendar day a sentence names, or null. */
export function readDay(text: string, now: Date): number | null {
  return readWhen(new Segment(text), now, new Set()).day;
}

/** For the live preview only: the browser cannot look up what a change refers to. */
export function previewCapture(text: string, now: Date): ActionPayload[] {
  return splitCapture(text).flatMap((segment): ActionPayload[] =>
    parseChange(segment, now) && mayNotBeNew(segment)
      ? [{ kind: "change", title: segment.slice(0, 200), dueAt: null, allDay: false, amountVnd: null, cron: null, reasons: [] }]
      : parseCapture(segment, now),
  );
}

export function normalizeTitle(title: string): string {
  return foldVietnamese(title).replace(/[^a-z0-9]+/g, " ").trim();
}
