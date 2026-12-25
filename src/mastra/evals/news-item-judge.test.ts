import assert from "node:assert/strict";
import { capVerdictForNewsItems, extractTier2JudgeFromSteps } from "@/lib/run-diagnostics";
import type { ResearchReport } from "@/mastra/schemas/research";
import { isSentenceInItem, judgeNewsItems, type NewsItemJudge } from "./llm-judge";
import { evaluateReport } from "./report-scorer";

const cite = (id: string, snippet: string) => ({
  id,
  title: `Title ${id}`,
  url: `https://site-${id.toLowerCase()}.vn/a-long-article-slug-here`,
  snippet,
});

// Run 045e1b13: item #2 added "first real-world proof"; C2 only says "first quarter".
const FABRICATED = "Đây là **minh chứng thực tế đầu tiên** cho xu hướng này [C2].";
const NEWS = [
  "### 1. Ngân hàng tăng lãi suất",
  "Lãi suất huy động tăng 0,5 điểm [C1].",
  "### 2. Doanh nghiệp ứng dụng AI",
  `Gần 1/5 doanh nghiệp đã dùng AI [C2]. ${FABRICATED}`,
  "### 3. Tin không dẫn nguồn",
  "Một câu không có trích dẫn nào cả.",
].join("\n");

function report(title = "Daily News Brief", heading = "Top 5 tin nổi bật"): ResearchReport {
  return {
    title,
    executiveSummary: "Tóm tắt điều hành đủ dài cho bộ chấm cấu trúc [C1, C2].",
    sections: [
      {
        heading: "Bảng thống kê",
        bodyMarkdown: "| Chủ đề | Nguồn |\n| --- | --- |\n| AI | site-c1 [C1] |",
      },
      { heading, bodyMarkdown: NEWS },
      { heading: "Hành động đề xuất", bodyMarkdown: "Rà soát lãi suất [C1]." },
    ],
    keyTakeaways: ["Điểm chính [C1]"],
    limitations: ["Giới hạn [C2]"],
    citations: [
      cite("C1", "SNIPPET-ONE deposit rates rose 0.5 points"),
      cite("C2", "SNIPPET-TWO nearly 1 in 5 firms used AI in the first quarter"),
    ],
  };
}

async function main() {
  const prompts: string[] = [];
  const judge: NewsItemJudge = async (prompt) => {
    prompts.push(prompt);
    return {
      unsupportedSentences: prompt.includes("SNIPPET-TWO")
        ? [
            "Đây là minh chứng thực tế đầiu tiên cho xu hướng này.", // misquoted
            "Đây là minh chứng thực tế đầu tiên cho xu hướng này.",
            "đầu tiên", // too short to confirm anything
            "Lãi suất huy động tăng 0,5 điểm", // belongs to item #1
          ]
        : [],
    };
  };

  const check = await judgeNewsItems(report(), judge);
  assert.deepEqual(check, {
    totalItems: 3,
    checkedItems: 2,
    flagged: ["Tin #2: Đây là minh chứng thực tế đầu tiên cho xu hướng này."],
  });
  // Each item sees only the excerpts it cites; the uncited item is not sent.
  assert.equal(prompts.length, 2);
  assert.ok(prompts[0].includes("SNIPPET-ONE") && !prompts[0].includes("SNIPPET-TWO"));
  assert.ok(prompts[1].includes("SNIPPET-TWO") && !prompts[1].includes("SNIPPET-ONE"));

  // Run 7bbdd907: the "why it matters" assessment is neither sent nor flaggable.
  for (const label of ["Lý do đáng chú ý:", "- **Lý do quan trọng:**", "Vì sao quan trọng:"]) {
    const assessed = report();
    assessed.sections[1].bodyMarkdown = `1. Lãi suất tăng 0,5 điểm [C1].\n${label} Tác động lớn đến kinh tế.`;
    const result = await judgeNewsItems(assessed, async (prompt) => {
      assert.ok(prompt.includes("Lãi suất tăng") && !prompt.includes("Tác động lớn"));
      return { unsupportedSentences: ["Tác động lớn đến kinh tế", "Lãi suất tăng 0,5 điểm"] };
    });
    assert.deepEqual(result?.flagged, ["Tin #1: Lãi suất tăng 0,5 điểm"]);
  }

  // Markdown, citation marks and NFD do not break a real quote; partial words do.
  assert.ok(isSentenceInItem("minh chứng thực tế đầu tiên".normalize("NFD"), FABRICATED));
  assert.ok(isSentenceInItem("- cho xu hướng này [C2].", FABRICATED));
  assert.equal(isSentenceInItem("inh chứng thực tế đầu tiê", FABRICATED), false);

  // A failed or out-of-bounds judge answer leaves the item unchecked, not flagged.
  const warn = console.warn;
  console.warn = () => {};
  for (const bad of [
    async () => {
      throw new Error("provider down");
    },
    async () => ({ unsupportedSentences: Array(6).fill("a b c") }),
    async () => undefined,
  ] satisfies NewsItemJudge[]) {
    assert.deepEqual(await judgeNewsItems(report(), bad), {
      totalItems: 3,
      checkedItems: 0,
      flagged: [],
    });
  }
  console.warn = warn;

  // Not a brief: the judge is never called.
  const general = report("Thị trường AI Việt Nam", "Tin đáng chú ý");
  assert.equal(
    await judgeNewsItems(general, async () => assert.fail("must not be called")),
    null,
  );

  // Stored step -> read path: PASS drops to WARN, score unchanged, FAIL stays FAIL.
  const tier2 = extractTier2JudgeFromSteps([
    {
      id: "r:synthesize:tier2-judge:done",
      stepName: "synthesize",
      payload: {
        kind: "tier2_judge",
        mode: "llm",
        groundednessScore: 100,
        unsupportedClaims: check!.flagged,
        reasoning: "",
        newsItemCheck: check,
      },
    },
  ]);
  assert.deepEqual(tier2?.newsItemCheck, check);
  const scored = evaluateReport(report());
  assert.equal(scored.verdict, "pass");
  const capped = capVerdictForNewsItems(scored, tier2);
  assert.equal(capped.verdict, "warn");
  assert.equal(capped.overallScore, scored.overallScore);
  assert.equal(capVerdictForNewsItems({ verdict: "fail" }, tier2).verdict, "fail");
  // Whole-report judge claims alone never change a verdict.
  const noItems = { ...tier2!, newsItemCheck: { ...check!, flagged: [] } };
  assert.equal(capVerdictForNewsItems(scored, noItems).verdict, "pass");
  assert.equal(capVerdictForNewsItems(scored, null).verdict, "pass");

  console.log("news-item-judge: OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
