import assert from "node:assert/strict";
import type { ResearchReport } from "@/mastra/schemas/research";
import { evaluateReport } from "./report-scorer";
import { checkSingleSourceLabels, SINGLE_SOURCE_LABEL } from "./single-source-label";

const cite = (id: string, url: string) => ({ id, url, title: id, snippet: id });

function report(heading: string, bodyMarkdown: string): ResearchReport {
  return {
    title: "Daily News Brief",
    executiveSummary: "Tóm tắt điều hành đủ dài cho bộ chấm cấu trúc [C1].",
    sections: [{ heading, bodyMarkdown }],
    keyTakeaways: ["Điểm chính [C1]"],
    limitations: ["Giới hạn [C2]"],
    citations: [
      cite("C1", "https://a.example.com/news/one-long-article-slug"),
      cite("C2", "https://b.example.org/news/two-long-article-slug"),
      cite("C3", "https://www.a.example.com/news/three-long-article-slug"),
    ],
  };
}

const HEADING = "Top 5 tin nổi bật trong 24 giờ qua";

// Labeled, unlabeled, two independent sources, same host twice.
const mixed = checkSingleSourceLabels(
  report(
    HEADING,
    [
      `1. **A**: sự kiện [C1]. ${SINGLE_SOURCE_LABEL}`,
      "",
      "2. **B**: sự kiện [C2].",
      "   Lý do: chi tiết.",
      "3. **C**: sự kiện [C1, c2].",
      "4. **D**: sự kiện [C1][C3].",
    ].join("\n"),
  ),
);
assert.equal(mixed.newsItems, 4);
assert.equal(mixed.singleSourceItems, 3);
assert.equal(mixed.labeledSingleSourceItems, 1);
assert.deepEqual(mixed.unlabeled, ["2. **B**: sự kiện [C2].", "4. **D**: sự kiện [C1][C3]."]);

// A label on one item never covers its neighbour; a continuation line counts.
const continuation = checkSingleSourceLabels(
  report(HEADING, `### A\nsự kiện [C1]\n- lý do ${SINGLE_SOURCE_LABEL}\n### B\nsự kiện [C2]`),
);
assert.deepEqual(continuation.unlabeled, ["### B"]);

// Bullets, plain paragraphs, one-section-per-item, and NFD Vietnamese.
assert.equal(checkSingleSourceLabels(report(HEADING, "- A [C1]\n- B [C2]")).unlabeled.length, 2);
assert.equal(checkSingleSourceLabels(report(HEADING, "A [C1]\n\nB [C2]")).newsItems, 2);
assert.equal(checkSingleSourceLabels(report("Tin #3: C", "sự kiện [C1]")).unlabeled.length, 1);
assert.equal(
  checkSingleSourceLabels(report(HEADING.normalize("NFD"), `1. A [C1] ${SINGLE_SOURCE_LABEL}`.normalize("NFD")))
    .labeledSingleSourceItems,
  1,
);

// Non-news sections are ignored.
assert.equal(checkSingleSourceLabels(report("Phân tích", "1. A [C1]")).newsItems, 0);

// Advisory only: the scorer reports it without moving score or verdict.
const bare = evaluateReport(report(HEADING, "1. A [C1]\n2. B [C2, C3]"));
const labeled = evaluateReport(report(HEADING, `1. A [C1] ${SINGLE_SOURCE_LABEL}\n2. B [C2, C3]`));
assert.equal(bare.unlabeledSingleSourceItems.length, 1);
assert.equal(labeled.unlabeledSingleSourceItems.length, 0);
assert.equal(bare.overallScore, labeled.overallScore);
assert.equal(bare.verdict, labeled.verdict);

process.stdout.write("single-source-label: all assertions passed\n");

// Social posts never confirm anything, alone or in numbers.
const social = report(HEADING, "1. A [C1, C2]\n2. B [C3, C4]");
social.citations = [
  cite("C1", "https://a.example.com/news/one-long-article-slug"),
  cite("C2", "https://m.facebook.com/page/posts/123456"),
  cite("C3", "https://www.tiktok.com/@someone/video/123456"),
  cite("C4", "https://www.reddit.com/r/vietnam/comments/abc123/title"),
];
assert.equal(checkSingleSourceLabels(social).singleSourceItems, 2);
