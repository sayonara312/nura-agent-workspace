import { NextRequest } from "next/server";
import { z } from "zod";
import {
  createResearchRun,
  logResearchStep,
  saveRunCitations,
  updateRunCheckpoint,
} from "@/db/repository";
import { runDeepResearchWithEvents } from "@/mastra/workflows/deep-research";
import type { ResearchStreamEvent } from "@/mastra/schemas/research";

const requestSchema = z.object({
  query: z.string().min(3, "Query must be at least 3 characters").max(1000),
  maxSubAgents: z.number().int().min(1).max(5).default(3),
});

function hasLiveKeys(): boolean {
  const hasLlm =
    Boolean(process.env.OPENAI_API_KEY) ||
    Boolean(process.env.ANTHROPIC_API_KEY) ||
    Boolean(process.env.GOOGLE_API_KEY);
  return hasLlm && Boolean(process.env.TAVILY_API_KEY);
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runDemoStream(
  query: string,
  maxSubAgents: number,
  emit: (event: ResearchStreamEvent) => void,
) {
  const now = () => new Date().toISOString();

  emit({
    type: "status",
    step: "plan",
    message:
      "Demo mode (chưa có API key trong .env.local): đang mô phỏng luồng Orchestrator…",
    timestamp: now(),
  });
  await delay(500);

  const subQueries = [
    {
      id: "sq-1",
      question: `Tổng quan kiến trúc & xu hướng cốt lõi liên quan đến: "${query}"`,
      searchQueries: [`${query} architecture 2026`, `${query} best practices`],
      rationale: "Xác lập nền tảng khái niệm và các pattern đang được dùng thực tế.",
    },
    {
      id: "sq-2",
      question: "So sánh hiệu năng, chi phí và trade-off khi triển khai production",
      searchQueries: [`${query} benchmarks cost`, `${query} production tradeoffs`],
      rationale: "Đánh giá tính khả thi, độ trễ và rủi ro chi phí token.",
    },
    {
      id: "sq-3",
      question: "Bảo mật, observability và các cạm bẫy thường gặp",
      searchQueries: [`${query} security evaluation`, `${query} pitfalls`],
      rationale: "Bổ sung góc nhìn vận hành dài hạn và kiểm soát chất lượng.",
    },
  ].slice(0, maxSubAgents);

  emit({
    type: "plan",
    data: {
      objective: `Phân tích chuyên sâu và tổng hợp bằng chứng có trích dẫn cho: "${query}"`,
      scope: "Chế độ mô phỏng cấu trúc (thêm API keys để chạy dữ liệu web thực tế).",
      subQueries,
    },
    timestamp: now(),
  });
  await delay(400);

  emit({
    type: "status",
    step: "research",
    message: `Đang chạy ${subQueries.length} sub-researcher song song với context cô lập…`,
    timestamp: now(),
  });

  await Promise.all(
    subQueries.map(async (sq, idx) => {
      emit({
        type: "researcher_start",
        subQueryId: sq.id,
        question: sq.question,
        timestamp: now(),
      });
      await delay(700 + idx * 450);
      emit({
        type: "researcher_done",
        subQueryId: sq.id,
        summary: `Đã chắt lọc 2 findings cốt lõi và trích xuất 1 nguồn tham khảo cho nhánh ${sq.id.toUpperCase()}.`,
        findingsCount: 2,
        citationsCount: 1,
        timestamp: now(),
      });
    }),
  );

  emit({
    type: "status",
    step: "critique",
    message: "Critic Agent đang kiểm tra độ phủ bằng chứng và trích dẫn…",
    timestamp: now(),
  });
  await delay(600);

  emit({
    type: "critique",
    round: 1,
    data: {
      isSufficient: true,
      score: 91,
      strengths: [
        "Mỗi sub-researcher giữ context riêng và chỉ trả JSON có cấu trúc.",
        "Tất cả trích dẫn được gộp và đánh ID toàn cục chống trùng lặp.",
      ],
      gaps: [
        "Đang chạy dữ liệu demo — cấu hình OPENAI/ANTHROPIC/GOOGLE_API_KEY và TAVILY_API_KEY để thu thập nguồn live.",
      ],
      followUpQueries: [],
    },
    timestamp: now(),
  });

  emit({
    type: "status",
    step: "synthesize",
    message: "Synthesizer Agent đang biên tập báo cáo cuối cùng…",
    timestamp: now(),
  });
  await delay(600);

  emit({
    type: "report",
    mode: "demo",
    data: {
      title: `Báo cáo mô phỏng: ${query}`,
      executiveSummary:
        "Bản báo cáo này minh họa đầy đủ định dạng đầu ra của pipeline **Nura Agent Workspace** (`Orchestrator → Parallel Researchers → Critic → Synthesizer`). Khi bạn thêm API keys vào `.env.local`, toàn bộ dữ liệu sẽ được thay thế bằng kết quả tìm kiếm và phân tích trực tiếp từ web.",
      sections: [
        {
          heading: "1. Kiến trúc & Context Isolation",
          bodyMarkdown:
            "Mỗi sub-researcher chạy trên context window độc lập để tránh phình to token và context rot khi đọc nhiều tài liệu [C1]. Kết quả trả về được chuẩn hóa bằng Zod schema trước khi đi vào bộ nhớ chung.",
        },
        {
          heading: "2. Kiểm chứng & Xác thực trích dẫn",
          bodyMarkdown:
            "Sau vòng tìm kiếm song song, `Critic Agent` chấm điểm độ đầy đủ và có thể kích hoạt tối đa 1 vòng đào sâu bổ sung (tối đa 2 follow-up queries) [C2]. Ở bước cuối, code hậu kiểm chỉ giữ lại URL tồn tại thực sự trong store.",
        },
      ],
      keyTakeaways: [
        "Workflow Mastra đảm bảo kiểm soát ngân sách cứng (`maxSubAgents`, `maxSteps`).",
        "Hỗ trợ model routing qua biến môi trường để tối ưu chi phí cho sub-agent.",
        "Toàn bộ checkpoint, step log và nguồn trích dẫn đều được lưu bền vững vào SQLite/LibSQL.",
      ],
      limitations: [
        "Đây là bản chạy demo cục bộ vì chưa phát hiện API keys (LLM + Tavily) trong môi trường.",
      ],
      citations: [
        {
          id: "C1",
          title: "Mastra Core Documentation — Workflows & Structured Output",
          url: "https://mastra.ai/docs/workflows/overview",
          snippet:
            "Define deterministic multi-step workflows with typed schemas, parallel execution, and agents.",
          publishedDate: "2026",
        },
        {
          id: "C2",
          title: "Anthropic Engineering — Effective Context Engineering for AI Agents",
          url: "https://www.anthropic.com/research/effective-context-engineering-for-ai-agents",
          snippet:
            "Managing finite attention budgets across system prompts, tool outputs, and sub-agent isolation.",
          publishedDate: "2025",
        },
      ],
    },
    timestamp: now(),
  });
}

async function persistCheckpoint(runId: string, event: ResearchStreamEvent) {
  switch (event.type) {
    case "plan":
      await updateRunCheckpoint(runId, {
        status: "researching",
        plan: event.data,
      });
      await logResearchStep({
        runId,
        stepName: "plan",
        status: "done",
        payload: event.data,
      });
      break;
    case "researcher_start":
      await logResearchStep({
        runId,
        stepName: "researcher",
        subQueryId: event.subQueryId,
        status: "running",
        payload: { question: event.question },
      });
      break;
    case "researcher_done":
      await logResearchStep({
        runId,
        stepName: "researcher",
        subQueryId: event.subQueryId,
        status: "done",
        payload: {
          summary: event.summary,
          findingsCount: event.findingsCount,
          citationsCount: event.citationsCount,
        },
      });
      break;
    case "critique":
      await updateRunCheckpoint(runId, {
        status: "synthesizing",
        critique: event.data,
      });
      await logResearchStep({
        runId,
        stepName: "critique",
        status: "done",
        payload: event.data,
      });
      break;
    case "report":
      await saveRunCitations(runId, event.data.citations);
      await updateRunCheckpoint(runId, {
        status: "completed",
        report: event.data,
      });
      await logResearchStep({
        runId,
        stepName: "synthesize",
        status: "done",
        payload: {
          title: event.data.title,
          citationsCount: event.data.citations.length,
        },
      });
      break;
    case "error":
      await updateRunCheckpoint(runId, {
        status: "failed",
        errorMessage: event.message,
      });
      break;
    default:
      break;
  }
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON payload" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({ error: parsed.error.issues[0]?.message ?? "Invalid input" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const mode = hasLiveKeys() ? "live" : "demo";
  const runId = await createResearchRun({
    query: parsed.data.query,
    mode,
    maxSubAgents: parsed.data.maxSubAgents,
  });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const writes: Promise<void>[] = [];

      const emit = (event: ResearchStreamEvent) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
        );
        writes.push(
          persistCheckpoint(runId, event).catch((err) => {
            console.error("[checkpoint] failed to persist event:", err);
          }),
        );
      };

      emit({
        type: "run_created",
        runId,
        mode,
        timestamp: new Date().toISOString(),
      });

      try {
        if (mode === "live") {
          await runDeepResearchWithEvents(
            parsed.data.query,
            parsed.data.maxSubAgents,
            emit,
          );
        } else {
          await runDemoStream(
            parsed.data.query,
            parsed.data.maxSubAgents,
            emit,
          );
        }
      } catch (err) {
        emit({
          type: "error",
          message:
            err instanceof Error
              ? err.message
              : "Unexpected error during research run",
          timestamp: new Date().toISOString(),
        });
      } finally {
        await Promise.allSettled(writes);
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
