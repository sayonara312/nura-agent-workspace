import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  annotateUnverifiedClaim,
  evaluateClaimCrossChecks,
  evaluateReport,
} from "@/mastra/evals/report-scorer";
import { SINGLE_SOURCE_LABEL } from "@/mastra/evals/single-source-label";
import { citationSchema, type ResearchReport } from "@/mastra/schemas/research";
import { renderReportHtml } from "./report-html";

// 1. Schema validation for sourceType & publishedAt
assert.equal(
  citationSchema.safeParse({
    id: "C1",
    title: "Official announcement",
    url: "https://gov.example.org/release/2026-01",
    snippet: "Official policy text.",
    sourceType: "official",
    publishedAt: "2026-12-25T06:00:00Z",
  }).success,
  true,
);
assert.equal(
  citationSchema.safeParse({
    id: "C2",
    title: "Bad sourceType",
    url: "https://example.com/news/1",
    snippet: "Invalid sourceType should fail.",
    sourceType: "blog",
  }).success,
  false,
);

// 2. Cross-check rule: social excluded even on custom domain, same domain deduplicated
const report: ResearchReport = {
  title: "Báo cáo kiểm chứng chéo <script>alert(1)</script>",
  executiveSummary: "Tóm tắt đủ dài với hai nguồn kiểm chứng [C1, C2] và nguồn xã hội [C4].",
  sections: [
    {
      heading: "0. Bảng tóm tắt",
      bodyMarkdown: [
        "| Hạng mục | Nguồn |",
        "| --- | --- |",
        "| Chính sách mới | [C1, C2] |",
      ].join("\n"),
    },
    {
      heading: "1. Phân tích",
      bodyMarkdown: [
        "- Claim A có 2 nguồn độc lập báo + chính thức [C1, C2].",
        "- Claim B có 2 bài cùng domain nên vẫn chưa kiểm chứng chéo [C1, C3].",
        "- Claim C có 1 báo + 1 nguồn social tự khai trên domain lạ [C1, C4].",
        "- Claim D có trích đoạn mâu thuẫn cần rà soát [C5, C2].",
      ].join("\n"),
    },
  ],
  keyTakeaways: ["Cần kiểm chứng chéo bằng code [C1]."],
  limitations: ["Chưa có kiểm tra semantic entailment tự động."],
  citations: [
    {
      id: "C1",
      title: "News Outlet A",
      url: "https://news-a.example.com/article/policy-update",
      snippet: "Policy update confirmed by ministry.",
      sourceType: "news",
      publishedAt: "2026-12-25T05:00:00Z",
    },
    {
      id: "C2",
      title: "Official Portal",
      url: "https://portal.gov.example/docs/policy-update",
      snippet: "Official decree effective January 2027.",
      sourceType: "official",
      publishedAt: "2026-12-25T04:00:00Z",
    },
    {
      id: "C3",
      title: "News Outlet A Followup",
      url: "https://www.news-a.example.com/article/policy-followup",
      snippet: "Additional commentary from same domain.",
      sourceType: "news",
    },
    {
      id: "C4",
      title: "Community Forum Post",
      url: "https://forum.example.net/threads/rumor-123",
      snippet: "Unverified rumor reposted on social forum.",
      sourceType: "social",
    },
    {
      id: "C5",
      title: "News Outlet B",
      url: "https://news-b.example.org/article/ministry-denies",
      snippet: "Spokesperson denies the earlier timeline.",
      sourceType: "news",
    },
  ],
};

const checks = evaluateClaimCrossChecks(report);
const claimChecks = checks.filter((c) => c.claim.startsWith("- Claim"));
assert.equal(claimChecks.length, 4);
assert.equal(claimChecks[0].independentSourceCount, 2);
assert.equal(claimChecks[0].unverifiedCrossCheck, false);
assert.equal(claimChecks[1].independentSourceCount, 1);
assert.equal(claimChecks[1].unverifiedCrossCheck, true);
assert.equal(claimChecks[2].independentSourceCount, 1);
assert.equal(claimChecks[2].unverifiedCrossCheck, true);
assert.equal(claimChecks[3].independentSourceCount, 2);
assert.equal(claimChecks[3].unverifiedCrossCheck, false);
assert.equal(claimChecks[3].conflictSignal, true);

// 3. Annotation helper
assert.equal(
  annotateUnverifiedClaim("Claim B [C1].", true).includes(SINGLE_SOURCE_LABEL),
  true,
);
assert.equal(
  annotateUnverifiedClaim(`Claim B ${SINGLE_SOURCE_LABEL}`, true).match(
    /\[Chưa kiểm chứng chéo\]/g,
  )?.length,
  1,
);

// 4. Standalone Research Artifact invariants
const evalResult = evaluateReport(report);
const html = renderReportHtml(report, evalResult);

// 3-state color tokens & inline SVG
assert.ok(html.includes('@media (prefers-color-scheme: dark)'));
assert.ok(html.includes(':root:not([data-theme="light"])'));
assert.ok(html.includes(':root[data-theme="dark"]'));
assert.ok(html.includes("color-scheme: dark"));
assert.ok(html.includes("<svg"));

// Rendered markdown (not raw <pre>) + interactive [C#] buttons + side drawer
assert.equal(html.includes('<pre class="section-body">'), false);
assert.ok(html.includes('<table class="md-table">'));
assert.ok(html.includes('data-cite-id="C1"'));
assert.ok(html.includes('id="cite-drawer"'));

// Interactive Evidence Matrix & filters
assert.ok(html.includes('id="evidence-matrix"'));
assert.ok(html.includes('data-filter="verified"'));
assert.ok(html.includes('data-filter="unverified"'));
assert.ok(html.includes('data-source-filter="official"'));
assert.ok(html.includes('id="evidence-search"'));
assert.ok(html.includes(SINGLE_SOURCE_LABEL));
assert.ok(html.includes("Official decree effective January 2027."));
assert.ok(html.includes("@media print"));

// Embedded JSON bundle integrity hash (SHA-256)
const bundleMatch = html.match(
  /<script id="artifact-evidence-data" type="application\/json">([\s\S]*?)<\/script>/,
);
assert.ok(bundleMatch, "Missing embedded artifact JSON bundle");
const unescapedJson = bundleMatch[1]
  .replaceAll("<\\/script", "</script")
  .replaceAll("\\u2028", "\u2028")
  .replaceAll("\\u2029", "\u2029");
const expectedSha = createHash("sha256")
  .update(unescapedJson, "utf8")
  .digest("hex");
assert.ok(html.includes(`SHA-256: ${expectedSha}`));
const parsedBundle = JSON.parse(unescapedJson);
assert.equal(parsedBundle.report.citations.length, 5);
assert.equal(
  parsedBundle.evaluation.claimCrossChecks.length,
  evalResult.claimCrossChecks.length,
);

// Export buttons inside artifact
assert.ok(html.includes('id="btn-download-json"'));
assert.ok(html.includes('id="btn-download-md"'));
assert.ok(html.includes('id="btn-print"'));

// XSS checks: raw script tag MUST be escaped, javascript: URL MUST not become an href
assert.equal(html.includes("<script>alert(1)</script>"), false);
assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

const tampered: ResearchReport = {
  ...report,
  sections: [
    {
      heading: "XSS test",
      bodyMarkdown: "Click [evil](javascript:alert(1)) and <img src=x onerror=alert(1)> [C1].",
    },
  ],
  citations: [
    {
      id: "C1",
      title: "Bad link",
      url: "javascript:alert(1)",
      snippet: "Safe placeholder.",
    },
  ],
};
const xssHtml = renderReportHtml(tampered);
const xssHtmlWithoutJsonScripts = xssHtml.replace(
  /<script[^>]*type="application\/json"[^>]*>[\s\S]*?<\/script>/g,
  "",
);
assert.equal(xssHtmlWithoutJsonScripts.includes('href="javascript:'), false);
assert.equal(
  xssHtmlWithoutJsonScripts.includes("<img src=x onerror=alert(1)>"),
  false,
);
assert.ok(
  xssHtmlWithoutJsonScripts.includes("&lt;img src=x onerror=alert(1)&gt;"),
);

process.stdout.write("report-html: all artifact assertions passed\n");
