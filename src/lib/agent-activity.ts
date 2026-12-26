export type AgentActivityStatus = "pending" | "running" | "done" | "warn" | "failed";

export interface AgentActivityStep {
  label: string;
  detail?: string | null;
  status: AgentActivityStatus;
  durationMs?: number | null;
}

export interface AgentActivityRecord {
  kind: "tool_agent" | "deep_research" | "direct_agent" | "channel_reply";
  status: "running" | "completed" | "failed" | "cancelled";
  summaryLine: string;
  durationMs?: number | null;
  costUsd?: number | null;
  fallbacksUsed?: number;
  modelUsed?: string | null;
  providerId?: string | null;
  errorMessage?: string | null;
  steps: AgentActivityStep[];
}

export interface RunActivityInput {
  id: string;
  status: string;
  errorMessage?: string | null;
  errorCode?: string | null;
  plan?: {
    subQueries?: Array<{ id?: string; question?: string }>;
  } | null;
  critique?: {
    score?: number;
    needsMoreResearch?: boolean;
    gaps?: string[];
  } | null;
  report?: {
    title?: string;
    sections?: Array<unknown>;
    citations?: Array<unknown>;
  } | null;
  steps?: Array<{
    stepName: string;
    subQueryId?: string | null;
    status: "running" | "done" | "failed";
    payload?: unknown;
  }> | null;
  eval?: { overallScore: number; verdict: "pass" | "warn" | "fail" } | null;
  tier2Eval?: {
    mode: string;
    groundednessScore?: number | null;
    unsupportedClaims?: Array<unknown>;
  } | null;
  telemetrySummary?: {
    totalLatencyMs: number;
    totalFallbacks: number;
    totalCostUsd: number;
    lastModel?: string | null;
    lastProviderId?: string | null;
    pendingApprovals?: number;
  } | null;
}

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "planning",
  "researching",
  "critiquing",
  "synthesizing",
]);

function mapStepStatus(s: "running" | "done" | "failed"): AgentActivityStatus {
  if (s === "done") return "done";
  if (s === "failed") return "failed";
  return "running";
}

type RawStepItem = {
  stepName: string;
  subQueryId?: string | null;
  status: "running" | "done" | "failed";
  payload?: unknown;
};

const STEP_STATUS_PRECEDENCE: Record<"running" | "done" | "failed", number> = {
  running: 1,
  done: 2,
  failed: 3,
};

/**
 * `research_steps` is append-only: each sub-query writes separate `running` and
 * `done`/`failed` rows sharing the same `subQueryId`. Collapse by key keeping
 * the most terminal status (`failed` > `done` > `running`).
 */
function collapseStageSteps(items: RawStepItem[]): RawStepItem[] {
  const byKey = new Map<string, RawStepItem>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const key = item.subQueryId ? `sq:${item.subQueryId}` : `main:${item.stepName}`;
    const prev = byKey.get(key);
    if (
      !prev ||
      STEP_STATUS_PRECEDENCE[item.status] >= STEP_STATUS_PRECEDENCE[prev.status]
    ) {
      byKey.set(key, item);
    }
  }
  return Array.from(byKey.values());
}

function finalizeStepStatus(
  status: AgentActivityStatus,
  runStatus: string,
  isActive: boolean,
): AgentActivityStatus {
  if (isActive || status !== "running") return status;
  if (runStatus === "failed") return "failed";
  return "warn";
}

function summarizeStageStatus(
  items: RawStepItem[],
): AgentActivityStatus {
  if (items.length === 0) return "pending";
  if (items.some((i) => i.status === "failed")) return "failed";
  if (items.some((i) => i.status === "running")) return "running";
  return "done";
}

export function buildRunActivity(run: RunActivityInput): AgentActivityRecord {
  const rawSteps = Array.isArray(run.steps) ? run.steps : [];
  const planSteps = collapseStageSteps(rawSteps.filter((s) => s.stepName === "plan"));
  const researchSteps = collapseStageSteps(
    rawSteps.filter((s) => s.stepName === "researcher"),
  );
  const critiqueSteps = collapseStageSteps(
    rawSteps.filter((s) => s.stepName === "critique"),
  );
  const synthSteps = collapseStageSteps(
    rawSteps.filter((s) => s.stepName === "synthesize"),
  );
  const isActive = ACTIVE_RUN_STATUSES.has(run.status);

  const steps: AgentActivityStep[] = [];

  // 1. Plan
  const planCount = run.plan?.subQueries?.length ?? 0;
  if (planSteps.length > 0 || run.status === "planning" || run.status === "queued") {
    const rawStatus =
      planSteps.length > 0
        ? summarizeStageStatus(planSteps)
        : run.status === "planning"
          ? "running"
          : "pending";
    const status = finalizeStepStatus(rawStatus, run.status, isActive);
    steps.push({
      label: "Lập kế hoạch nghiên cứu",
      detail:
        planCount > 0
          ? `${planCount} câu hỏi phụ`
          : run.status === "queued"
            ? "Đang chờ trong hàng đợi"
            : null,
      status,
    });
  }

  // 2. Research sub-queries
  if (researchSteps.length > 0 || run.status === "researching") {
    const doneCount = researchSteps.filter((s) => s.status === "done").length;
    const failedCount = researchSteps.filter((s) => s.status === "failed").length;
    const totalCount = Math.max(planCount, researchSteps.length);
    const rawStatus =
      researchSteps.length > 0
        ? failedCount > 0 && doneCount === 0
          ? "failed"
          : failedCount > 0
            ? "warn"
            : summarizeStageStatus(researchSteps)
        : "running";
    const status = finalizeStepStatus(rawStatus, run.status, isActive);
    steps.push({
      label: "Tìm kiếm & thu thập nguồn",
      detail:
        totalCount > 0
          ? `${doneCount}/${totalCount} nhánh${failedCount > 0 ? ` · ${failedCount} lỗi` : ""}`
          : "Đang xử lý câu hỏi phụ…",
      status,
    });
  }

  // 3. Critique
  if (critiqueSteps.length > 0 || run.status === "critiquing") {
    const rawStatus =
      critiqueSteps.length > 0 ? summarizeStageStatus(critiqueSteps) : "running";
    const status = finalizeStepStatus(rawStatus, run.status, isActive);
    const scoreText =
      typeof run.critique?.score === "number"
        ? `Điểm tự kiểm: ${run.critique.score}`
        : null;
    steps.push({
      label: "Phản biện & kiểm tra lỗ hổng",
      detail:
        scoreText ??
        (run.critique?.needsMoreResearch ? "Cần bổ sung dữ liệu" : null),
      status,
    });
  }

  // 4. Synthesize
  if (synthSteps.length > 0 || run.status === "synthesizing" || run.report) {
    const rawStatus =
      synthSteps.length > 0
        ? summarizeStageStatus(synthSteps)
        : run.report
          ? "done"
          : "running";
    const status = finalizeStepStatus(rawStatus, run.status, isActive);
    const citCount = run.report?.citations?.length ?? 0;
    const secCount = run.report?.sections?.length ?? 0;
    steps.push({
      label: "Tổng hợp báo cáo",
      detail:
        run.report
          ? `${secCount} mục · ${citCount} nguồn trích dẫn`
          : null,
      status,
    });
  }

  // 5. Eval / Judge
  if (run.eval) {
    steps.push({
      label: "Kiểm tra trích dẫn & chất lượng",
      detail: `eval ${run.eval.overallScore} (${run.eval.verdict.toUpperCase()})${
        run.tier2Eval?.mode === "llm" &&
        typeof run.tier2Eval.groundednessScore === "number"
          ? ` · judge ${run.tier2Eval.groundednessScore}`
          : ""
      }`,
      status:
        run.eval.verdict === "fail"
          ? "failed"
          : run.eval.verdict === "warn"
            ? "warn"
            : "done",
    });
  }

  // 6. Pending approvals
  if ((run.telemetrySummary?.pendingApprovals ?? 0) > 0) {
    steps.push({
      label: "Đang chờ phê duyệt",
      detail: `${run.telemetrySummary?.pendingApprovals} yêu cầu`,
      status: "warn",
    });
  }

  // 7. Fallback notice
  if ((run.telemetrySummary?.totalFallbacks ?? 0) > 0) {
    steps.push({
      label: "Chuyển dự phòng model",
      detail: `${run.telemetrySummary?.totalFallbacks} lần fallback`,
      status: "warn",
    });
  }

  // Fallback step if run failed before creating steps
  if (steps.length === 0) {
    steps.push({
      label:
        run.status === "failed"
          ? "Thực thi thất bại"
          : run.status === "cancelled"
            ? "Đã hủy run"
            : "Đang khởi tạo tác vụ",
      detail: run.errorCode ?? run.errorMessage ?? null,
      status:
        run.status === "failed"
          ? "failed"
          : run.status === "cancelled"
            ? "warn"
            : mapStepStatus("running"),
    });
  }

  let status: AgentActivityRecord["status"] = "completed";
  if (isActive) status = "running";
  else if (run.status === "failed") status = "failed";
  else if (run.status === "cancelled") status = "cancelled";

  const activeStep = steps.find((s) => s.status === "running");
  const failedStep = steps.find((s) => s.status === "failed");
  const doneSteps = steps.filter((s) => s.status === "done" || s.status === "warn").length;

  let summaryLine = `Đã hoàn thành ${doneSteps} bước`;
  if (status === "running") {
    summaryLine = activeStep
      ? `${activeStep.label}${activeStep.detail ? ` · ${activeStep.detail}` : ""}…`
      : `Đang xử lý (${run.status})…`;
  } else if (status === "failed") {
    summaryLine = failedStep
      ? `Lỗi ở bước: ${failedStep.label}`
      : "Tác vụ thất bại";
  } else if (status === "cancelled") {
    summaryLine = "Tác vụ đã bị hủy";
  }

  return {
    kind: "deep_research",
    status,
    summaryLine,
    durationMs: run.telemetrySummary?.totalLatencyMs ?? null,
    costUsd: run.telemetrySummary?.totalCostUsd ?? null,
    fallbacksUsed: run.telemetrySummary?.totalFallbacks ?? 0,
    modelUsed: run.telemetrySummary?.lastModel ?? null,
    providerId: run.telemetrySummary?.lastProviderId ?? null,
    errorMessage: run.errorMessage ?? null,
    steps,
  };
}

export function isAgentActivityRecord(value: unknown): value is AgentActivityRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.status === "string" &&
    typeof obj.summaryLine === "string" &&
    Array.isArray(obj.steps)
  );
}
