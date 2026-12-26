/**
 * A researcher's citations are model output: URLs get rewritten and dates
 * invented. This checks them against what the tools actually returned.
 */
import type { Citation, Finding } from "../schemas/research";

export interface SearchRecord {
  url: string;
  title: string;
  snippet: string;
  publishedDate?: string;
}

export interface ToolSources {
  records: SearchRecord[];
  /** Every other string a tool returned (MCP, scrape), for verbatim URL lookup. */
  text: string;
}

const RECENCY_24H =
  /(24\s*(giờ|h|tiếng)\s*(qua|gần đây|vừa qua))|((last|past)\s+24\s*(h\b|hours?))|(cũ hơn\s+24\s*(giờ|h))/i;

/** The publish window the request asks for, or undefined when it names none. */
export function detectRecencyHours(query: string): number | undefined {
  return RECENCY_24H.test(query.normalize("NFC")) ? 24 : undefined;
}

/** Reads only tool *results*: arguments are model-written and prove nothing. */
export function collectToolSources(response: unknown): ToolSources {
  const records: SearchRecord[] = [];
  const strings: string[] = [];

  const walk = (value: unknown) => {
    if (typeof value === "string") {
      strings.push(value);
      return;
    }
    if (!value || typeof value !== "object") return;
    const item = value as Record<string, unknown>;
    if (typeof item.url === "string" && typeof item.snippet === "string") {
      records.push({
        url: item.url,
        title: typeof item.title === "string" ? item.title : item.url,
        snippet: item.snippet,
        publishedDate:
          typeof item.publishedDate === "string" ? item.publishedDate : undefined,
      });
      return;
    }
    Object.values(item).forEach(walk);
  };

  const res = (response ?? {}) as {
    toolResults?: unknown[];
    steps?: Array<{ toolResults?: unknown[] }>;
  };
  const results = [
    ...(res.toolResults ?? []),
    ...(res.steps ?? []).flatMap((step) => step.toolResults ?? []),
  ];
  for (const entry of results) {
    const e = entry as { payload?: { result?: unknown }; result?: unknown };
    walk(e.payload?.result ?? e.result);
  }

  return { records, text: strings.join("\n") };
}

function parseUrl(raw: string) {
  try {
    const url = new URL(raw.trim());
    for (const key of Array.from(url.searchParams.keys())) {
      if (/^utm_|^(fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const path = url.pathname.replace(/\/+$/, "");
    return { host, path, key: `${host}${path}${url.search}` };
  } catch {
    return undefined;
  }
}

const articleId = (path: string) => path.match(/(\d{5,})(?=\D*$)/)?.[1];
const foldTitle = (title: string) =>
  title.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

/** Share of slug words two paths have in common. */
function slugOverlap(a: string, b: string): number {
  const words = (path: string) => new Set(path.split(/[^a-z0-9]+/i).filter(Boolean));
  const [x, y] = [words(a), words(b)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / Math.max(x.size, y.size, 1);
}

/** Exact URL, else the one same-host result with that title or article id. */
function findRecord(
  citation: Citation,
  records: SearchRecord[],
): SearchRecord | undefined {
  const wanted = parseUrl(citation.url);
  if (!wanted) return undefined;

  const sameHost = records.flatMap((record) => {
    const parsed = parseUrl(record.url);
    return parsed?.host === wanted.host ? [{ record, ...parsed }] : [];
  });
  const exact = sameHost.filter((r) => r.key === wanted.key);
  // The same article can come back twice; prefer the copy that has a date.
  if (exact.length) {
    return (exact.find((r) => r.record.publishedDate) ?? exact[0]).record;
  }

  const id = articleId(wanted.path);
  const similar = sameHost.filter(
    (r) =>
      foldTitle(r.record.title) === foldTitle(citation.title) ||
      (id !== undefined &&
        articleId(r.path) === id &&
        slugOverlap(r.path, wanted.path) >= 0.5),
  );
  return new Set(similar.map((r) => r.key)).size === 1 ? similar[0].record : undefined;
}

/** Bounded on the right so a truncated URL does not count as present. */
function returnedVerbatim(url: string, text: string): boolean {
  const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}(?![\\w\\-/%=&]|\\.\\w)`).test(text);
}

export interface ReconcileOptions {
  recencyHours?: number;
  now?: Date;
}

export interface ReconcileResult<T> {
  output: T;
  rewritten: number;
  unverified: number;
  stale: number;
}

/**
 * Replaces each matched citation with the tool's own url/title/snippet/date.
 * Unmatched ones survive only if a tool returned that URL verbatim and no
 * publish window applies. A finding that loses any citation is dropped whole,
 * since its claim may rest on the removed source.
 */
export function reconcileSources<
  T extends { citations: Citation[]; findings: Finding[] },
>(
  research: T,
  sources: ToolSources,
  options: ReconcileOptions = {},
): ReconcileResult<T> {
  const { recencyHours, now = new Date() } = options;
  const oldest =
    recencyHours === undefined ? undefined : now.getTime() - recencyHours * 3_600_000;
  const citations: Citation[] = [];
  let rewritten = 0;
  let unverified = 0;
  let stale = 0;

  for (const citation of research.citations) {
    const record = findRecord(citation, sources.records);
    if (record) {
      // A missing or unreadable date parses to NaN and fails the comparison.
      if (oldest !== undefined && !(Date.parse(record.publishedDate ?? "") >= oldest)) {
        stale += 1;
        continue;
      }
      if (record.url !== citation.url) rewritten += 1;
      citations.push({
        id: citation.id,
        url: record.url,
        title: record.title.slice(0, 300),
        snippet: record.snippet.slice(0, 2000),
        ...(citation.sourceType ? { sourceType: citation.sourceType } : {}),
        ...(citation.publishedAt || record.publishedDate
          ? { publishedAt: citation.publishedAt ?? record.publishedDate }
          : {}),
        publishedDate: record.publishedDate,
      });
    } else if (oldest === undefined && returnedVerbatim(citation.url, sources.text)) {
      citations.push(citation);
    } else {
      unverified += 1;
    }
  }

  const kept = new Set(citations.map((c) => c.id));
  const findings = research.findings.filter((f) =>
    f.citationIds.every((id) => kept.has(id)),
  );

  return { output: { ...research, citations, findings }, rewritten, unverified, stale };
}

/**
 * Restores the synthesizer's citations to the verified copies, keeping its ids
 * so inline `[C#]` markers still resolve.
 */
export function restoreCitations(
  fromModel: Citation[],
  verified: Citation[],
): Citation[] {
  return fromModel.flatMap((c) => {
    const match =
      verified.find((v) => v.url === c.url) ?? verified.find((v) => v.id === c.id);
    return match ? [{ ...match, id: c.id }] : [];
  });
}
