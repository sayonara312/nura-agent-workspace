import type { ResearchReport } from "@/mastra/schemas/research";

export const SINGLE_SOURCE_LABEL = "[Chưa kiểm chứng chéo]";

export interface SingleSourceLabelCheck {
  /** News items found. 0 means nothing was checked, not that the report passed. */
  newsItems: number;
  singleSourceItems: number;
  labeledSingleSourceItems: number;
  /** First line of each single-source item that lacks the label. */
  unlabeled: string[];
}

export const NEWS_SECTION = /tin\s+(nổi bật|đáng chú ý)|top\s*\d+\s*tin/i;
export const SINGLE_ITEM_SECTION = /^(tin\s*(số\s*)?#?\s*\d+|\d+[.)]\s)/i;
const LABEL = /\[\s*chưa kiểm chứng chéo\s*\]/i;
const CITATION = /\[\s*(c\d+(?:\s*[,;]\s*c\d+)*)\s*\]/gi;
// Tried in order: the first marker present in a section delimits its items.
const ITEM_MARKERS = [/^#{3,6}\s/, /^(\*\*)?(tin\s*)?\d+[.):]\s/i, /^[-*+]\s/];

function splitItems(body: string): string[] {
  const lines = body.split(/\r?\n/);
  const marker = ITEM_MARKERS.find((m) => lines.some((line) => m.test(line)));
  if (!marker) return body.split(/\n\s*\n/).filter((block) => block.trim());

  const items: string[][] = [];
  for (const line of lines) {
    if (marker.test(line)) items.push([line]);
    else items.at(-1)?.push(line);
  }
  return items.map((item) => item.join("\n"));
}

const SOCIAL_HOST =
  /(^|\.)(facebook\.com|fb\.watch|tiktok\.com|instagram\.com|threads\.(net|com)|x\.com|twitter\.com|reddit\.com|youtube\.com|youtu\.be)$/;

export function isSocialHost(host: string): boolean {
  return SOCIAL_HOST.test(host);
}

export function isSocialCitation(citation: {
  url: string;
  sourceType?: "news" | "official" | "social";
}): boolean {
  if (citation.sourceType === "social") return true;
  if (citation.sourceType === "news" || citation.sourceType === "official") {
    return false;
  }
  const host = hostOf(citation.url);
  return host ? isSocialHost(host) : false;
}

/**
 * Two citations from one host are one source, not independent confirmation.
 * Social posts count as none: reposts of one rumour look like several sources.
 */
function countSources(
  item: string,
  citationById: Map<string, { host: string; isSocial: boolean }>,
): number {
  const sources = new Set<string>();
  for (const match of item.matchAll(CITATION)) {
    for (const part of match[1].split(/[,;]/)) {
      const id = part.trim().toUpperCase();
      const entry = citationById.get(id);
      if (entry) {
        if (!entry.isSocial) sources.add(entry.host);
      } else if (!isSocialHost(id)) {
        sources.add(id);
      }
    }
  }
  return sources.size;
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** Text of every news item (NFC), in report order. */
export function extractNewsItems(report: ResearchReport): string[] {
  const items: string[] = [];
  for (const section of report.sections) {
    const heading = section.heading.normalize("NFC").trim();
    const body = section.bodyMarkdown.normalize("NFC");
    if (SINGLE_ITEM_SECTION.test(heading)) items.push(`${heading}\n${body}`);
    else if (NEWS_SECTION.test(heading)) items.push(...splitItems(body));
  }
  return items;
}

/**
 * Advisory check: every news item backed by fewer than two independent sources
 * must carry `[Chưa kiểm chứng chéo]`. Looks only at news sections, so reports
 * without one (general Deep Research) are never flagged.
 */
export function checkSingleSourceLabels(
  report: ResearchReport,
): SingleSourceLabelCheck {
  const citationById = new Map<string, { host: string; isSocial: boolean }>();
  for (const c of report.citations) {
    const host = hostOf(c.url);
    if (host) {
      citationById.set(c.id.trim().toUpperCase(), {
        host,
        isSocial: isSocialCitation(c),
      });
    }
  }

  const items = extractNewsItems(report);
  const single = items.filter((item) => countSources(item, citationById) < 2);
  const unlabeled = single
    .filter((item) => !LABEL.test(item))
    .map((item) => item.trim().split("\n")[0].slice(0, 160));

  return {
    newsItems: items.length,
    singleSourceItems: single.length,
    labeledSingleSourceItems: single.length - unlabeled.length,
    unlabeled,
  };
}
