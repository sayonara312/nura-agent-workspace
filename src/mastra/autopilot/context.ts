/**
 * Short sentences that only make sense after something else was said: "dời nó sang 10h",
 * "à nhầm, 50k", "còn tuần trước?", "ừ". Pure pattern reading; finding what "nó" is
 * belongs to the service, which remembers what was last talked about.
 */
import { isMemory } from "./memory";
import { parseMission } from "./missions";
import { isGoal } from "./planner";
import type { Question } from "./questions";

export type FollowUp =
  | { type: "yes" }
  | { type: "never_mind" }
  | { type: "cancel" }
  | { type: "done" }
  | { type: "move"; to: string }
  | { type: "correct"; text: string; explicit: boolean };

const IT = "(?:nó|(?:cái|việc|cuộc|buổi|lịch|vụ)(?: họp| hẹn)? (?:đó|đấy|ấy|này|kia|vừa rồi|vừa nãy))";
const END = "(?: (?:đi|nhé|nha|luôn|giúp tôi|giùm tôi|cho tôi|ạ|rồi|hộ))*$";
const TRAILING = / (?:cơ|mới đúng|chứ|nhé|nha|đi|ạ|luôn|giúp tôi|giùm tôi|cho tôi)$/iu;
const re = (source: string) => new RegExp(source, "iu");

const YES = re(`^(?:ừ|ừm|uh|ok|oke|okay|được|đồng ý|duyệt|đúng|đúng rồi|chuẩn|làm đi)${END}`);
const NEVER_MIND = re(`^(?:thôi|không cần(?: nữa)?|khỏi)${END}`);
const CANCEL = re(`^(?:huỷ|hủy|xoá|xóa|bỏ)(?: ${IT})?${END}`);
const DONE = re(`^(?:(?:đã |vừa )?(?:làm )?xong(?: ${IT})?|${IT}(?: đã)? xong)${END}`);
const MOVE = re(`^(?:dời|chuyển|đổi|hoãn|lùi)(?: lại)?(?: ${IT})?(?: lại)? (?:sang|tới|đến|qua|thành|vào) (.+)$`);
const CORRECT = re("^(?:(?:à|ơ|ấy|ủa)[,\\s]+)?(?:nhầm(?: rồi)?|ý (?:tôi|mình|em) là|không phải|không)\\s*([,:.]?)\\s+(.+)$");

export function parseFollowUp(raw: string): FollowUp | null {
  const text = raw.normalize("NFC").trim().replace(/[.!\s]+$/, "").replace(/\s+/g, " ");
  if (YES.test(text)) return { type: "yes" };
  if (NEVER_MIND.test(text)) return { type: "never_mind" };
  if (CANCEL.test(text)) return { type: "cancel" };
  if (DONE.test(text)) return { type: "done" };
  const move = MOVE.exec(text);
  if (move) return { type: "move", to: move[1].replace(TRAILING, "") };
  const correct = CORRECT.exec(text);
  if (correct) return { type: "correct", text: correct[2].replace(TRAILING, ""), explicit: correct[1] !== "" };
  return null;
}

/** Completes "còn tuần trước?" with what the previous question was about. */
export function completeQuestion(raw: string, last: Question): string | null {
  const text = raw.normalize("NFC").trim().toLowerCase();
  const m = /^(?:(?:thế|vậy|rồi) )?còn (.+?)(?: thì sao| thì thế nào)?\s*\?*$/u.exec(text);
  if (!m) return null;
  const rest = m[1];
  if (last.type === "when") return `${rest} khi nào?`;
  if (last.type === "agenda") return `${rest} có gì?`;
  const isPeriod = /^(?:hôm|tuần|tháng) (?:nay|qua|này|trước)$/u.test(rest);
  return isPeriod
    ? `${rest} tiêu bao nhiêu${last.about ? ` cho ${last.about}` : ""}?`
    : `${last.label.toLowerCase()} tiêu bao nhiêu cho ${rest}?`;
}

/** For the live preview: the browser does not know what was said before. */
export const needsContext = (text: string) =>
  isGoal(text) ||
  parseMission(text) !== null ||
  isMemory(text, new Date()) ||
  parseFollowUp(text) !== null || /^(?:(?:thế|vậy|rồi) )?còn .+\?\s*$/iu.test(text.normalize("NFC").trim());
