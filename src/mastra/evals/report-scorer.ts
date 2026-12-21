import type { ResearchReport } from "@/mastra/schemas/research";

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

export interface ReportEvalResult {
  overallScore: number;
  verdict: EvalStatus;
  metrics: EvalMetric[];
  hallucinatedIds: string[];
  unusedCitationIds: string[];
  uncitedSections: string[];
  invalidUrls: string[];
  duplicateUrls: string[];
}

const CITATION_REF_REGEX = /\[(C\d+)\]/g;

function extractCitationIds(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(CITATION_REF_REGEX)) {
    found.push(match[1]);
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

function statusFromScore(score: number): EvalStatus {
  if (score >= 85) return "pass";
  if (score >= 60) return "warn";
  return "fail";
}

/**
 * Deterministic, zero-cost evaluation scorer for Deep Research reports.
 * Runs in milliseconds in CI and production without spending LLM tokens.
 */
export function evaluateReport(report: ResearchReport): ReportEvalResult {
  const knownIds = new Set(report.citations.map((c) => c.id));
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

  const hallucinatedIds = Array.from(hallucinatedSet);
  const unusedCitationIds = report.citations
    .map((c) => c.id)
    .filter((id) => !referencedIds.has(id));

  const seenUrls = new Set<string>();
  const duplicateUrls: string[] = [];
  const invalidUrls: string[] = [];

  for (const c of report.citations) {
    if (!isValidHttpUrl(c.url)) {
      invalidUrls.push(c.url);
    }
    if (seenUrls.has(c.url)) {
      duplicateUrls.push(c.url);
    } else {
      seenUrls.add(c.url);
    }
  }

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

  // 4) URL Hygiene (15%): valid HTTP/HTTPS URLs and zero duplicates
  const badUrlCount = invalidUrls.length + duplicateUrls.length;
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
  const structureScore = Math.round(
    (checks.filter(Boolean).length / checks.length) * 100,
  );

  const metrics: EvalMetric[] = [
    {
      id: "citation_integrity",
      label: "Citation Integrity",
      score: integrityScore,
      weight: 0.35,
      status: statusFromScore(integrityScore),
      detail:
        hallucinatedIds.length === 0
          ? "Tất cả trích dẫn [C#] đều khớp với nguồn thật."
          : `Phát hiện trích dẫn không tồn tại: ${hallucinatedIds.join(", ")}`,
    },
    {
      id: "citation_coverage",
      label: "Section Coverage",
      score: coverageScore,
      weight: 0.25,
      status: statusFromScore(coverageScore),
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
      status: statusFromScore(utilizationScore),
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
      status: statusFromScore(urlHygieneScore),
      detail:
        badUrlCount === 0
          ? "Tất cả URL hợp lệ và không trùng lặp."
          : `${invalidUrls.length} URL lỗi, ${duplicateUrls.length} URL trùng.`,
    },
    {
      id: "structure_completeness",
      label: "Completeness",
      score: structureScore,
      weight: 0.1,
      status: statusFromScore(structureScore),
      detail: `${checks.filter(Boolean).length}/${checks.length} thành phần báo cáo đầy đủ.`,
    },
  ];

  const overallScore = Math.round(
    metrics.reduce((acc, m) => acc + m.score * m.weight, 0),
  );

  // Hard gate: any hallucinated citation caps verdict at "fail" or "warn"
  const verdict: EvalStatus =
    hallucinatedIds.length > 0
      ? "fail"
      : statusFromScore(overallScore);

  return {
    overallScore,
    verdict,
    metrics,
    hallucinatedIds,
    unusedCitationIds,
    uncitedSections,
    invalidUrls,
    duplicateUrls,
  };
}
