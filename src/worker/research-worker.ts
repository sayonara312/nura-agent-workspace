import { isRunCancelled, recordUsage } from "@/db/governance-repository";
import { ensureTelemetryHydrated } from "@/db/telemetry-bootstrap";
import {
  createAgentLesson,
  logResearchStep,
  saveRunCitations,
  updateRunCheckpoint,
} from "@/db/repository";
import type { ChannelPlatform } from "@/mastra/auth/capabilities";
import { BudgetExceededError } from "@/mastra/governance/budget";
import type { AgentRoleKey } from "@/mastra/models/config";
import { evaluateReport } from "@/mastra/evals/report-scorer";
import { judgeNewsItems, judgeReportGroundedness } from "@/mastra/evals/llm-judge";
import type { Tier2JudgeSummary } from "@/lib/run-diagnostics";
import { estimateCostUsd } from "@/mastra/models/pricing";
import { sanitizeUserFacingOutput } from "@/mastra/security/prompt-guard";
import { RunCancelledError, runDeepResearchWithEvents } from "@/mastra/workflows/deep-research";
import { clearLocalRun, registerLocalRun } from "./run-abort-registry";
import type { ResearchStreamEvent } from "@/mastra/schemas/research";

export interface ResearchJobPayload {
  runId: string;
  query: string;
  maxSubAgents: number;
  mode: "live";
  role?: string;
  agentId?: string;
  platform?: ChannelPlatform;
  connectionId?: string;
  allowedMcpServers?: string[];
  allowedTools?: string[];
  allowedSkills?: string[];
  allowDynamicSubAgents?: boolean;
  capabilityGrantId?: string;
  /** Agent profile settings; only chat runs have an agent. */
  rolePrompt?: string;
  modelRole?: AgentRoleKey;
  tokenBudget?: number;
}

async function persistEvent(
  runId: string,
  event: ResearchStreamEvent,
  mode: "live",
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
    case "researcher_failed":
      await logResearchStep({
        runId,
        stepName: "researcher",
        subQueryId: event.subQueryId,
        status: "failed",
        payload: {
          question: event.question,
          error: event.error,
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
      // Tier-2 semantic groundedness audit (non-blocking for completed report status).
      let tier2Summary: Tier2JudgeSummary;
      let tier2Status: "done" | "failed" = "done";
      try {
        const judgeResult = await judgeReportGroundedness(event.data);
        tier2Summary = {
          mode: judgeResult.mode,
          groundednessScore:
            judgeResult.mode === "llm"
              ? Math.max(0, Math.min(100, Math.round(judgeResult.groundednessScore)))
              : null,
          unsupportedClaims: judgeResult.unsupportedClaims,
          reasoning: sanitizeUserFacingOutput(judgeResult.reasoning, {
            fallback: "",
          }).sanitized,
        };
      } catch (err) {
        tier2Status = "failed";
        tier2Summary = {
          mode: "error",
          groundednessScore: null,
          unsupportedClaims: [],
          reasoning: sanitizeUserFacingOutput(
            err instanceof Error ? err.message : "Tier-2 judge failed.",
            { fallback: "Tier-2 groundedness judge failed." },
          ).sanitized,
        };
      }
      // News brief only (null otherwise); runs even when the whole-report judge failed.
      const newsItemCheck = await judgeNewsItems(event.data);
      if (newsItemCheck) {
        const { checkedItems, totalItems, flagged } = newsItemCheck;
        tier2Summary = {
          ...tier2Summary,
          unsupportedClaims: [...tier2Summary.unsupportedClaims, ...flagged],
          reasoning: [
            tier2Summary.reasoning,
            `Kiểm từng tin: đã chấm ${checkedItems}/${totalItems} tin, ${flagged.length} câu không thấy trong đoạn trích nguồn (judge có thể sót hoặc báo nhầm; đoạn trích bị cắt ngắn).`,
          ]
            .filter(Boolean)
            .join(" "),
          newsItemCheck,
        };
      }
      await logResearchStep({
        runId,
        stepName: "synthesize",
        status: tier2Status,
        idempotencyKey: `${runId}:synthesize:tier2-judge:${tier2Status}`,
        payload: {
          kind: "tier2_judge",
          ...tier2Summary,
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

export async function executeResearchJob(
  payload: ResearchJobPayload,
): Promise<void> {
  await ensureTelemetryHydrated();

  if (payload.mode !== "live") {
    const message =
      "Rejected non-live research job: simulated execution paths have been removed (fail-closed).";
    await updateRunCheckpoint(payload.runId, {
      status: "failed",
      errorMessage: message,
    });
    throw new Error(message);
  }

  await updateRunCheckpoint(payload.runId, { status: "planning" });

  let writeChain = Promise.resolve();
  const emit = (event: ResearchStreamEvent) => {
    writeChain = writeChain
      .then(() => persistEvent(payload.runId, event, payload.mode))
      .catch((err) => {
        console.error("[worker] failed to persist checkpoint:", err);
      });
  };

  const controller = registerLocalRun(payload.runId);
  const checkCancelled = () => isRunCancelled(payload.runId);

  try {
    if (controller.signal.aborted || (await checkCancelled())) {
      return;
    }

    await runDeepResearchWithEvents(
      payload.query,
      payload.maxSubAgents,
      emit,
      {
        allowedMcpServers: payload.allowedMcpServers,
        allowedTools: payload.allowedTools,
        allowedSkills: payload.allowedSkills,
        allowDynamicSubAgents: payload.allowDynamicSubAgents,
        agentId: payload.agentId,
        platform: payload.platform,
        connectionId: payload.connectionId,
        runId: payload.runId,
        actorRole: payload.role,
        rolePrompt: payload.rolePrompt,
        modelRole: payload.modelRole,
        tokenBudget: payload.tokenBudget,
        signal: controller.signal,
        isCancelled: checkCancelled,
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
  } catch (err) {
    if (err instanceof RunCancelledError) {
      return;
    }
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
      message: sanitizeUserFacingOutput(
        err instanceof Error
          ? err.message
          : "Unexpected error inside background research worker",
        { fallback: "Research job failed due to an internal error." },
      ).sanitized,
      timestamp: new Date().toISOString(),
    });
  } finally {
    clearLocalRun(payload.runId, controller);
    await writeChain;
  }
}
