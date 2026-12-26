import { loadPolicyConfig, type QualityPolicyConfig } from "@/mastra/governance/policy";
import type {
  Citation,
  CitationSourceType,
  ResearchReport,
} from "@/mastra/schemas/research";
import { isShallowOrHomepageUrl } from "@/mastra/tools/web-search";
import { checkNewsBrief } from "./news-brief-contract";
import {
  SINGLE_SOURCE_LABEL,
  checkSingleSourceLabels,
  isSocialCitation,
} from "./single-source-label";

export type EvalStatus = "pass" | "warn" | "fail";

export interface EvalMetric {
  id:
    | "citation_integrity"
    | "citation_coverage"
    | "source_utilization"
    | "url_hygiene"
    | "structure_completeness";
  label: string;
  score: number;
  weight: number;
  status: EvalStatus;
  detail: string;
}

export interface ClaimEvidenceQuote {
  id: string;
  title: string;
  url: string;
  sourceType?: CitationSourceType;
  domain?: string;
  publishedAt?: string;
  snippet: string;
}

export interface ClaimCrossCheck {
  sectionHeading: string;
  claim: string;
  citationIds: string[];
  independentDomains: string[];
  independentSourceCount: number;
  unverifiedCrossCheck: boolean;
  hasLabel: boolean;
  evidenceQuotes: ClaimEvidenceQuote[];
  /** Advisory heuristic: true when cited snippets show contradictory cues or explicit dispute terms. */
  conflictSignal: boolean;
}

export interface ReportEvalResult {
  overallScore: number;
  verdict: EvalStatus;
  metrics: EvalMetric[];
  hallucinatedIds: string[];
  duplicateCitationIds: string[];
  unusedCitationIds: string[];
  uncitedSections: string[];
  invalidUrls: string[];
  duplicateUrls: string[];
  shallowUrls: string[];
  /** Advisory: news items with one source and no cross-check label. */
  unlabeledSingleSourceItems: string[];
  /** Advisory: deterministic per-claim cross-check audit (domains with sourceType !== "social"). */
  claimCrossChecks: ClaimCrossCheck[];
  unverifiedCrossCheckCount: number;
  /** News brief only: empty for every other report. Either one blocks a PASS. */
  missingSections: string[];
  unknownSources: string[];
}

// Matches single or grouped citations: [C1], [c1], [C1, C2], [C1; C2]
const CITATION_BRACKET_REGEX = /\[((?:[cC]\d+)(?:\s*[,;]\s*[cC]\d+)*)\]/g;
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
]);

function extractCitationIds(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(CITATION_BRACKET_REGEX)) {
    const inner = match[1];
    for (const part of inner.split(/[,;]/)) {
      const normalized = part.trim().toUpperCase();
      if (normalized) found.push(normalized);
    }
  }
  return found;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function normalizeUrlForDedup(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    parsed.hash = "";
    for (const key of Array.from(parsed.searchParams.keys())) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.searchParams.sort();
    const pathname =
      parsed.pathname.length > 1 && parsed.pathname.endsWith("/")
        ? parsed.pathname.slice(0, -1)
        : parsed.pathname;
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return raw.trim();
  }
}

const UNVERIFIED_LABEL_REGEX = /\[\s*chưa kiểm chứng chéo\s*\]/i;
const CLAIM_ITEM_MARKERS = [/^#{3,6}\s/, /^(\*\*)?(tin\s*)?\d+[.):]\s/i, /^[-*+]\s/];
const CONFLICT_CUE_REGEX =
  /\b(bác bỏ|phủ nhận|mâu thuẫn|trái ngược|đính chính|chưa xác nhận|contradict\w*|refut\w*|den(?:y|ies|ied)|disput\w*|conflict\w*)\b/i;

function extractNormalizedDomain(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

function splitSectionClaims(bodyMarkdown: string): string[] {
  const normalized = bodyMarkdown.normalize("NFC");
  const lines = normalized.split(/\r?\n/);
  const marker = CLAIM_ITEM_MARKERS.find((m) =>
    lines.some((line) => m.test(line.trim())),
  );
  if (!marker) {
    return normalized
      .split(/\n\s*\n/)
      .map((block) => block.trim())
      .filter((block) => block.length > 0 && !/^[\s|:-]+$/.test(block));
  }

  const items: string[][] = [];
  for (const line of lines) {
    if (marker.test(line.trim())) items.push([line]);
    else if (items.length > 0) items[items.length - 1].push(line);
  }
  return items.map((item) => item.join("\n").trim()).filter(Boolean);
}

/**
 * Ensures any unverified claim carries `[Chưa kiểm chứng chéo]` when rendered.
 */
export function annotateUnverifiedClaim(
  text: string,
  unverifiedCrossCheck: boolean,
): string {
  const trimmed = text.trim();
  if (!unverifiedCrossCheck || UNVERIFIED_LABEL_REGEX.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed} ${SINGLE_SOURCE_LABEL}`;
}

/**
 * Deterministic per-claim cross-check audit:
 * Counts independent normalized domains whose citation has `sourceType !== "social"`
 * (falling back to social hostname detection when `sourceType` is omitted).
 * Any claim with fewer than 2 independent non-social domains gets `unverifiedCrossCheck: true`.
 */
export function evaluateClaimCrossChecks(report: ResearchReport): ClaimCrossCheck[] {
  const citationById = new Map<string, Citation>();
  for (const c of report.citations) {
    const id = c.id.trim().toUpperCase();
    if (!citationById.has(id)) {
      citationById.set(id, c);
    }
  }

  const checks: ClaimCrossCheck[] = [];
  for (const section of report.sections) {
    const heading = section.heading.normalize("NFC").trim();
    const blocks = splitSectionClaims(section.bodyMarkdown);
    for (const block of blocks) {
      const ids = Array.from(new Set(extractCitationIds(block)));
      if (ids.length === 0) continue;

      const domains = new Set<string>();
      const evidenceQuotes: ClaimEvidenceQuote[] = [];
      let conflictSignal = false;

      for (const id of ids) {
        const citation = citationById.get(id);
        if (!citation) continue;
        const domain = extractNormalizedDomain(citation.url);
        if (!isSocialCitation(citation) && domain) {
          domains.add(domain);
        }
        if (CONFLICT_CUE_REGEX.test(citation.snippet)) {
          conflictSignal = true;
        }
        evidenceQuotes.push({
          id,
          title: citation.title,
          url: citation.url,
          sourceType: citation.sourceType,
          domain,
          publishedAt: citation.publishedAt ?? citation.publishedDate,
          snippet: citation.snippet,
        });
      }

      const independentDomains = Array.from(domains);
      const claimPreview = block.split(/\r?\n/)[0].trim().slice(0, 220);
      checks.push({
        sectionHeading: heading,
        claim: claimPreview,
        citationIds: ids,
        independentDomains,
        independentSourceCount: independentDomains.length,
        unverifiedCrossCheck: independentDomains.length < 2,
        hasLabel: UNVERIFIED_LABEL_REGEX.test(block),
        evidenceQuotes,
        conflictSignal,
      });
    }
  }

  return checks;
}

function statusFromScore(
  score: number,
  quality: Pick<QualityPolicyConfig, "passScoreThreshold" | "warnScoreThreshold">,
): EvalStatus {
  if (score >= quality.passScoreThreshold) return "pass";
  if (score >= quality.warnScoreThreshold) return "warn";
  return "fail";
}

/**
 * Deterministic, zero-cost evaluation scorer for Deep Research reports.
 * Runs in milliseconds in CI and production without spending LLM tokens.
 * Thresholds come from the unified Policy Control Plane (zero magic numbers).
 */
export function evaluateReport(
  report: ResearchReport,
  qualityOverride?: Partial<QualityPolicyConfig>,
): ReportEvalResult {
  const baseQuality = loadPolicyConfig().policy.quality;
  const quality: QualityPolicyConfig = {
    ...baseQuality,
    ...qualityOverride,
    // Hard-locked invariants: callers can NEVER weaken these gates.
    maxHallucinatedCitations: 0,
    enforceStructuredOutput: true,
  };
  const knownIds = new Set<string>();
  const duplicateCitationIdSet = new Set<string>();
  for (const c of report.citations) {
    const normalizedId = c.id.trim().toUpperCase();
    if (knownIds.has(normalizedId)) {
      duplicateCitationIdSet.add(normalizedId);
    } else {
      knownIds.add(normalizedId);
    }
  }
  const duplicateCitationIds = Array.from(duplicateCitationIdSet);

  const referencedIds = new Set<string>();
  const hallucinatedSet = new Set<string>();

  const collectFromText = (text: string) => {
    for (const id of extractCitationIds(text)) {
      referencedIds.add(id);
      if (!knownIds.has(id)) {
        hallucinatedSet.add(id);
      }
    }
  };

  collectFromText(report.executiveSummary);

  const uncitedSections: string[] = [];
  for (const section of report.sections) {
    const idsInSection = extractCitationIds(section.bodyMarkdown);
    if (idsInSection.length === 0) {
      uncitedSections.push(section.heading);
    }
    collectFromText(section.bodyMarkdown);
  }

  for (const takeaway of report.keyTakeaways) {
    collectFromText(takeaway);
  }
  for (const limitation of report.limitations) {
    collectFromText(limitation);
  }

  const hallucinatedIds = Array.from(hallucinatedSet);
  const unusedCitationIds = Array.from(knownIds).filter(
    (id) => !referencedIds.has(id),
  );

  const seenUrls = new Set<string>();
  const duplicateUrls: string[] = [];
  const invalidUrls: string[] = [];
  const shallowUrls: string[] = [];
  const badUrlIndices = new Set<number>();

  report.citations.forEach((c, idx) => {
    if (!isValidHttpUrl(c.url)) {
      invalidUrls.push(c.url);
      badUrlIndices.add(idx);
    } else if (isShallowOrHomepageUrl(c.url)) {
      shallowUrls.push(c.url);
      badUrlIndices.add(idx);
    }
    const normalizedUrl = normalizeUrlForDedup(c.url);
    if (seenUrls.has(normalizedUrl)) {
      duplicateUrls.push(c.url);
      badUrlIndices.add(idx);
    } else {
      seenUrls.add(normalizedUrl);
    }
  });

  // 1) Citation Integrity (35%): penalizes any inline [C#] not backed by report.citations
  const integrityScore =
    referencedIds.size === 0
      ? report.citations.length === 0
        ? 0
        : 50
      : Math.max(
          0,
          Math.round(
            ((referencedIds.size - hallucinatedIds.length) /
              referencedIds.size) *
              100,
          ),
        );

  // 2) Citation Coverage (25%): % of report sections containing at least one citation
  const coverageScore =
    report.sections.length === 0
      ? 0
      : Math.round(
          ((report.sections.length - uncitedSections.length) /
            report.sections.length) *
            100,
        );

  // 3) Source Utilization (15%): % of listed sources actually cited inline
  const utilizationScore =
    report.citations.length === 0
      ? 0
      : Math.round(
          ((report.citations.length - unusedCitationIds.length) /
            report.citations.length) *
            100,
        );

  // 4) URL Hygiene (15%): valid HTTP/HTTPS URLs and zero normalized duplicates
  const badUrlCount = badUrlIndices.size;
  const urlHygieneScore =
    report.citations.length === 0
      ? 0
      : Math.max(
          0,
          Math.round(
            ((report.citations.length - badUrlCount) /
              report.citations.length) *
              100,
          ),
        );

  // 5) Structure Completeness (10%)
  const checks = [
    report.title.trim().length >= 5,
    report.executiveSummary.trim().length >= 40,
    report.sections.length >= 1,
    report.keyTakeaways.length >= 1,
    report.limitations.length >= 1,
  ];
  // News briefs only, so other reports keep their score.
  const brief = checkNewsBrief(report);
  if (brief.isNewsBrief) {
    checks.push(brief.missingSections.length === 0, brief.unknownSources.length === 0);
  }
  const structureScore = Math.round(
    (checks.filter(Boolean).length / checks.length) * 100,
  );

  const metrics: EvalMetric[] = [
    {
      id: "citation_integrity",
      label: "Citation Integrity",
      score: integrityScore,
      weight: 0.35,
      status: statusFromScore(integrityScore, quality),
      detail:
        hallucinatedIds.length === 0 && duplicateCitationIds.length === 0
          ? "Tất cả trích dẫn [C#] đều khớp với nguồn thật."
          : [
              hallucinatedIds.length > 0
                ? `Phát hiện trích dẫn không tồn tại: ${hallucinatedIds.join(", ")}`
                : "",
              duplicateCitationIds.length > 0
                ? `Trùng mã trích dẫn: ${duplicateCitationIds.join(", ")}`
                : "",
            ]
              .filter(Boolean)
              .join(" | "),
    },
    {
      id: "citation_coverage",
      label: "Section Coverage",
      score: coverageScore,
      weight: 0.25,
      status: statusFromScore(coverageScore, quality),
      detail:
        uncitedSections.length === 0
          ? `${report.sections.length}/${report.sections.length} mục đều có dẫn chứng.`
          : `${uncitedSections.length} mục thiếu trích dẫn: ${uncitedSections.join(", ")}`,
    },
    {
      id: "source_utilization",
      label: "Source Utilization",
      score: utilizationScore,
      weight: 0.15,
      status: statusFromScore(utilizationScore, quality),
      detail:
        unusedCitationIds.length === 0
          ? "100% nguồn thu thập được dùng trong bài."
          : `Nguồn chưa được trích dẫn inline: ${unusedCitationIds.join(", ")}`,
    },
    {
      id: "url_hygiene",
      label: "URL Hygiene",
      score: urlHygieneScore,
      weight: 0.15,
      status: statusFromScore(urlHygieneScore, quality),
      detail:
        badUrlCount === 0
          ? "Tất cả URL hợp lệ, sâu và không trùng lặp."
          : [
              invalidUrls.length > 0 ? `${invalidUrls.length} URL lỗi` : "",
              duplicateUrls.length > 0 ? `${duplicateUrls.length} URL trùng` : "",
              shallowUrls.length > 0
                ? `${shallowUrls.length} URL trang chủ/chuyên mục`
                : "",
            ]
              .filter(Boolean)
              .join(", ") + ".",
    },
    {
      id: "structure_completeness",
      label: "Completeness",
      score: structureScore,
      weight: 0.1,
      status: statusFromScore(structureScore, quality),
      detail: [
        `${checks.filter(Boolean).length}/${checks.length} thành phần báo cáo đầy đủ.`,
        brief.missingSections.length > 0
          ? `Thiếu mục bắt buộc: ${brief.missingSections.join(", ")}.`
          : "",
        brief.unknownSources.length > 0
          ? `Tên nguồn trong bảng không khớp trích dẫn: ${brief.unknownSources.join(", ")}.`
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    },
  ];

  const overallScore = Math.round(
    metrics.reduce((acc, m) => acc + m.score * m.weight, 0),
  );

  // Hard gate: any hallucinated or duplicate citation ID ALWAYS fails the report.
  let verdict: EvalStatus =
    hallucinatedIds.length > quality.maxHallucinatedCitations ||
    duplicateCitationIds.length > 0
      ? "fail"
      : statusFromScore(overallScore, quality);

  // Policy gate: coverage below `minCitationCoverage` cannot receive a PASS verdict.
  if (verdict === "pass" && coverageScore < quality.minCitationCoverage) {
    verdict = "warn";
  }

  // Quality gate: reports dominated by invalid, duplicate, or homepage/category URLs cannot PASS.
  if (verdict === "pass" && urlHygieneScore < 50) {
    verdict = "warn";
  }

  // News brief gate: the weighted score barely moves, so the verdict must.
  if (
    verdict === "pass" &&
    (brief.missingSections.length > 0 || brief.unknownSources.length > 0)
  ) {
    verdict = "warn";
  }

  const claimCrossChecks = evaluateClaimCrossChecks(report);
  const unverifiedCrossCheckCount = claimCrossChecks.filter(
    (c) => c.unverifiedCrossCheck,
  ).length;

  return {
    overallScore,
    verdict,
    metrics,
    hallucinatedIds,
    duplicateCitationIds,
    unusedCitationIds,
    uncitedSections,
    invalidUrls,
    duplicateUrls,
    shallowUrls,
    unlabeledSingleSourceItems: checkSingleSourceLabels(report).unlabeled,
    claimCrossChecks,
    unverifiedCrossCheckCount,
    missingSections: brief.missingSections,
    unknownSources: brief.unknownSources,
  };
}
