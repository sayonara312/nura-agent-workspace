import type { ResearchReport } from "@/mastra/schemas/research";
import { evaluateReport } from "./report-scorer";

type EvalCase = {
  name: string;
  expectedVerdict: "pass" | "warn" | "fail";
  report: ResearchReport;
};

const cases: EvalCase[] = [
  {
    name: "clean-cited-report",
    expectedVerdict: "pass",
    report: {
      title: "So sánh MCP và A2A trong kiến trúc Agent 2026",
      executiveSummary:
        "MCP chuẩn hóa giao tiếp Agent ↔ Tool/Data [C1], còn A2A giải quyết điều phối giữa các Agent độc lập [C2].",
      sections: [
        {
          heading: "1. Giao tiếp công cụ qua MCP",
          bodyMarkdown:
            "MCP giúp gắn nhiều server nội bộ (Mattermost, GitLab) mà không đụng tên tool nhờ namespace [C1].",
        },
        {
          heading: "2. Điều phối đa tác tử qua A2A",
          bodyMarkdown:
            "A2A cho phép ủy quyền tác vụ giữa các agent khác framework mà không lộ bộ nhớ nội bộ [C2].",
        },
      ],
      keyTakeaways: ["Dùng MCP cho Tool/Data và A2A cho Agent-to-Agent."],
      limitations: ["Chưa benchmark độ trễ qua VPN nội bộ."],
      citations: [
        {
          id: "C1",
          title: "Model Context Protocol Spec",
          url: "https://modelcontextprotocol.io/docs",
          snippet: "Standardized protocol for connecting models to tools and data.",
        },
        {
          id: "C2",
          title: "Agent2Agent Protocol Overview",
          url: "https://google.github.io/A2A",
          snippet: "Open protocol enabling independent AI agents to collaborate.",
        },
      ],
    },
  },
  {
    name: "hallucinated-citation-gate",
    expectedVerdict: "fail",
    report: {
      title: "Báo cáo bịa trích dẫn C99",
      executiveSummary:
        "Đây là bản tóm tắt có chứa một mã trích dẫn không hề tồn tại trong kho nguồn [C99].",
      sections: [
        {
          heading: "1. Phát hiện lỗi",
          bodyMarkdown: "Đoạn này trích dẫn nguồn thật [C1] và nguồn giả [C99].",
        },
      ],
      keyTakeaways: ["Hard gate phải đánh fail khi có hallucinated citation."],
      limitations: ["Fixture dùng để kiểm thử eval."],
      citations: [
        {
          id: "C1",
          title: "Verified Source",
          url: "https://example.com/verified",
          snippet: "Real citation present in store.",
        },
      ],
    },
  },
  {
    name: "uncited-section-and-duplicate-url",
    expectedVerdict: "warn",
    report: {
      title: "Báo cáo thiếu trích dẫn ở 1 mục",
      executiveSummary:
        "Bản tóm tắt đủ dài nhưng chỉ trích dẫn một phần bằng chứng hiện có trong hệ thống [C1].",
      sections: [
        {
          heading: "1. Mục có trích dẫn",
          bodyMarkdown: "Nội dung có căn cứ rõ ràng từ nguồn [C1].",
        },
        {
          heading: "2. Mục không có trích dẫn",
          bodyMarkdown: "Đoạn phân tích này chưa gắn bất kỳ mã nguồn nào.",
        },
      ],
      keyTakeaways: ["Eval phải trừ điểm section thiếu trích dẫn và URL trùng."],
      limitations: ["Fixture kiểm thử."],
      citations: [
        {
          id: "C1",
          title: "Primary Doc",
          url: "https://example.com/doc",
          snippet: "First copy of URL.",
        },
        {
          id: "C2",
          title: "Duplicate Doc",
          url: "https://example.com/doc",
          snippet: "Duplicate URL never cited inline.",
        },
      ],
    },
  },
];

let failedAssertions = 0;

console.log("\n=== Nura Report Eval Suite ===");
for (const tc of cases) {
  const result = evaluateReport(tc.report);
  const ok = result.verdict === tc.expectedVerdict;
  if (!ok) failedAssertions += 1;

  console.log(
    `${ok ? "PASS" : "FAIL"} | ${tc.name.padEnd(36)} | score=${String(result.overallScore).padStart(3)}/100 | verdict=${result.verdict.toUpperCase()} (expected ${tc.expectedVerdict.toUpperCase()})`,
  );
  if (result.hallucinatedIds.length > 0) {
    console.log(`       ↳ hallucinated: ${result.hallucinatedIds.join(", ")}`);
  }
  if (result.uncitedSections.length > 0) {
    console.log(`       ↳ uncited sections: ${result.uncitedSections.join(", ")}`);
  }
  if (result.duplicateUrls.length > 0) {
    console.log(`       ↳ duplicate urls: ${result.duplicateUrls.length}`);
  }
}

console.log("");
if (failedAssertions > 0) {
  console.error(`Eval suite failed: ${failedAssertions} assertion(s) mismatched.`);
  process.exit(1);
}
console.log(`All ${cases.length} eval cases matched expected verdicts.\n`);
