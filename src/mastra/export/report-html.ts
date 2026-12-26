import { createHash } from "node:crypto";
import {
  annotateUnverifiedClaim,
  evaluateReport,
  type ClaimCrossCheck,
  type ReportEvalResult,
} from "@/mastra/evals/report-scorer";
import { SINGLE_SOURCE_LABEL } from "@/mastra/evals/single-source-label";
import type { Citation, ResearchReport } from "@/mastra/schemas/research";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeJsonForScript(json: string): string {
  return json
    .replaceAll("</script", "<\\/script")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function safeHref(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function safeDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "unknown";
  }
}

function sourceTypeLabel(sourceType?: Citation["sourceType"]): string {
  if (sourceType === "official") return "official";
  if (sourceType === "news") return "news";
  if (sourceType === "social") return "social";
  return "unclassified";
}

function formatInlineMarkdown(
  rawText: string,
  knownCitationIds: Set<string>,
): string {
  // Escape HTML first so raw tags/attributes can never become executable markup.
  let out = escapeHtml(rawText);

  // Markdown links [label](url) -> allow only http:/https:
  out = out.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_match, label: string, rawUrl: string) => {
      const unescapedUrl = rawUrl.replaceAll("&amp;", "&");
      const href = safeHref(unescapedUrl);
      if (!href) return label;
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
  );

  // Inline code
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Bold & italic
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");

  // Interactive citation buttons [C1], [c1, C2], [C1; C2]
  out = out.replace(
    /\[((?:[cC]\d+)(?:\s*[,;]\s*[cC]\d+)*)\]/g,
    (_match, inner: string) => {
      const parts = inner
        .split(/[,;]/)
        .map((p) => p.trim().toUpperCase())
        .filter(Boolean);
      const rendered = parts.map((id) => {
        const known = knownCitationIds.has(id);
        const cls = known ? "cite-btn" : "cite-btn cite-btn-unknown";
        return `<button type="button" class="${cls}" data-cite-id="${escapeHtml(id)}" aria-label="Xem nguồn ${escapeHtml(id)}">[${escapeHtml(id)}]</button>`;
      });
      return `<span class="cite-group">${rendered.join("")}</span>`;
    },
  );

  return out;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderSafeMarkdown(
  markdown: string,
  knownCitationIds: Set<string>,
): string {
  const lines = markdown.normalize("NFC").split(/\r?\n/);
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Sub-headings
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(5, Math.max(4, headingMatch[1].length + 1));
      blocks.push(
        `<h${level} class="md-h">${formatInlineMarkdown(headingMatch[2], knownCitationIds)}</h${level}>`,
      );
      i += 1;
      continue;
    }

    // Markdown table
    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^[\s|:-]+$/.test(lines[i + 1].trim())
    ) {
      const headerCells = splitTableRow(trimmed);
      i += 2;
      const bodyRows: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const rowCells = splitTableRow(lines[i]);
        bodyRows.push(
          `<tr>${rowCells.map((c) => `<td>${formatInlineMarkdown(c, knownCitationIds)}</td>`).join("")}</tr>`,
        );
        i += 1;
      }
      blocks.push(
        `<div class="table-wrap"><table class="md-table"><thead><tr>${headerCells.map((c) => `<th>${formatInlineMarkdown(c, knownCitationIds)}</th>`).join("")}</tr></thead><tbody>${bodyRows.join("")}</tbody></table></div>`,
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        const content = lines[i].trim().replace(/^[-*+]\s+/, "");
        items.push(`<li>${formatInlineMarkdown(content, knownCitationIds)}</li>`);
        i += 1;
      }
      blocks.push(`<ul class="md-list">${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        const content = lines[i].trim().replace(/^\d+[.)]\s+/, "");
        items.push(`<li>${formatInlineMarkdown(content, knownCitationIds)}</li>`);
        i += 1;
      }
      blocks.push(`<ol class="md-list">${items.join("")}</ol>`);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        `<blockquote class="md-quote">${formatInlineMarkdown(quoteLines.join(" "), knownCitationIds)}</blockquote>`,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\|)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      `<p class="md-p">${formatInlineMarkdown(paraLines.join(" "), knownCitationIds)}</p>`,
    );
  }

  return blocks.join("\n");
}

function renderThumbnailSvg(
  overallScore: number,
  verifiedCount: number,
  unverifiedCount: number,
  verdict: ReportEvalResult["verdict"],
): string {
  const clampedScore = Math.max(0, Math.min(100, Math.round(overallScore)));
  const total = Math.max(1, verifiedCount + unverifiedCount);
  const verifiedPct = Math.round((verifiedCount / total) * 100);
  const circumference = 2 * Math.PI * 30;
  const dashOffset = circumference - (clampedScore / 100) * circumference;
  const accentVar =
    verdict === "pass"
      ? "var(--status-pass)"
      : verdict === "warn"
        ? "var(--status-warn)"
        : "var(--status-fail)";

  return `<svg class="thumb-svg" viewBox="0 0 220 96" role="img" aria-label="Tóm tắt kiểm chứng báo cáo" xmlns="http://www.w3.org/2000/svg">
  <rect x="1" y="1" width="218" height="94" rx="14" fill="var(--surface-muted)" stroke="var(--border)" />
  <circle cx="48" cy="48" r="30" fill="none" stroke="var(--border)" stroke-width="7" />
  <circle cx="48" cy="48" r="30" fill="none" stroke="${accentVar}" stroke-width="7" stroke-linecap="round"
    stroke-dasharray="${circumference.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"
    transform="rotate(-90 48 48)" />
  <text x="48" y="47" text-anchor="middle" font-size="17" font-weight="700" fill="var(--text-primary)" class="tabular">${clampedScore}</text>
  <text x="48" y="61" text-anchor="middle" font-size="8.5" fill="var(--text-muted)">/100</text>
  <text x="94" y="30" font-size="10" font-weight="600" fill="var(--text-secondary)">Cross-check Coverage</text>
  <rect x="94" y="40" width="108" height="10" rx="5" fill="var(--status-warn-soft)" />
  <rect x="94" y="40" width="${Math.round((verifiedPct / 100) * 108)}" height="10" rx="5" fill="var(--status-pass)" />
  <text x="94" y="66" font-size="9.5" fill="var(--text-primary)" class="tabular">${verifiedCount} đã kiểm chứng</text>
  <text x="94" y="79" font-size="9.5" fill="var(--status-warn-text)" class="tabular">${unverifiedCount} chưa kiểm chứng</text>
</svg>`;
}

function sourceTypesForCheck(check: ClaimCrossCheck): string[] {
  const types = new Set<string>();
  for (const q of check.evidenceQuotes) {
    types.add(sourceTypeLabel(q.sourceType));
  }
  return Array.from(types);
}

function renderMatrixRow(check: ClaimCrossCheck, knownCitationIds: Set<string>): string {
  const statusKey = check.unverifiedCrossCheck ? "unverified" : "verified";
  const sourceTypes = sourceTypesForCheck(check);
  const displayClaim = annotateUnverifiedClaim(
    check.claim,
    check.unverifiedCrossCheck,
  );
  const searchText = [
    check.sectionHeading,
    displayClaim,
    check.independentDomains.join(" "),
    sourceTypes.join(" "),
    check.evidenceQuotes.map((q) => `${q.id} ${q.title} ${q.snippet}`).join(" "),
  ]
    .join(" ")
    .toLowerCase();

  const statusBadge = check.unverifiedCrossCheck
    ? `<span class="badge badge-warn">${escapeHtml(SINGLE_SOURCE_LABEL)}</span>`
    : `<span class="badge badge-pass">Đã kiểm chứng chéo</span>`;
  const conflictBadge = check.conflictSignal
    ? ` <span class="badge badge-conflict">Mâu thuẫn</span>`
    : "";

  const citeButtons = check.citationIds
    .map((id) => {
      const normalized = id.trim().toUpperCase();
      const cls = knownCitationIds.has(normalized)
        ? "cite-btn"
        : "cite-btn cite-btn-unknown";
      return `<button type="button" class="${cls}" data-cite-id="${escapeHtml(normalized)}" aria-label="Xem nguồn ${escapeHtml(normalized)}">[${escapeHtml(normalized)}]</button>`;
    })
    .join(" ");

  const firstQuote = check.evidenceQuotes[0]?.snippet ?? "";
  const typeTags = sourceTypes
    .map(
      (t) =>
        `<span class="source-type source-type-${escapeHtml(t)}">${escapeHtml(t)}</span>`,
    )
    .join(" ");

  return `<tr class="matrix-row" data-verification="${statusKey}" data-source-types="${escapeHtml(sourceTypes.join(" "))}" data-search="${escapeHtml(searchText)}">
    <td class="matrix-claim">
      <div class="matrix-section">${escapeHtml(check.sectionHeading)}</div>
      <div>${formatInlineMarkdown(displayClaim, knownCitationIds)}</div>
    </td>
    <td class="tabular">
      <strong>${check.independentSourceCount}</strong>
      <div class="matrix-domains">${escapeHtml(check.independentDomains.join(", ") || "—")}</div>
    </td>
    <td><div class="type-stack">${typeTags || "—"}</div></td>
    <td>${statusBadge}${conflictBadge}</td>
    <td class="matrix-evidence">
      <div class="cite-group">${citeButtons}</div>
      ${firstQuote ? `<div class="matrix-snippet">${escapeHtml(firstQuote.slice(0, 140))}${firstQuote.length > 140 ? "…" : ""}</div>` : ""}
    </td>
  </tr>`;
}

function renderClaimCard(check: ClaimCrossCheck, knownCitationIds: Set<string>): string {
  const statusKey = check.unverifiedCrossCheck ? "unverified" : "verified";
  const sourceTypes = sourceTypesForCheck(check);
  const displayClaim = annotateUnverifiedClaim(
    check.claim,
    check.unverifiedCrossCheck,
  );
  const searchText = [
    check.sectionHeading,
    displayClaim,
    check.independentDomains.join(" "),
    sourceTypes.join(" "),
    check.evidenceQuotes.map((q) => `${q.id} ${q.title} ${q.snippet}`).join(" "),
  ]
    .join(" ")
    .toLowerCase();

  const badgeHtml = check.unverifiedCrossCheck
    ? `<span class="badge badge-warn">${escapeHtml(SINGLE_SOURCE_LABEL)}</span>`
    : `<span class="badge badge-pass">Đã kiểm chứng chéo</span>`;
  const conflictHtml = check.conflictSignal
    ? `<span class="badge badge-conflict">Cần rà soát mâu thuẫn</span>`
    : "";

  const quotesHtml = check.evidenceQuotes
    .map((q) => {
      const href = safeHref(q.url);
      const titleHtml = href
        ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(q.title)}</a>`
        : `<span>${escapeHtml(q.title)}</span>`;
      const metaParts = [
        q.sourceType ? sourceTypeLabel(q.sourceType) : "auto",
        q.domain ?? safeDomain(q.url),
        q.publishedAt ?? "",
      ].filter(Boolean);
      return `<div class="quote-item">
        <div class="quote-head">
          <button type="button" class="cite-btn" data-cite-id="${escapeHtml(q.id)}">[${escapeHtml(q.id)}]</button>
          <span class="quote-title">${titleHtml}</span>
          <span class="quote-meta tabular">${escapeHtml(metaParts.join(" · "))}</span>
        </div>
        <blockquote class="quote-snippet">${escapeHtml(q.snippet)}</blockquote>
      </div>`;
    })
    .join("");

  return `<article class="claim-card" data-verification="${statusKey}" data-source-types="${escapeHtml(sourceTypes.join(" "))}" data-search="${escapeHtml(searchText)}">
    <div class="claim-top">
      <div class="claim-badges">${badgeHtml}${conflictHtml}</div>
      <span class="claim-count tabular">${check.independentSourceCount} domain độc lập</span>
    </div>
    <p class="claim-section">${escapeHtml(check.sectionHeading)}</p>
    <p class="claim-text">${formatInlineMarkdown(displayClaim, knownCitationIds)}</p>
    <details class="quote-drawer">
      <summary>Xem trích đoạn gốc (${check.evidenceQuotes.length})</summary>
      <div class="quote-list">${quotesHtml}</div>
    </details>
  </article>`;
}

function renderCitationRow(citation: Citation): string {
  const id = citation.id.trim().toUpperCase();
  const href = safeHref(citation.url);
  const domain = safeDomain(citation.url);
  const typeTag = sourceTypeLabel(citation.sourceType);
  const dateText = citation.publishedAt ?? citation.publishedDate ?? "—";
  const linkHtml = href
    ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(citation.title)}</a>`
    : `<span>${escapeHtml(citation.title)}</span>`;

  return `<li class="source-item" id="source-${escapeHtml(id)}">
    <div class="source-head">
      <span class="cite-id">[${escapeHtml(id)}]</span>
      <span class="source-title">${linkHtml}</span>
      <span class="source-type source-type-${escapeHtml(typeTag)}">${escapeHtml(typeTag)}</span>
    </div>
    <div class="source-meta tabular">
      <span>${escapeHtml(domain)}</span>
      <span>•</span>
      <span>${escapeHtml(dateText)}</span>
    </div>
    <p class="source-snippet">${escapeHtml(citation.snippet)}</p>
  </li>`;
}

/**
 * Generates a self-contained, offline-ready Research Artifact HTML with:
 * - Safe Markdown rendering with interactive `[C#]` citation buttons + slide-over source drawer
 * - Interactive Evidence Matrix (filter by verification status, sourceType, and keyword)
 * - 3-state color tokens (light / dark / system) & inline SVG thumbnail
 * - Embedded immutable JSON evidence bundle with SHA-256 integrity hash
 * - Client-side Markdown/JSON download buttons and clean `@media print` PDF layout
 */
export function renderReportHtml(
  report: ResearchReport,
  evalOverride?: ReportEvalResult,
): string {
  const evalResult = evalOverride ?? evaluateReport(report);
  const checks = evalResult.claimCrossChecks;
  const unverifiedCount = checks.filter((c) => c.unverifiedCrossCheck).length;
  const verifiedCount = checks.length - unverifiedCount;
  const generatedAt = new Date().toISOString().slice(0, 19).replace("T", " ") + " UTC";

  const knownCitationIds = new Set(
    report.citations.map((c) => c.id.trim().toUpperCase()),
  );

  // Immutable evidence bundle embedded in the artifact + SHA-256 fingerprint
  const canonicalBundle = {
    schemaVersion: 1,
    report,
    evaluation: {
      overallScore: evalResult.overallScore,
      verdict: evalResult.verdict,
      unverifiedCrossCheckCount: evalResult.unverifiedCrossCheckCount,
      hallucinatedIds: evalResult.hallucinatedIds,
      duplicateCitationIds: evalResult.duplicateCitationIds,
      claimCrossChecks: evalResult.claimCrossChecks,
    },
  };
  const bundleJson = JSON.stringify(canonicalBundle);
  const sha256 = createHash("sha256").update(bundleJson, "utf8").digest("hex");
  const shortHash = sha256.slice(0, 12);

  const thumbnailSvg = renderThumbnailSvg(
    evalResult.overallScore,
    verifiedCount,
    unverifiedCount,
    evalResult.verdict,
  );

  const metricsHtml = evalResult.metrics
    .map(
      (m) => `<div class="metric-row">
        <span class="metric-label">${escapeHtml(m.label)}</span>
        <span class="metric-score tabular status-text-${m.status}">${m.score}/100</span>
      </div>`,
    )
    .join("");

  const matrixRowsHtml =
    checks.length > 0
      ? checks.map((c) => renderMatrixRow(c, knownCitationIds)).join("\n")
      : `<tr><td colspan="5" class="empty-note">Không phát hiện claim nào có trích dẫn [C#].</td></tr>`;

  const claimsHtml =
    checks.length > 0
      ? checks.map((c) => renderClaimCard(c, knownCitationIds)).join("\n")
      : `<p class="empty-note">Không phát hiện claim nào có trích dẫn [C#] trong các mục báo cáo.</p>`;

  const sectionsHtml = report.sections
    .map(
      (section) => `<section class="report-section">
        <h3>${escapeHtml(section.heading)}</h3>
        <div class="section-body">${renderSafeMarkdown(section.bodyMarkdown, knownCitationIds)}</div>
      </section>`,
    )
    .join("\n");

  const takeawaysHtml = report.keyTakeaways
    .map((item) => `<li>${formatInlineMarkdown(item, knownCitationIds)}</li>`)
    .join("");

  const limitationsHtml =
    report.limitations.length > 0
      ? report.limitations
          .map((item) => `<li>${formatInlineMarkdown(item, knownCitationIds)}</li>`)
          .join("")
      : `<li>Không ghi nhận giới hạn bổ sung.</li>`;

  const citationsHtml = report.citations.map(renderCitationRow).join("\n");

  const citationsLookup = Object.fromEntries(
    report.citations.map((c) => {
      const id = c.id.trim().toUpperCase();
      return [
        id,
        {
          id,
          title: c.title,
          url: safeHref(c.url),
          domain: safeDomain(c.url),
          sourceType: sourceTypeLabel(c.sourceType),
          publishedAt: c.publishedAt ?? c.publishedDate ?? "",
          snippet: c.snippet,
        },
      ];
    }),
  );

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none';" />
  <title>${escapeHtml(report.title)}</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f6f7f9;
      --surface: #ffffff;
      --surface-muted: #f0f2f6;
      --border: #dde2ea;
      --text-primary: #111827;
      --text-secondary: #374151;
      --text-muted: #6b7280;
      --accent: #2563eb;
      --accent-soft: #dbeafe;
      --status-pass: #16a34a;
      --status-pass-soft: #dcfce7;
      --status-pass-text: #166534;
      --status-warn: #d97706;
      --status-warn-soft: #fef3c7;
      --status-warn-text: #92400e;
      --status-fail: #dc2626;
      --status-fail-soft: #fee2e2;
      --status-fail-text: #991b1b;
      --shadow: 0 1px 2px rgba(15, 23, 42, 0.06), 0 4px 16px rgba(15, 23, 42, 0.04);
    }

    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        color-scheme: dark;
        --bg: #0b0f17;
        --surface: #131a26;
        --surface-muted: #1b2434;
        --border: #2a3446;
        --text-primary: #f3f4f6;
        --text-secondary: #d1d5db;
        --text-muted: #9ca3af;
        --accent: #60a5fa;
        --accent-soft: #1e3a5f;
        --status-pass: #22c55e;
        --status-pass-soft: #143622;
        --status-pass-text: #86efac;
        --status-warn: #f59e0b;
        --status-warn-soft: #3b2a10;
        --status-warn-text: #fcd34d;
        --status-fail: #ef4444;
        --status-fail-soft: #3f1818;
        --status-fail-text: #fca5a5;
        --shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
      }
    }

    :root[data-theme="dark"] {
      color-scheme: dark;
      --bg: #0b0f17;
      --surface: #131a26;
      --surface-muted: #1b2434;
      --border: #2a3446;
      --text-primary: #f3f4f6;
      --text-secondary: #d1d5db;
      --text-muted: #9ca3af;
      --accent: #60a5fa;
      --accent-soft: #1e3a5f;
      --status-pass: #22c55e;
      --status-pass-soft: #143622;
      --status-pass-text: #86efac;
      --status-warn: #f59e0b;
      --status-warn-soft: #3b2a10;
      --status-warn-text: #fcd34d;
      --status-fail: #ef4444;
      --status-fail-soft: #3f1818;
      --status-fail-text: #fca5a5;
      --shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
    }

    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text-primary);
      line-height: 1.55;
      padding-block: 24px 48px;
      padding-inline: max(16px, env(safe-area-inset-left, 0px));
    }
    .container {
      max-width: 1080px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }
    .tabular { font-variant-numeric: tabular-nums; }
    .hero {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 20px;
      box-shadow: var(--shadow);
      display: grid;
      grid-template-columns: minmax(0, 1fr) 220px;
      gap: 20px;
      align-items: center;
    }
    @media (max-width: 760px) {
      .hero { grid-template-columns: minmax(0, 1fr); }
      .thumb-svg { width: 100%; max-width: 280px; }
    }
    .hero-main { min-width: 0; }
    .eyebrow {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--text-muted);
      margin-bottom: 8px;
    }
    .hash-pill {
      font-family: ui-monospace, SFMono-Regular, monospace;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 6px;
      background: var(--surface-muted);
      border: 1px solid var(--border);
      color: var(--text-secondary);
    }
    h1 { margin: 0 0 10px; font-size: clamp(20px, 3vw, 26px); line-height: 1.25; word-break: break-word; }
    h2 { margin: 0 0 12px; font-size: 17px; }
    h3 { margin: 0 0 10px; font-size: 15.5px; }
    .md-h { margin: 14px 0 6px; font-size: 14.5px; color: var(--text-primary); }
    .md-p { margin: 0 0 10px; }
    .md-p:last-child { margin-bottom: 0; }
    .md-list { margin: 6px 0 10px; padding-left: 20px; }
    .md-list li { margin-bottom: 4px; }
    .md-quote {
      margin: 8px 0 10px;
      padding: 8px 12px;
      border-left: 3px solid var(--accent);
      background: var(--surface-muted);
      border-radius: 0 8px 8px 0;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, monospace;
      font-size: 0.9em;
      padding: 1px 5px;
      border-radius: 5px;
      background: var(--surface-muted);
      border: 1px solid var(--border);
    }
    .summary { margin: 0; color: var(--text-secondary); font-size: 14.5px; }
    .thumb-svg { display: block; width: 220px; height: 96px; flex-shrink: 0; }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 14px;
    }
    .btn-row { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; align-items: center; }
    button.pill {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--surface-muted);
      color: var(--text-secondary);
      border-radius: 999px;
      padding: 6px 12px;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
    }
    button.pill[aria-pressed="true"] {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--text-primary);
    }
    .search-input {
      border: 1px solid var(--border);
      background: var(--surface-muted);
      color: var(--text-primary);
      border-radius: 999px;
      padding: 6px 12px;
      font-size: 12.5px;
      min-width: 200px;
      max-width: 100%;
    }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px 20px;
      min-width: 0;
    }
    .metrics-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
      gap: 10px;
    }
    .metric-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--surface-muted);
      font-size: 13px;
      min-width: 0;
    }
    .metric-label { color: var(--text-secondary); }
    .metric-score { font-weight: 600; }
    .status-text-pass { color: var(--status-pass-text); }
    .status-text-warn { color: var(--status-warn-text); }
    .status-text-fail { color: var(--status-fail-text); }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
    }
    .badge-pass { background: var(--status-pass-soft); color: var(--status-pass-text); }
    .badge-warn { background: var(--status-warn-soft); color: var(--status-warn-text); }
    .badge-fail, .badge-conflict { background: var(--status-fail-soft); color: var(--status-fail-text); }
    .cite-group { display: inline-flex; flex-wrap: wrap; gap: 3px; vertical-align: baseline; }
    .cite-btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--accent-soft);
      color: var(--accent);
      border-radius: 6px;
      padding: 0 5px;
      font-family: ui-monospace, SFMono-Regular, monospace;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .cite-btn:hover { border-color: var(--accent); }
    .cite-btn-unknown { background: var(--status-fail-soft); color: var(--status-fail-text); }
    .table-wrap { overflow-x: auto; max-width: 100%; margin-top: 10px; }
    .matrix-table, .md-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    .matrix-table th, .matrix-table td, .md-table th, .md-table td {
      border-bottom: 1px solid var(--border);
      padding: 9px 10px;
      text-align: left;
      vertical-align: top;
      min-width: 0;
    }
    .matrix-table th, .md-table th {
      font-size: 12px;
      color: var(--text-muted);
      font-weight: 600;
      background: var(--surface-muted);
    }
    .matrix-row[hidden] { display: none; }
    .matrix-section { font-size: 11.5px; color: var(--text-muted); margin-bottom: 3px; }
    .matrix-domains { font-size: 11.5px; color: var(--text-muted); word-break: break-word; }
    .matrix-snippet { font-size: 11.5px; color: var(--text-secondary); margin-top: 4px; word-break: break-word; }
    .type-stack { display: flex; flex-wrap: wrap; gap: 4px; }
    .claims-list { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; }
    .claim-card {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px;
      background: var(--surface-muted);
      min-width: 0;
    }
    .claim-card[hidden] { display: none; }
    .claim-top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
    }
    .claim-badges { display: flex; flex-wrap: wrap; gap: 6px; }
    .claim-count { font-size: 12px; color: var(--text-muted); }
    .claim-section { margin: 0 0 4px; font-size: 12px; color: var(--text-muted); }
    .claim-text { margin: 0 0 10px; font-size: 14px; word-break: break-word; }
    .quote-drawer summary { cursor: pointer; font-size: 12.5px; color: var(--accent); font-weight: 500; }
    .quote-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
    .quote-item { border-left: 3px solid var(--border); padding-left: 10px; min-width: 0; }
    .quote-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: 12.5px; }
    .quote-meta { color: var(--text-muted); font-size: 11.5px; }
    .quote-snippet { margin: 4px 0 0; font-size: 12.5px; color: var(--text-secondary); white-space: pre-wrap; word-break: break-word; }
    .cite-id { font-weight: 700; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; }
    .section-body { font-size: 14px; color: var(--text-secondary); word-break: break-word; }
    .report-section + .report-section { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--border); }
    .source-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
    .source-item { border-bottom: 1px solid var(--border); padding-bottom: 12px; min-width: 0; border-radius: 8px; }
    .source-item:last-child { border-bottom: none; padding-bottom: 0; }
    .source-item.highlight { background: var(--accent-soft); padding: 8px 10px; }
    .source-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13.5px; }
    .source-title { min-width: 0; word-break: break-word; font-weight: 600; }
    .source-type {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      padding: 2px 6px;
      border-radius: 6px;
      background: var(--surface-muted);
      color: var(--text-secondary);
      border: 1px solid var(--border);
    }
    .source-type-social { color: var(--status-warn-text); background: var(--status-warn-soft); border-color: transparent; }
    .source-type-official { color: var(--status-pass-text); background: var(--status-pass-soft); border-color: transparent; }
    .source-meta { display: flex; flex-wrap: wrap; gap: 6px; font-size: 12px; color: var(--text-muted); margin: 3px 0 5px; }
    .source-snippet { margin: 0; font-size: 13px; color: var(--text-secondary); word-break: break-word; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    ul.clean-list { margin: 0; padding-left: 18px; color: var(--text-secondary); font-size: 14px; }
    .empty-note { color: var(--text-muted); font-size: 13.5px; margin: 8px 0 0; }
    .cite-drawer {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: min(400px, 92vw);
      background: var(--surface);
      border-left: 1px solid var(--border);
      box-shadow: var(--shadow);
      padding: 20px;
      z-index: 100;
      display: flex;
      flex-direction: column;
      gap: 12px;
      overflow-y: auto;
    }
    .cite-drawer[hidden] { display: none; }
    .cite-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .cite-drawer-snippet {
      margin: 0;
      padding: 12px;
      border-radius: 10px;
      background: var(--surface-muted);
      border: 1px solid var(--border);
      font-size: 13.5px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    footer { text-align: center; font-size: 12px; color: var(--text-muted); }

    @media print {
      body { background: #ffffff !important; color: #111827 !important; padding: 0; }
      .toolbar, .cite-drawer, .no-print { display: none !important; }
      .panel, .hero, .claim-card { box-shadow: none !important; border-color: #d1d5db !important; break-inside: avoid; }
      .matrix-row[hidden], .claim-card[hidden] { display: revert !important; }
      a { color: #111827 !important; text-decoration: underline; }
    }
  </style>
</head>
<body>
  <main class="container">
    <header class="hero">
      <div class="hero-main">
        <div class="eyebrow">
          <span class="badge badge-${evalResult.verdict}">Verdict: ${escapeHtml(evalResult.verdict.toUpperCase())}</span>
          <span class="tabular">Score: ${evalResult.overallScore}/100</span>
          <span class="hash-pill" title="SHA-256: ${escapeHtml(sha256)}">SHA-256: ${escapeHtml(shortHash)}</span>
          <span class="tabular">${escapeHtml(generatedAt)}</span>
        </div>
        <h1>${escapeHtml(report.title)}</h1>
        <p class="summary">${formatInlineMarkdown(report.executiveSummary, knownCitationIds)}</p>
        <div class="toolbar no-print">
          <div class="btn-row" role="group" aria-label="Chế độ màu">
            <button type="button" class="pill" data-theme-choice="system" aria-pressed="true">Hệ thống</button>
            <button type="button" class="pill" data-theme-choice="light" aria-pressed="false">Sáng</button>
            <button type="button" class="pill" data-theme-choice="dark" aria-pressed="false">Tối</button>
          </div>
          <div class="btn-row" role="group" aria-label="Xuất dữ liệu từ artifact">
            <button type="button" class="pill" id="btn-download-json">Tải JSON</button>
            <button type="button" class="pill" id="btn-download-md">Tải Markdown</button>
            <button type="button" class="pill" id="btn-print">In / PDF</button>
          </div>
        </div>
      </div>
      ${thumbnailSvg}
    </header>

    <section class="panel" aria-label="Điểm đánh giá">
      <h2>Chỉ số kiểm định</h2>
      <div class="metrics-grid">${metricsHtml}</div>
    </section>

    <section class="panel" aria-label="Evidence Matrix">
      <div class="toolbar" style="margin-top:0;">
        <h2 style="margin:0;">Evidence Matrix (${checks.length})</h2>
        <div class="btn-row no-print">
          <input type="search" id="evidence-search" class="search-input" placeholder="Tìm claim, domain, trích đoạn..." aria-label="Tìm kiếm trong Evidence Matrix" />
        </div>
      </div>
      <div class="toolbar no-print" style="margin-top:10px;">
        <div class="btn-row" role="group" aria-label="Bộ lọc trạng thái kiểm chứng">
          <button type="button" class="pill tabular" data-filter="all" aria-pressed="true">Tất cả (${checks.length})</button>
          <button type="button" class="pill tabular" data-filter="verified" aria-pressed="false">Đã kiểm chứng chéo (${verifiedCount})</button>
          <button type="button" class="pill tabular" data-filter="unverified" aria-pressed="false">Chưa kiểm chứng chéo (${unverifiedCount})</button>
        </div>
        <div class="btn-row" role="group" aria-label="Bộ lọc loại nguồn">
          <button type="button" class="pill" data-source-filter="all" aria-pressed="true">Mọi nguồn</button>
          <button type="button" class="pill" data-source-filter="official" aria-pressed="false">official</button>
          <button type="button" class="pill" data-source-filter="news" aria-pressed="false">news</button>
          <button type="button" class="pill" data-source-filter="social" aria-pressed="false">social</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="matrix-table" id="evidence-matrix">
          <thead>
            <tr>
              <th>Claim</th>
              <th>Domain độc lập</th>
              <th>Loại nguồn</th>
              <th>Trạng thái</th>
              <th>Bằng chứng</th>
            </tr>
          </thead>
          <tbody>${matrixRowsHtml}</tbody>
        </table>
      </div>
      <p class="empty-note" id="filter-empty" hidden>Không có claim nào khớp bộ lọc đã chọn.</p>
    </section>

    <section class="panel" aria-label="Chi tiết từng claim">
      <h2>Chi tiết kiểm chứng chéo</h2>
      <div class="claims-list" id="claims-list">${claimsHtml}</div>
    </section>

    <section class="panel">
      <h2>Nội dung báo cáo</h2>
      ${sectionsHtml}
    </section>

    <section class="panel">
      <h2>Điểm chính</h2>
      <ul class="clean-list">${takeawaysHtml}</ul>
    </section>

    <section class="panel">
      <h2>Giới hạn &amp; Biên giới kiểm chứng</h2>
      <ul class="clean-list">${limitationsHtml}</ul>
    </section>

    <section class="panel">
      <h2>Nguồn trích dẫn (${report.citations.length})</h2>
      <ul class="source-list">${citationsHtml}</ul>
    </section>

    <footer>
      Research Artifact tự chứa từ nura-agent-workspace · Offline-ready · SHA-256: <span class="hash-pill">${escapeHtml(shortHash)}</span> · Kiểm chứng domain độc lập (sourceType !== "social").
    </footer>
  </main>

  <aside class="cite-drawer" id="cite-drawer" role="dialog" aria-label="Chi tiết nguồn trích dẫn" hidden>
    <div class="cite-drawer-head">
      <div class="btn-row">
        <span class="cite-id" id="drawer-id"></span>
        <span class="source-type" id="drawer-type"></span>
      </div>
      <button type="button" class="pill" id="drawer-close">Đóng</button>
    </div>
    <h3 id="drawer-title" style="margin:0;"></h3>
    <div class="source-meta tabular" id="drawer-meta"></div>
    <blockquote class="cite-drawer-snippet" id="drawer-snippet"></blockquote>
    <div class="btn-row">
      <a class="pill" id="drawer-link" target="_blank" rel="noopener noreferrer" hidden>Mở nguồn gốc</a>
      <button type="button" class="pill" id="drawer-jump">Nhảy tới danh mục nguồn</button>
    </div>
  </aside>

  <script id="artifact-evidence-data" type="application/json">${escapeJsonForScript(bundleJson)}</script>
  <script id="artifact-citations-map" type="application/json">${escapeJsonForScript(JSON.stringify(citationsLookup))}</script>
  <script>
    (function () {
      var root = document.documentElement;
      var storageKey = "nura-report-theme";
      function applyTheme(choice) {
        if (choice === "light" || choice === "dark") {
          root.setAttribute("data-theme", choice);
        } else {
          root.removeAttribute("data-theme");
          choice = "system";
        }
        document.querySelectorAll("[data-theme-choice]").forEach(function (btn) {
          btn.setAttribute("aria-pressed", btn.getAttribute("data-theme-choice") === choice ? "true" : "false");
        });
      }
      try {
        applyTheme(localStorage.getItem(storageKey) || "system");
      } catch (e) {
        applyTheme("system");
      }
      document.querySelectorAll("[data-theme-choice]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var next = btn.getAttribute("data-theme-choice") || "system";
          try {
            if (next === "system") localStorage.removeItem(storageKey);
            else localStorage.setItem(storageKey, next);
          } catch (e) {}
          applyTheme(next);
        });
      });

      var activeStatus = "all";
      var activeSource = "all";
      var searchQuery = "";
      var cards = Array.prototype.slice.call(document.querySelectorAll("#claims-list .claim-card"));
      var rows = Array.prototype.slice.call(document.querySelectorAll("#evidence-matrix tbody .matrix-row"));
      var emptyMsg = document.getElementById("filter-empty");
      function matches(el) {
        var st = el.getAttribute("data-verification") || "";
        var types = (el.getAttribute("data-source-types") || "").split(/\s+/);
        var hay = el.getAttribute("data-search") || "";
        if (activeStatus !== "all" && st !== activeStatus) return false;
        if (activeSource !== "all" && types.indexOf(activeSource) === -1) return false;
        if (searchQuery && hay.indexOf(searchQuery) === -1) return false;
        return true;
      }
      function applyFilters() {
        var visible = 0;
        rows.forEach(function (row) {
          var show = matches(row);
          row.hidden = !show;
          if (show) visible += 1;
        });
        cards.forEach(function (card) {
          card.hidden = !matches(card);
        });
        if (emptyMsg) {
          emptyMsg.hidden = rows.length === 0 || visible > 0;
        }
        document.querySelectorAll("[data-filter]").forEach(function (btn) {
          btn.setAttribute("aria-pressed", btn.getAttribute("data-filter") === activeStatus ? "true" : "false");
        });
        document.querySelectorAll("[data-source-filter]").forEach(function (btn) {
          btn.setAttribute("aria-pressed", btn.getAttribute("data-source-filter") === activeSource ? "true" : "false");
        });
      }
      document.querySelectorAll("[data-filter]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          activeStatus = btn.getAttribute("data-filter") || "all";
          applyFilters();
        });
      });
      document.querySelectorAll("[data-source-filter]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          activeSource = btn.getAttribute("data-source-filter") || "all";
          applyFilters();
        });
      });
      var searchInput = document.getElementById("evidence-search");
      if (searchInput) {
        searchInput.addEventListener("input", function () {
          searchQuery = (searchInput.value || "").trim().toLowerCase();
          applyFilters();
        });
      }

      var citationsMap = {};
      try {
        var mapEl = document.getElementById("artifact-citations-map");
        if (mapEl) citationsMap = JSON.parse(mapEl.textContent || "{}");
      } catch (e) {}
      var drawer = document.getElementById("cite-drawer");
      var drawerId = document.getElementById("drawer-id");
      var drawerType = document.getElementById("drawer-type");
      var drawerTitle = document.getElementById("drawer-title");
      var drawerMeta = document.getElementById("drawer-meta");
      var drawerSnippet = document.getElementById("drawer-snippet");
      var drawerLink = document.getElementById("drawer-link");
      var drawerJump = document.getElementById("drawer-jump");
      var currentCiteId = "";
      function openCite(id) {
        var entry = citationsMap[id];
        if (!drawer) return;
        currentCiteId = id;
        drawerId.textContent = "[" + id + "]";
        if (entry) {
          drawerType.textContent = entry.sourceType || "unclassified";
          drawerTitle.textContent = entry.title || id;
          drawerMeta.textContent = [entry.domain, entry.publishedAt].filter(Boolean).join(" • ");
          drawerSnippet.textContent = entry.snippet || "";
          if (entry.url) {
            drawerLink.setAttribute("href", entry.url);
            drawerLink.hidden = false;
          } else {
            drawerLink.removeAttribute("href");
            drawerLink.hidden = true;
          }
        } else {
          drawerType.textContent = "unknown";
          drawerTitle.textContent = "Không tìm thấy nguồn [" + id + "]";
          drawerMeta.textContent = "";
          drawerSnippet.textContent = "Mã trích dẫn này không tồn tại trong danh mục nguồn.";
          drawerLink.hidden = true;
        }
        drawer.hidden = false;
      }
      function closeCite() {
        if (drawer) drawer.hidden = true;
      }
      document.addEventListener("click", function (ev) {
        var target = ev.target && ev.target.closest ? ev.target.closest("[data-cite-id]") : null;
        if (target) {
          openCite((target.getAttribute("data-cite-id") || "").toUpperCase());
        }
      });
      var closeBtn = document.getElementById("drawer-close");
      if (closeBtn) closeBtn.addEventListener("click", closeCite);
      if (drawerJump) {
        drawerJump.addEventListener("click", function () {
          closeCite();
          var el = document.getElementById("source-" + currentCiteId);
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            el.classList.add("highlight");
            setTimeout(function () { el.classList.remove("highlight"); }, 2200);
          }
        });
      }
      document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape") closeCite();
      });

      function triggerDownload(filename, content, mime) {
        var blob = new Blob([content], { type: mime });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      }
      var rawBundleEl = document.getElementById("artifact-evidence-data");
      var btnJson = document.getElementById("btn-download-json");
      if (btnJson && rawBundleEl) {
        btnJson.addEventListener("click", function () {
          triggerDownload("research-artifact.json", rawBundleEl.textContent || "{}", "application/json;charset=utf-8");
        });
      }
      var btnMd = document.getElementById("btn-download-md");
      if (btnMd && rawBundleEl) {
        btnMd.addEventListener("click", function () {
          try {
            var data = JSON.parse(rawBundleEl.textContent || "{}");
            var r = data.report || {};
            var lines = ["# " + (r.title || ""), "", r.executiveSummary || "", ""];
            (r.sections || []).forEach(function (s) {
              lines.push("## " + (s.heading || ""), "", s.bodyMarkdown || "", "");
            });
            lines.push("## Điểm chính");
            (r.keyTakeaways || []).forEach(function (t) { lines.push("- " + t); });
            lines.push("", "## Giới hạn");
            (r.limitations || []).forEach(function (l) { lines.push("- " + l); });
            lines.push("", "## Nguồn trích dẫn");
            (r.citations || []).forEach(function (c) {
              lines.push("- [" + c.id + "] " + c.title + " (" + c.url + ")");
            });
            triggerDownload("research-artifact.md", lines.join("\n"), "text/markdown;charset=utf-8");
          } catch (e) {}
        });
      }
      var btnPrint = document.getElementById("btn-print");
      if (btnPrint) {
        btnPrint.addEventListener("click", function () { window.print(); });
      }
    })();
  </script>
</body>
</html>`;
}
