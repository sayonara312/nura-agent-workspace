/**
 * The user's own way of saying things. When a sentence was not understood and the user
 * then says it plainly, the pair becomes a template: "bữa {x} huỷ giùm mình" means
 * "huỷ {x}". It works for any other item afterwards, without a model.
 */
import { foldVietnamese, parseCorrection } from "./parser";

export interface Phrase {
  pattern: string;
  meaning: string;
}

const clean = (text: string) =>
  text.normalize("NFC").trim().replace(/\s+/g, " ").replace(/[.!?\s]+$/, "").replace(/(?: (?:nhé|nha|ạ|đi|đó|đấy))+$/iu, "");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces one whole-word occurrence, ignoring accents and case. */
function slot(text: string, part: string, name: string): string | null {
  const m = new RegExp(`(?<![a-z0-9])${escape(foldVietnamese(part))}(?![a-z0-9])`).exec(foldVietnamese(text));
  return m ? text.slice(0, m.index) + name + text.slice(m.index + part.length) : null;
}

/** Null when the two sentences have no reusable shape in common. */
export function learnPhrase(unclear: string, plain: string, title: string, isMove: boolean, now: Date): Phrase | null {
  const name = clean(title);
  if (/[{}]/.test(unclear + plain)) return null;
  let pattern = slot(clean(unclear), name, "{x}");
  let meaning = slot(clean(plain), name, "{x}");
  if (!pattern || !meaning) return null;
  if (isMove) {
    // The new time has to be in both, or the template would repeat today's time forever.
    const words = clean(plain).split(" ");
    const time = words
      .map((_, i) => words.slice(i).join(" "))
      .find((tail) => parseCorrection(tail, now).only === "time" && slot(pattern!, tail, "{t}") !== null);
    if (!time) return null;
    pattern = slot(pattern, time, "{t}");
    meaning = slot(meaning, time, "{t}");
    if (!pattern || !meaning) return null;
  }
  pattern = pattern.toLowerCase();
  // Without words of its own the template would match everything.
  const own = foldVietnamese(pattern).replace(/\{[xt]\}/g, " ").match(/[a-z]{2,}/g);
  if (!own || foldVietnamese(pattern) === foldVietnamese(meaning) || pattern.length > 200 || meaning.length > 200) return null;
  return { pattern, meaning };
}

/** The plain sentence, or null when the template does not fit. */
export function applyPhrase({ pattern, meaning }: Phrase, text: string, now: Date): string | null {
  const said = clean(text);
  const source = foldVietnamese(pattern).split(/(\{[xt]\})/).map((p) => (p === "{x}" ? "(?<x>.+?)" : p === "{t}" ? "(?<t>.+?)" : escape(p))).join("");
  const m = new RegExp(`^${source}$`, "d").exec(foldVietnamese(said));
  const at = m?.indices?.groups;
  if (!at?.x) return null;
  const time = at.t ? said.slice(...at.t) : "";
  if (at.t && parseCorrection(time, now).only !== "time") return null;
  return meaning.replace("{x}", () => said.slice(...at.x)).replace("{t}", () => time);
}
