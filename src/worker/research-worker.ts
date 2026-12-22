import { recordUsage } from "@/db/governance-repository";
import { ensureTelemetryHydrated } from "@/db/telemetry-bootstrap";
import {
  createAgentLesson,
  logResearchStep,
  saveRunCitations,
  updateRunCheckpoint,
} from "@/db/repository";
import { BudgetExceededError } from "@/mastra/governance/budget";
import { evaluateReport } from "@/mastra/evals/report-scorer";
import { estimateCostUsd } from "@/mastra/models/pricing";
import { runDeepResearchWithEvents } from "@/mastra/workflows/deep-research";
import type { ResearchStreamEvent } from "@/mastra/schemas/research";

export interface ResearchJobPayload {
  runId: string;
  query: string;
  maxSubAgents: number;
  mode: "live" | "demo";
  role?: string;
  allowedMcpServers?: string[];
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function persistEvent(
  runId: string,
  event: ResearchStreamEvent,
  mode: "live" | "demo",
) {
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
    case "status":
      if (event.step === "critique") {
        await updateRunCheckpoint(runId, { status: "critiquing" });
      } else if (event.step === "synthesize") {
        await updateRunCheckpoint(runId, { status: "synthesizing" });
      }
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
    case "report": {
      await saveRunCitations(runId, event.data.citations);
      await updateRunCheckpoint(runId, {
        status: "completed",
        report: event.data,
      });
      const evalResult = evaluateReport(event.data);
      if (mode === "live") {
        // Per-step usage is recorded live via onUsage callback during execution.
      }
      await logResearchStep({
        runId,
        stepName: "synthesize",
        status: "done",
        payload: {
          title: event.data.title,
          citationsCount: event.data.citations.length,
          evalScore: evalResult.overallScore,
          evalVerdict: evalResult.verdict,
        },
      });
      if (evalResult.hallucinatedIds.length > 0) {
        await createAgentLesson({
          domain: "citation-integrity",
          kind: "lesson",
          title: `Tránh bịa mã trích dẫn (${evalResult.hallucinatedIds.join(", ")})`,
          failurePattern: `Báo cáo chứa mã nguồn không tồn tại trong store: ${evalResult.hallucinatedIds.join(", ")}`,
          lessonRule:
            "Chỉ trích dẫn [C#] nằm chính xác trong danh sách citations được cung cấp; nếu thiếu bằng chứng hãy ghi rõ limitation.",
          status: "draft",
          sourceRunId: runId,
        });
      }
      if (evalResult.uncitedSections.length > 0) {
        await createAgentLesson({
          domain: "citation-coverage",
          kind: "skill_draft",
          title: "Bổ sung trích dẫn cho mọi section phân tích",
          failurePattern: `Các mục thiếu dẫn chứng: ${evalResult.uncitedSections.join(", ")}`,
          lessonRule:
            "Mỗi heading trong báo cáo cuối phải có ít nhất 1 mã [C#] đối chiếu trực tiếp với nguồn đã xác thực.",
          status: "draft",
          sourceRunId: runId,
        });
      }
      if (evalResult.duplicateUrls.length > 0) {
        await createAgentLesson({
          domain: "url-hygiene",
          kind: "lesson",
          title: "Khử trùng URL nguồn trước khi tổng hợp",
          failurePattern: `Phát hiện ${evalResult.duplicateUrls.length} URL trùng lặp trong danh sách nguồn.`,
          lessonRule:
            "Chuẩn hóa URL (bỏ trailing slash / query tracking) trước khi gộp citations từ các sub-researcher.",
          status: "draft",
          sourceRunId: runId,
        });
      }
      break;
    }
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

async function runDemoJob(
  query: string,
  maxSubAgents: number,
  emit: (event: ResearchStreamEvent) => void,
) {
  const now = () => new Date().toISOString();

  emit({
    type: "status",
    step: "plan",
    message: "Background worker is planning research tracks…",
    timestamp: now(),
  });
  await delay(600);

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
      scope: "Chế độ background worker mô phỏng (thêm API keys để chạy live).",
      subQueries,
    },
    timestamp: now(),
  });
  await delay(500);

  await Promise.all(
    subQueries.map(async (sq, idx) => {
      emit({
        type: "researcher_start",
        subQueryId: sq.id,
        question: sq.question,
        timestamp: now(),
      });
      await delay(900 + idx * 500);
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
    message: "Critic Agent đang kiểm tra độ phủ bằng chứng…",
    timestamp: now(),
  });
  await delay(700);

  emit({
    type: "critique",
    round: 1,
    data: {
      isSufficient: true,
      score: 92,
      strengths: [
        "Tách biệt hoàn toàn HTTP request (202 Accepted) khỏi tiến trình chạy agent nền.",
        "Lưu checkpoint theo từng bước giúp refresh trang vẫn khôi phục nguyên trạng thái.",
      ],
      gaps: [
        "Đang chạy local in-process queue — khi deploy serverless production, đổi QUEUE_PROVIDER sang Inngest/Trigger.dev.",
      ],
      followUpQueries: [],
    },
    timestamp: now(),
  });

  emit({
    type: "status",
    step: "synthesize",
    message: "Synthesizer Agent đang biên tập báo cáo…",
    timestamp: now(),
  });
  await delay(700);

  emit({
    type: "report",
    mode: "demo",
    data: {
      title: `Báo cáo Background Worker: ${query}`,
      executiveSummary:
        "Phiên nghiên cứu này đã được thực thi **bất đồng bộ ở nền** sau khi `POST /api/research` trả về `202 Accepted`. Bạn có thể tải lại trang hoặc mở lại từ mục **Lịch sử** bất cứ lúc nào vì mọi checkpoint đều đã ghi vào database.",
      sections: [
        {
          heading: "1. Tách biệt Submission và Execution",
          bodyMarkdown:
            "API endpoint chỉ tạo bản ghi `queued` và đẩy job vào queue rồi trả `runId` ngay lập tức, tránh giữ kết nối HTTP dài dễ bị timeout trên serverless [C1].",
        },
        {
          heading: "2. Checkpoint & Tự phục hồi trên UI",
          bodyMarkdown:
            "Worker cập nhật trạng thái (`planning → researching → critiquing → synthesizing → completed`) và lưu từng bước vào `research_steps`. UI theo dõi qua `GET /api/runs/[id]` nên dù người dùng đóng tab vẫn không mất tiến độ [C2].",
        },
      ],
      keyTakeaways: [
        "`POST /api/research` trả `202 Accepted` trong vài mili-giây.",
        "Giao diện tự khôi phục phiên đang chạy qua query param `?run=<id>`.",
        "Sẵn interface `enqueueResearchJob()` để cắm Inngest hoặc Trigger.dev mà không sửa UI.",
      ],
      limitations: [
        "Local queue chạy trong cùng process Node.js — phù hợp dev/VPS, nhưng trên Vercel Serverless cần worker ngoài (Inngest / Trigger.dev).",
      ],
      citations: [
        {
          id: "C1",
          title: "Mastra Core Documentation — Workflows & Durable Execution",
          url: "https://mastra.ai/docs/workflows/overview",
          snippet:
            "Decouple multi-step agent workflows from HTTP requests with snapshots, checkpoints, and durable runners.",
          publishedDate: "2026",
        },
        {
          id: "C2",
          title: "Inngest / Trigger.dev — Durable Background Jobs for AI Agents",
          url: "https://www.inngest.com/docs",
          snippet:
            "Run long-lived multi-step functions reliably with automatic retries and state persistence.",
          publishedDate: "2026",
        },
      ],
    },
    timestamp: now(),
  });
}

/**
 * Executes one research job from start to finish, persisting every checkpoint
 * sequentially so concurrent parallel sub-agents never race on DB status.
 */
export async function executeResearchJob(
  payload: ResearchJobPayload,
): Promise<void> {
  await ensureTelemetryHydrated();
  await updateRunCheckpoint(payload.runId, { status: "planning" });

  let writeChain = Promise.resolve();
  const emit = (event: ResearchStreamEvent) => {
    writeChain = writeChain
      .then(() => persistEvent(payload.runId, event, payload.mode))
      .catch((err) => {
        console.error("[worker] failed to persist checkpoint:", err);
      });
  };

  try {
    if (payload.mode === "live") {
      await runDeepResearchWithEvents(
        payload.query,
        payload.maxSubAgents,
        emit,
        {
          allowedMcpServers: payload.allowedMcpServers,
          runId: payload.runId,
          actorRole: payload.role,
          onUsage: (u) => {
            writeChain = writeChain
              .then(() =>
                recordUsage({
                  runId: payload.runId,
                  agentRole: u.agentRole,
                  model: u.model,
                  estimatedInputTokens: u.inputTokens,
                  estimatedOutputTokens: u.outputTokens,
                  estimatedCostUsd: estimateCostUsd(u.model, u.inputTokens, u.outputTokens),
                }),
              )
              .catch((err) => {
                console.error("[worker] failed to persist step usage:", err);
              });
          },
        },
      );
    } else {
      await runDemoJob(payload.query, payload.maxSubAgents, emit);
    }
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      await logResearchStep({
        runId: payload.runId,
        stepName: "synthesize",
        status: "failed",
        payload: {
          reason: "budget_exceeded",
          rule: err.rule,
          currentValue: err.currentValue,
          limitValue: err.limitValue,
          approvalRequestId: err.approvalRequestId,
        },
      });
    }
    emit({
      type: "error",
      message:
        err instanceof Error
          ? err.message
          : "Unexpected error inside background research worker",
      timestamp: new Date().toISOString(),
    });
  } finally {
    await writeChain;
  }
}
