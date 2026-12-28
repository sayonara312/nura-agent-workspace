/**
 * What the user asks to be remembered: facts about them, and new kinds of search they
 * teach in one sentence. Every part of Autopilot reads the same memory. Pure reading;
 * nothing is kept until the user approves it.
 */
import { foldVietnamese, normalizeTitle, parseCapture } from "./parser";
import type { ActionPayload, Memory, MissionId } from "./types";

export type Fact = Extract<Memory, { type: "fact" }>;
export type Taught = Extract<Memory, { type: "skill" }>;

const ME = "(?:tôi|mình|em|tớ)";
const ASKED = /^(?:(?:hãy|bạn|nura|agent) )*(?:ghi nhớ|nhớ)(?: (?:giúp|giùm|hộ))?(?: (?:tôi|mình|em)(?= (?:là|rằng)))?(?: (?:là|rằng)|\s*:)?\s+/iu;
const HOME = new RegExp(`^(?:${ME} (?:đang |hiện )?(?:sống |thuê nhà )?ở|nhà ${ME} (?:ở|gần))\\s+(.+)$`, "iu");
const NOT_HOME = /^(?:nhà|cơ quan|công ty|văn phòng|trường|đây|đó|lại|một mình|cùng|với|bên|trong|ngoài|đâu|chỗ)(?!\p{L})/iu;
const DIET = new RegExp(`^${ME} (?:bị |đang )?(dị ứng|kiêng|ăn chay|không (?:ăn|uống) được)(?!\\p{L})\\s*(.*)$`, "iu");
const SIZE = new RegExp(`^${ME} (?:mặc|đi|mang)\\s+(?:(áo|giày|dép|quần|váy)\\s+)?(?:size|cỡ)\\s+(\\S+)$`, "iu");
const TASTE = new RegExp(`^${ME} (?:rất |không |cực )?(?:thích|ghét|hợp)\\s+\\S`, "iu");
const TEACH =
  /^dạy(?: (?:bạn|nura|agent))?\s*:?\s*(?:khi )?(?:tôi |mình )?(?:nói |cần |muốn )*tìm\s+(.+?)\s*,?\s+thì\s+(?:kiểm tra|xem)\s+(.+?)$/iu;

const cap = (text: string, max: number) => text.replace(/^[\s,.;]+|[\s,.;]+$/gu, "").slice(0, max);

function memory(title: string, value: Memory): ActionPayload {
  return { kind: "memory", title: title.slice(0, 200), dueAt: null, allDay: false, amountVnd: null, cron: null, reasons: [], memory: value };
}

/** Teaching contains commas and may contain ";", so it is read before a message is split. */
export function parseTeaching(raw: string): ActionPayload | null {
  const m = TEACH.exec(raw.normalize("NFC").trim().replace(/\s+/g, " "));
  if (!m) return null;
  let rest = m[2];
  const place = /[,.;]?\s*(?:và )?hỏi (?:tôi )?(?:khu vực|ở đâu|chỗ nào|địa điểm)[.\s]*$/iu.exec(rest);
  if (place) rest = rest.slice(0, place.index);
  const avoid = /[,.;]\s*(?:và )?(?:loại bỏ|loại|bỏ|tránh)\s+(.+)$/iu.exec(rest);
  if (avoid) rest = rest.slice(0, avoid.index);
  const name = cap(m[1], 60);
  const check = cap(rest, 200);
  // One very short word would swallow unrelated searches.
  if (name.length < 3 || check.length < 2) return null;
  return memory(`tìm ${name}`, { type: "skill", name, check, avoid: avoid ? cap(avoid[1], 200) : "", place: place !== null });
}

export function parseFact(raw: string, now: Date): ActionPayload | null {
  const text = raw.normalize("NFC").trim().replace(/\s+/g, " ").replace(/[.!\s]+$/, "").replace(/ (?:nhé|nha|ạ)$/iu, "");
  if (/\?$|(?<!\p{L})(?:gì|đâu|nào|không)$/iu.test(text)) return null;
  const asked = ASKED.exec(text);
  const said = asked ? text.slice(asked[0].length) : text;
  // Anything with a time, a price or a repeat is a plan or an expense, not a lasting fact.
  const [plain] = parseCapture(said, now);
  if (!plain || plain.dueAt || plain.cron || plain.amountVnd) return null;
  const fact = (topic: string, value: string) => memory(said, { type: "fact", topic, value: cap(value, 120) });

  const home = HOME.exec(said);
  if (home && !NOT_HOME.test(home[1]) && home[1].split(" ").length <= 7) return fact("home", home[1]);
  const diet = DIET.exec(said);
  if (diet && (diet[2] || /chay/iu.test(diet[1]))) return fact("diet", `${diet[1].toLowerCase()} ${diet[2].replace(/^với /iu, "")}`);
  const size = SIZE.exec(said);
  if (size) return fact(`size:${(size[1] ?? "").toLowerCase()}`, `${size[1] ? `${size[1].toLowerCase()} ` : ""}size ${size[2]}`);
  if (TASTE.test(said) || (asked && / (?:là|rằng)\s+$/iu.test(asked[0]) && plain.kind === "note")) return fact("other", said);
  return null;
}

/** Newest first in, one answer per question out: a new home replaces the old one, allergies add up. */
export function current<T extends { memory: Memory }>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  return rows.filter(({ memory: m }) => {
    const key = keyOf(m);
    return !seen.has(key) && seen.add(key);
  });
}

export const keyOf = (m: Memory) =>
  m.type === "skill" ? `skill:${normalizeTitle(m.name)}` : m.topic === "home" || m.topic.startsWith("size:") ? m.topic : `${m.topic}:${m.value.toLowerCase()}`;

/**
 * Facts that change the answer to a search. Only these three topics can ever leave with it,
 * and the card shows them first; whatever else was remembered stays here.
 */
export function factsFor(id: MissionId, topic: string, facts: readonly Fact[]): string[] {
  const text = topic.toLowerCase();
  return facts
    .filter((f) => {
      if (f.topic === "diet") return id === "food" || id === "health";
      if (!f.topic.startsWith("size:") || (id !== "product" && id !== "deal")) return false;
      const garment = f.topic.slice(5);
      return garment ? text.includes(garment) : /(?<!\p{L})(?:áo|quần|váy|giày|dép)(?!\p{L})/u.test(text);
    })
    .map((f) => f.value);
}

const RECALL = /^(?:(?:bạn|nura|agent) )?(?:đang |đã |còn )?(?:nhớ|biết)(?: được)? (?:những )?(?:gì|điều gì) về (.+)$/iu;

/** "bạn nhớ gì về tôi?" lists everything; "... về wifi?" only what mentions it. */
export function recall(raw: string, all: readonly Memory[]): string | null {
  const m = RECALL.exec(raw.normalize("NFC").trim().replace(/[?.!\s]+$/, ""));
  if (!m) return null;
  const about = foldVietnamese(m[1]);
  const lines = all
    .map(describeMemory)
    .filter((line) => /^(?:toi|minh|em)$/.test(about) || foldVietnamese(line).includes(about));
  return lines.length > 0 ? lines.join("\n") : `Tôi chưa nhớ điều gì về ${m[1]}. Bạn cứ nói, ví dụ “nhớ là tôi dị ứng hải sản”.`;
}

export function describeMemory(m: Memory): string {
  if (m.type === "skill") {
    return `Tìm ${m.name}: kiểm tra ${m.check}${m.avoid ? `; loại ${m.avoid}` : ""}${m.place ? "; hỏi khu vực" : ""}`;
  }
  return m.topic === "home" ? `Bạn ở ${m.value}` : m.topic === "diet" ? `Bạn ${m.value}` : m.topic.startsWith("size:") ? `Bạn dùng ${m.value}` : m.value;
}

export const isMemory = (text: string, now: Date) => parseTeaching(text) !== null || parseFact(text, now) !== null || RECALL.test(text.trim());
