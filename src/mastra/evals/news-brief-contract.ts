import type { ResearchReport } from "@/mastra/schemas/research";
import { isSocialHost, NEWS_SECTION, SINGLE_ITEM_SECTION } from "./single-source-label";

export interface NewsBriefCheck {
  /** False for every other report: nothing was checked and nothing may change. */
  isNewsBrief: boolean;
  missingSections: string[];
  /** Outlet names in a source column that no cited URL or title backs. */
  unknownSources: string[];
}

const BRIEF_TITLE = /daily news brief|bản tin (hằng|hàng) ngày/i;
const TOP_NEWS_HEADING = /top\s*\d+\s*tin/i;
const ACTION = /hành động (đề xuất|nên làm|hôm nay)|đề xuất hành động/i;
// The action may also be a labelled line inside another section.
const ACTION_LINE = new RegExp(`^[\\s#>*_\\-\\d.)]*(${ACTION.source})`, "im");
const CITATION = /\[\s*(c\d+(?:\s*[,;]\s*c\d+)*)\s*\]/gi;

/** Names whose domain does not contain them. */
const OUTLET_ALIASES: Record<string, string[]> = {
  ttxvn: ["vietnamplus", "vnanet", "baotintuc"],
  thongtanxavietnam: ["vietnamplus", "vnanet", "baotintuc"],
};

/** "Thời báo Tài chính" -> "thoibaotaichinh", comparable with a hostname. */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]/g, "");
}

/** Hostname, the account on a social post, plus the outlet suffix of the title ("... - VnExpress"). */
function outletKeys(citation: ResearchReport["citations"][number]): string[] {
  const keys: string[] = [];
  try {
    const url = new URL(citation.url);
    const host = url.hostname.replace(/^www\./, "");
    keys.push(fold(host));
    // facebook.com/vtv24/... is the outlet's own page, so "VTV" is backed.
    if (isSocialHost(host)) keys.push(fold(url.pathname.split("/")[1] ?? ""));
  } catch {
    // Invalid URLs are already reported by URL hygiene.
  }
  const parts = citation.title.split(/\s[-–—|]\s/);
  if (parts.length > 1) keys.push(fold(parts.at(-1) ?? ""));
  return keys.filter(Boolean);
}

function isBacked(name: string, keys: string[]): boolean {
  const folded = fold(name);
  // Nothing comparable (a count, a dash, "VN"): not an outlet claim.
  if (folded.length < 3 || /^\d+$/.test(folded)) return true;
  const variants = [
    folded,
    folded.replace(/^bao(?=.{3})/, ""),
    folded.replace(/(?<=.{3})(online|international|tiengviet|vietnamese)$/, ""),
    ...(OUTLET_ALIASES[folded] ?? []),
  ];
  // "Yahoo Tech" is tech.yahoo.com: every word in one key, in any order.
  const words = name.split(/\s+/).map(fold).filter(Boolean);
  return (
    variants.some((v) => keys.some((key) => key.includes(v))) ||
    (words.length > 1 &&
      words.every((w) => w.length >= 3) &&
      keys.some((key) => words.every((w) => key.includes(w))))
  );
}

function cells(row: string): string[] {
  return row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
}

/** Data rows of every Markdown table that has a "Nguồn" column, as that cell and the row. */
function sourceRows(body: string): Array<{ cell: string; row: string }> {
  const rows: Array<{ cell: string; row: string }> = [];
  let column = -1;
  const lines = body.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.trim().startsWith("|")) {
      column = -1;
      return;
    }
    if (/^[\s|:-]+$/.test(line)) return;
    if (/^[\s|:-]+$/.test(lines[i + 1] ?? "")) {
      column = cells(line).findIndex((c) => /nguồn/i.test(c));
      return;
    }
    const cell = column >= 0 ? cells(line)[column] : undefined;
    if (cell) rows.push({ cell, row: line });
  });
  return rows;
}

function outletNames(cell: string): string[] {
  return cell
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(CITATION, "")
    .replace(/\([^)]*\)/g, "")
    .split(/[/,;·&+]|<br\s*\/?>/i)
    .map((name) => name.replace(/[*_`]/g, "").trim())
    .filter(Boolean);
}

/**
 * Format contract of the daily news brief. A report is a brief only when its
 * title says so or it has a "Top N tin" section, so general Deep Research
 * reports are never touched.
 *
 * It checks names and structure, not meaning: a claim that the cited snippet
 * does not support is invisible here.
 */
export function checkNewsBrief(report: ResearchReport): NewsBriefCheck {
  const sections = report.sections.map((s) => ({
    heading: s.heading.normalize("NFC").trim(),
    body: s.bodyMarkdown.normalize("NFC"),
  }));
  const isNewsBrief =
    BRIEF_TITLE.test(report.title.normalize("NFC")) ||
    sections.some((s) => TOP_NEWS_HEADING.test(s.heading));
  if (!isNewsBrief) {
    return { isNewsBrief, missingSections: [], unknownSources: [] };
  }

  const rows = sections.flatMap((s) => sourceRows(s.body));
  const missingSections = [
    { name: "Bảng thống kê", present: rows.length > 0 },
    {
      name: "Tin nổi bật",
      present: sections.some(
        (s) => NEWS_SECTION.test(s.heading) || SINGLE_ITEM_SECTION.test(s.heading),
      ),
    },
    {
      name: "Hành động đề xuất",
      present: sections.some(
        (s) => (ACTION.test(s.heading) && s.body.trim()) || ACTION_LINE.test(s.body),
      ),
    },
  ]
    .filter((s) => !s.present)
    .map((s) => s.name);

  const keysById = new Map(
    report.citations.map((c) => [c.id.trim().toUpperCase(), outletKeys(c)]),
  );
  const unknownSources = new Set<string>();
  for (const { cell, row } of rows) {
    const rowIds = Array.from(row.matchAll(CITATION), (m) => m[1].split(/[,;]/))
      .flat()
      .map((id) => id.trim().toUpperCase());
    // A row is held to its own citations; an uncited row to the whole list.
    const ids = rowIds.length > 0 ? rowIds : Array.from(keysById.keys());
    const keys = ids.flatMap((id) => keysById.get(id) ?? []);
    for (const name of outletNames(cell)) {
      if (!isBacked(name, keys)) unknownSources.add(name);
    }
  }

  return { isNewsBrief, missingSections, unknownSources: Array.from(unknownSources) };
}
