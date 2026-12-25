import assert from "node:assert/strict";
import type { ResearchReport } from "@/mastra/schemas/research";
import { checkNewsBrief } from "./news-brief-contract";
import { evaluateReport } from "./report-scorer";

const cite = (id: string, url: string, title = id) => ({ id, url, title, snippet: id });

const CITATIONS = [
  cite("C1", "https://vtcnews.vn/ung-dung-ai-de-nguoi-dan-hieu-dung-ar1.html"),
  cite("C2", "https://thoibaotaichinhvietnam.vn/shb-duoc-vinh-danh-top-10-208917.html"),
  cite("C3", "https://vietnamnet.vn/viet-nam-40-nam-doi-moi-2586953.html"),
  cite("C4", "https://e.vnexpress.net/news/business/nearly-1-in-5-firms-5158972.html"),
];

const table = (...rows: string[]) =>
  [
    "| Chủ đề | Số tin | Nguồn đại diện | Mức tác động |",
    "| :--- | :---: | :--- | :--- |",
    ...rows,
  ].join("\n");

const GOOD_TABLE = table(
  "| Kinh tế | 2 | VietnamNet / Thời báo Tài chính [C2, C3] | Cao |",
  "| AI | 2 | VTC News, VnExpress [C1][C4] | Cao |",
);
const STATS = { heading: "Bảng thống kê", bodyMarkdown: GOOD_TABLE };
const NEWS = { heading: "Top 5 tin nổi bật", bodyMarkdown: "1. Sự kiện [C1]" };
const ACTION = { heading: "Hành động đề xuất", bodyMarkdown: "Rà soát thanh khoản [C3]." };

function report(
  sections: ResearchReport["sections"],
  title = "Daily News Brief",
  citations = CITATIONS,
): ResearchReport {
  return {
    title,
    executiveSummary: "Tóm tắt điều hành đủ dài cho bộ chấm cấu trúc [C1, C2, C3, C4].",
    sections,
    keyTakeaways: ["Điểm chính [C1]"],
    limitations: ["Giới hạn [C2]"],
    citations,
  };
}

// A complete brief is not penalised.
const complete = evaluateReport(report([STATS, NEWS, ACTION]));
assert.deepEqual(complete.missingSections, []);
assert.deepEqual(complete.unknownSources, []);
assert.equal(complete.overallScore, 100);
assert.equal(complete.verdict, "pass");

// Run 045e1b13: no action section.
const noAction = evaluateReport(report([STATS, NEWS]));
assert.deepEqual(noAction.missingSections, ["Hành động đề xuất"]);
assert.equal(noAction.verdict, "warn");
assert.ok(noAction.overallScore < 100);
assert.match(noAction.metrics.at(-1)!.detail, /Thiếu mục bắt buộc: Hành động đề xuất/);

// An empty heading does not count; a labelled line in another section does; NFD headings match.
assert.deepEqual(
  checkNewsBrief(report([STATS, NEWS, { ...ACTION, bodyMarkdown: "  " }])).missingSections,
  ["Hành động đề xuất"],
);
for (const action of [
  { heading: "Kết luận", bodyMarkdown: "**Hành động đề xuất:** rà soát [C3]." },
  { ...ACTION, heading: ACTION.heading.normalize("NFD") },
]) {
  assert.deepEqual(checkNewsBrief(report([STATS, NEWS, action])).missingSections, []);
}
assert.deepEqual(checkNewsBrief(report([ACTION])).missingSections, [
  "Bảng thống kê",
  "Tin nổi bật",
]);

// Run 045e1b13: "VTV" is not among the citations ("vtcnews" must not cover it).
const vtv = evaluateReport(
  report([
    {
      ...STATS,
      bodyMarkdown: table("| Kinh tế | 3 | VTV / VietnamNet / Thời báo Tài chính [C2, C3] | Cao |"),
    },
    NEWS,
    ACTION,
  ]),
);
assert.deepEqual(vtv.unknownSources, ["VTV"]);
assert.equal(vtv.verdict, "warn");

const unknown = (row: string, citations = CITATIONS) =>
  checkNewsBrief(
    report([{ ...STATS, bodyMarkdown: table(row) }, NEWS, ACTION], "Daily News Brief", citations),
  ).unknownSources;

// A real outlet cited under another row's ID is still a wrong attribution.
assert.deepEqual(unknown("| AI | 1 | VietnamNet [C1] | Cao |"), ["VietnamNet"]);
// An uncited row is compared with the whole list.
assert.deepEqual(unknown("| AI | 1 | VietnamNet, VTV | Cao |"), ["VTV"]);
// Suffixes, links, title-only outlet names and aliases are not false alarms.
assert.deepEqual(
  unknown("| AI | 2 | [VietnamNet Online](https://vietnamnet.vn) & Báo VTC News [C1, C3] | Cao |"),
  [],
);
assert.deepEqual(
  unknown("| AI | 2 | Đài Tiếng nói Việt Nam, TTXVN [C1, C2] | Cao |", [
    cite("C1", "https://vov.vn/a-long-article-slug-here", "Tin - Đài Tiếng nói Việt Nam"),
    cite("C2", "https://www.vietnamplus.vn/a-long-article-slug-here"),
  ]),
  [],
);

// An outlet's own social page backs its name; someone else's does not.
const facebook = [cite("C1", "https://www.facebook.com/vtv24/posts/123456")];
assert.deepEqual(unknown("| AI | 1 | VTV, Facebook [C1] | Cao |", facebook), []);
assert.deepEqual(unknown("| AI | 1 | VnExpress [C1] | Cao |", facebook), ["VnExpress"]);

// Outlet words in subdomain order are the same outlet; one wrong word is not.
const yahoo = [cite("C1", "https://tech.yahoo.com/social-media/articles/a-long-slug-here")];
assert.deepEqual(unknown("| AI | 1 | Yahoo Tech [C1] | Cao |", yahoo), []);
assert.deepEqual(unknown("| AI | 1 | Yahoo Finance [C1] | Cao |", yahoo), ["Yahoo Finance"]);

// General Deep Research: same defects, identical score, nothing reported.
const general = evaluateReport(
  report(
    [
      {
        heading: "Phân tích thị trường",
        bodyMarkdown: table("| AI | 1 | VTV [C1] | Cao |"),
      },
    ],
    "Thị trường AI Việt Nam",
  ),
);
assert.equal(general.overallScore, 100);
assert.equal(general.verdict, "pass");
assert.deepEqual(general.missingSections, []);
assert.deepEqual(general.unknownSources, []);
assert.equal(general.metrics.at(-1)!.detail, "5/5 thành phần báo cáo đầy đủ.");

// A "Top N tin" section marks a brief even under another title.
assert.equal(checkNewsBrief(report([NEWS], "Điểm tin 24h")).isNewsBrief, true);

// The citation gate still wins over the brief's warn.
assert.equal(
  evaluateReport(report([STATS, { ...NEWS, bodyMarkdown: "1. Sự kiện [C9]" }])).verdict,
  "fail",
);

console.log("news-brief-contract: OK");
