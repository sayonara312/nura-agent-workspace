"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Layers,
  Loader2,
  ShieldAlert,
  Sparkles,
  XCircle,
} from "lucide-react";
import { TraceWaterfall } from "@/components/trace-waterfall";
import { formatDuration, type RunTraceDetail } from "./types";

type StageKey = "plan" | "researcher" | "critique" | "synthesize" | "eval";
type NodeStatus = "ok" | "running" | "warn" | "failed" | "pending";

interface StageModel {
  key: StageKey;
  label: string;
  role: string;
  status: NodeStatus;
  latencyMs: number;
  fallbacks: number;
  model: string | null;
  provider: string | null;
  tokens: number;
  costUsd: number;
  stepsCount: number;
  summaryLine: string;
  rawPayload: unknown;
}

const NODE_STYLE: Record<NodeStatus, string> = {
  ok: "border-accent-border bg-accent-soft/50 text-ink",
  running: "border-accent bg-accent-tint text-ink",
  warn: "border-line-strong bg-warn-soft text-warn-text",
  failed: "border-danger-border bg-danger-soft text-danger-text",
  pending: "border-line bg-surface-subtle text-ink-faint",
};

const PILL_STYLE: Record<NodeStatus, string> = {
  ok: "bg-accent-soft text-accent border-accent-border",
  running: "bg-info-soft text-info-text border-line",
  warn: "bg-warn-soft text-warn-text border-line",
  failed: "bg-danger-soft text-danger-text border-danger-border",
  pending: "bg-surface-sidebar text-ink-faint border-line",
};

function StatusIcon({ status }: { status: NodeStatus }) {
  if (status === "ok") return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-accent" />;
  if (status === "running") return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />;
  if (status === "warn") return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn-text" />;
  if (status === "failed") return <XCircle className="h-3.5 w-3.5 shrink-0 text-danger-text" />;
  return <Layers className="h-3.5 w-3.5 shrink-0 text-ink-placeholder" />;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function PipelineGraph({ run }: { run: RunTraceDetail }) {
  const [viewMode, setViewMode] = useState<"graph" | "waterfall">("graph");
  const [selectedOverride, setSelectedOverride] = useState<{
    runId: string;
    stage: StageKey;
  } | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);

  const stages = useMemo<StageModel[]>(() => {
    const pickTel = (roleName: string) =>
      run.trace.telemetry.filter((t) => t.role === roleName);
    const pickUsage = (roleName: string) =>
      run.trace.usage.filter((u) => u.agentRole === roleName);
    const pickSteps = (stepName: "plan" | "researcher" | "critique" | "synthesize") =>
      run.steps.filter((s) => s.stepName === stepName);

    const buildStage = (
      key: "plan" | "researcher" | "critique" | "synthesize",
      label: string,
      role: string,
      summaryFallback: string,
    ): StageModel => {
      const steps = pickSteps(key);
      const tels = pickTel(role);
      const usages = pickUsage(role);
      const latencyMs = tels.reduce((sum, t) => sum + t.latencyMs, 0);
      const fallbacks = tels.reduce((sum, t) => sum + t.fallbacksUsed, 0);
      const tokens = usages.reduce(
        (sum, u) => sum + u.estimatedInputTokens + u.estimatedOutputTokens,
        0,
      );
      const costUsd = usages.reduce(
        (sum, u) => sum + (Number(u.estimatedCostUsd) || 0),
        0,
      );
      const hasFailedStep = steps.some((s) => s.status === "failed");
      const hasFailedTel = tels.some((t) => t.outcome !== "ok" || Boolean(t.errorClass));
      const hasRunning = steps.some((s) => s.status === "running") && !steps.some((s) => s.status === "done");

      let status: NodeStatus = "pending";
      if (hasFailedStep || (hasFailedTel && !steps.some((s) => s.status === "done"))) {
        status = "failed";
      } else if (hasRunning) {
        status = "running";
      } else if (steps.some((s) => s.status === "done") || tels.some((t) => t.outcome === "ok")) {
        status = fallbacks > 0 || hasFailedTel ? "warn" : "ok";
      }

      const lastTel = tels[tels.length - 1];
      return {
        key,
        label,
        role,
        status,
        latencyMs,
        fallbacks,
        model: lastTel?.model ?? usages[usages.length - 1]?.model ?? null,
        provider: lastTel?.providerId ?? null,
        tokens,
        costUsd: Number(costUsd.toFixed(6)),
        stepsCount: steps.length,
        summaryLine: summaryFallback,
        rawPayload: { steps, telemetry: tels, usage: usages },
      };
    };

    const subQueryCount = run.plan?.subQueries?.length ?? 0;
    const researcherDoneCount = new Set(
      pickSteps("researcher")
        .filter((s) => s.status === "done")
        .map((s) => s.subQueryId ?? s.id),
    ).size;
    const critiqueScore = run.critique?.score;
    const citationCount = run.citations?.length ?? run.report?.citations?.length ?? 0;

    let evalStatus: NodeStatus = "pending";
    const unsupportedCount = run.tier2Eval?.unsupportedClaims.length ?? 0;
    if (run.eval) {
      if (run.eval.verdict === "fail") evalStatus = "failed";
      else if (run.eval.verdict === "warn" || unsupportedCount > 0) evalStatus = "warn";
      else evalStatus = "ok";
    }

    const evalSummary = run.eval
      ? `Tier-1: ${run.eval.overallScore} (${run.eval.verdict.toUpperCase()})${
          run.tier2Eval?.groundednessScore !== null && run.tier2Eval?.groundednessScore !== undefined
            ? ` · Judge: ${run.tier2Eval.groundednessScore}`
            : ""
        }`
      : "Chưa có eval";

    return [
      buildStage(
        "plan",
        "1. Plan",
        "orchestrator",
        subQueryCount > 0 ? `${subQueryCount} câu hỏi con` : "Chưa lập kế hoạch",
      ),
      buildStage(
        "researcher",
        "2. Researcher",
        "researcher",
        researcherDoneCount > 0
          ? `${researcherDoneCount} nhánh hoàn tất`
          : subQueryCount > 0
            ? `0/${subQueryCount} nhánh`
            : "Chưa chạy",
      ),
      buildStage(
        "critique",
        "3. Critique",
        "critic",
        critiqueScore !== undefined ? `Điểm ${critiqueScore}/10` : "Chưa phản biện",
      ),
      buildStage(
        "synthesize",
        "4. Synthesize",
        "synthesizer",
        run.report ? `${citationCount} trích dẫn` : run.errorMessage ? "Lỗi tổng hợp" : "Chưa có báo cáo",
      ),
      {
        key: "eval",
        label: "5. Eval & Judge",
        role: "verifier",
        status: evalStatus,
        latencyMs: 0,
        fallbacks: 0,
        model: run.tier2Eval?.mode === "llm" ? "llm-judge" : "deterministic",
        provider: null,
        tokens: 0,
        costUsd: 0,
        stepsCount: run.eval ? 1 : 0,
        summaryLine: evalSummary,
        rawPayload: { eval: run.eval, tier2Eval: run.tier2Eval },
      },
    ];
  }, [run]);

  const defaultStage = useMemo<StageKey>(() => {
    const firstFailed = stages.find((s) => s.status === "failed");
    if (firstFailed) return firstFailed.key;
    const firstWarn = stages.find((s) => s.status === "warn");
    if (firstWarn) return firstWarn.key;
    const firstFallback = stages.find((s) => s.fallbacks > 0);
    if (firstFallback) return firstFallback.key;
    return run.report ? "eval" : "plan";
  }, [stages, run.report]);

  const selectedStageKey =
    selectedOverride && selectedOverride.runId === run.id
      ? selectedOverride.stage
      : defaultStage;
  const activeStage = stages.find((s) => s.key === selectedStageKey) ?? stages[0];

  const researcherBranches = useMemo(() => {
    const map = new Map<
      string,
      { id: string; status: string; summary: string; findingsCount: number; citationsCount: number }
    >();
    for (const s of run.steps.filter((st) => st.stepName === "researcher")) {
      const key = s.subQueryId ?? s.id;
      const payload = asRecord(s.payload);
      const findings = Array.isArray(payload?.findings) ? payload.findings.length : 0;
      const citations = Array.isArray(payload?.citations) ? payload.citations.length : 0;
      const summary =
        typeof payload?.summary === "string"
          ? payload.summary
          : typeof payload?.error === "string"
            ? payload.error
            : "";
      map.set(key, {
        id: key,
        status: s.status,
        summary,
        findingsCount: findings,
        citationsCount: citations,
      });
    }
    return Array.from(map.values());
  }, [run.steps]);

  return (
    <div className="space-y-3">
      {/* Switcher bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-line bg-surface-subtle p-0.5">
          <button
            type="button"
            onClick={() => setViewMode("graph")}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
              viewMode === "graph"
                ? "bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-line"
                : "text-ink-faint hover:text-ink"
            }`}
          >
            <GitBranch className="h-3 w-3" />
            Sơ đồ Pipeline
          </button>
          <button
            type="button"
            onClick={() => setViewMode("waterfall")}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
              viewMode === "waterfall"
                ? "bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-line"
                : "text-ink-faint hover:text-ink"
            }`}
          >
            <Layers className="h-3 w-3" />
            Waterfall
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums text-ink-faint">
          <span>{run.steps.length} steps</span>
          <span>·</span>
          <span>{run.trace.telemetry.length} LLM calls</span>
          <span>·</span>
          <span>${run.trace.totalCostUsd.toFixed(4)}</span>
        </div>
      </div>

      {viewMode === "waterfall" ? (
        <TraceWaterfall
          runCreatedAt={run.createdAt}
          runUpdatedAt={run.updatedAt}
          steps={run.steps}
          telemetry={run.trace.telemetry}
        />
      ) : (
        <div className="space-y-3">
          {/* Interactive 5-stage horizontal pipeline strip */}
          <div className="overflow-x-auto rounded-lg border border-line bg-surface-subtle p-3">
            <div className="flex min-w-[640px] items-stretch gap-2">
              {stages.map((stage, idx) => {
                const selected = stage.key === activeStage.key;
                return (
                  <div key={stage.key} className="flex flex-1 items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedOverride({ runId: run.id, stage: stage.key })
                      }
                      className={`flex min-w-0 flex-1 flex-col rounded-lg border p-2.5 text-left transition-all ${
                        NODE_STYLE[stage.status]
                      } ${
                        selected
                          ? "ring-2 ring-accent ring-offset-1 ring-offset-surface-subtle"
                          : "hover:border-line-strong"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-[11px] font-semibold">
                          {stage.label}
                        </span>
                        <StatusIcon status={stage.status} />
                      </div>
                      <p className="mt-1 truncate text-[10.5px] text-ink-muted">
                        {stage.summaryLine}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[9.5px] tabular-nums text-ink-faint">
                        {stage.latencyMs > 0 && (
                          <span>{formatDuration(stage.latencyMs)}</span>
                        )}
                        {stage.fallbacks > 0 && (
                          <span className="rounded bg-warn-soft px-1 text-warn-text">
                            fb:{stage.fallbacks}
                          </span>
                        )}
                      </div>
                    </button>
                    {idx < stages.length - 1 && (
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ink-placeholder" />
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Structured Step Inspector */}
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-subtle px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <StatusIcon status={activeStage.status} />
                <span className="text-xs font-semibold text-ink">
                  {activeStage.label}
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase ${PILL_STYLE[activeStage.status]}`}
                >
                  {activeStage.status}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums text-ink-faint">
                {activeStage.model && (
                  <span className="rounded bg-surface px-1.5 py-0.5 text-ink-muted ring-1 ring-line">
                    {activeStage.provider
                      ? `${activeStage.provider}/${activeStage.model}`
                      : activeStage.model}
                  </span>
                )}
                {activeStage.latencyMs > 0 && (
                  <span>{formatDuration(activeStage.latencyMs)}</span>
                )}
                {activeStage.tokens > 0 && <span>{activeStage.tokens} tok</span>}
                {activeStage.costUsd > 0 && (
                  <span>${activeStage.costUsd.toFixed(4)}</span>
                )}
              </div>
            </div>

            <div className="space-y-3 p-4 text-xs">
              {run.errorMessage &&
                (activeStage.key === "synthesize" || activeStage.status === "failed") && (
                  <div className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-danger-text">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>{run.errorCode ?? "RUN_ERROR"}</span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap">{run.errorMessage}</p>
                  </div>
                )}

              {activeStage.key === "plan" && (
                <div className="space-y-2">
                  {run.plan?.goal && (
                    <div>
                      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">
                        Mục tiêu
                      </div>
                      <p className="mt-0.5 text-ink-body">{run.plan.goal}</p>
                    </div>
                  )}
                  {run.plan?.subQueries && run.plan.subQueries.length > 0 ? (
                    <div>
                      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">
                        Câu hỏi con ({run.plan.subQueries.length})
                      </div>
                      <ol className="mt-1 space-y-1.5">
                        {run.plan.subQueries.map((sq, i) => (
                          <li
                            key={sq.id || i}
                            className="flex items-start gap-2 rounded-md border border-line-subtle bg-surface-subtle px-2.5 py-1.5"
                          >
                            <span className="shrink-0 font-mono text-[10px] font-semibold text-accent">
                              {sq.id || `Q${i + 1}`}
                            </span>
                            <span className="min-w-0 flex-1 text-ink-body">
                              {sq.question}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  ) : (
                    <p className="text-ink-faint">Chưa có dữ liệu kế hoạch được lưu.</p>
                  )}
                </div>
              )}

              {activeStage.key === "researcher" && (
                <div className="space-y-2">
                  {researcherBranches.length === 0 ? (
                    <p className="text-ink-faint">Chưa có bước researcher nào được ghi.</p>
                  ) : (
                    researcherBranches.map((branch) => (
                      <div
                        key={branch.id}
                        className="rounded-md border border-line-subtle bg-surface-subtle px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[10.5px] font-semibold text-ink">
                            {branch.id}
                          </span>
                          <div className="flex items-center gap-2 font-mono text-[10px] tabular-nums text-ink-faint">
                            <span>{branch.findingsCount} findings</span>
                            <span>{branch.citationsCount} cites</span>
                            <span
                              className={`rounded px-1.5 py-0.5 uppercase ${
                                branch.status === "failed"
                                  ? "bg-danger-soft text-danger-text"
                                  : branch.status === "done"
                                    ? "bg-accent-soft text-accent"
                                    : "bg-surface-active text-ink-muted"
                              }`}
                            >
                              {branch.status}
                            </span>
                          </div>
                        </div>
                        {branch.summary && (
                          <p className="mt-1 line-clamp-3 text-ink-muted">
                            {branch.summary}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeStage.key === "critique" && (
                <div className="space-y-2">
                  {run.critique ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-surface-subtle px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink ring-1 ring-line">
                          Score: {run.critique.score ?? "—"}/10
                        </span>
                        <span className="text-ink-muted">
                          Cần tìm thêm:{" "}
                          <strong>
                            {run.critique.needsMoreResearch ? "Có" : "Không"}
                          </strong>
                        </span>
                      </div>
                      {run.critique.notes && (
                        <p className="text-ink-body">{run.critique.notes}</p>
                      )}
                      {(run.critique.gaps?.length ?? 0) > 0 && (
                        <div>
                          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">
                            Lỗ hổng phát hiện
                          </div>
                          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink-muted">
                            {run.critique.gaps!.map((g, i) => (
                              <li key={i}>{g}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {(run.critique.followUpQueries?.length ?? 0) > 0 && (
                        <div>
                          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">
                            Câu hỏi bổ sung
                          </div>
                          <ul className="mt-1 space-y-1">
                            {run.critique.followUpQueries!.map((fq, i) => (
                              <li
                                key={i}
                                className="rounded border border-line-subtle bg-surface-subtle px-2.5 py-1 text-ink-body"
                              >
                                {fq.question}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="text-ink-faint">Chưa có dữ liệu phản biện.</p>
                  )}
                </div>
              )}

              {activeStage.key === "synthesize" && (
                <div className="space-y-2">
                  {run.report ? (
                    <>
                      <div className="font-semibold text-ink">{run.report.title}</div>
                      <p className="text-ink-body">{run.report.executiveSummary}</p>
                      <div className="flex flex-wrap gap-2 font-mono text-[10px] tabular-nums text-ink-faint">
                        <span>{run.report.sections.length} sections</span>
                        <span>·</span>
                        <span>{run.report.keyTakeaways.length} takeaways</span>
                        <span>·</span>
                        <span>
                          {run.citations?.length ?? run.report.citations?.length ?? 0}{" "}
                          citations
                        </span>
                      </div>
                    </>
                  ) : (
                    <p className="text-ink-faint">Chưa có báo cáo tổng hợp.</p>
                  )}
                </div>
              )}

              {activeStage.key === "eval" && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {run.eval ? (
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10.5px] font-semibold uppercase tabular-nums ${
                          run.eval.verdict === "pass"
                            ? "border-accent-border bg-accent-soft text-accent"
                            : run.eval.verdict === "warn"
                              ? "border-line bg-warn-soft text-warn-text"
                              : "border-danger-border bg-danger-soft text-danger-text"
                        }`}
                      >
                        <Sparkles className="h-3 w-3" />
                        Tier-1: {run.eval.overallScore} ({run.eval.verdict})
                      </span>
                    ) : (
                      <span className="text-ink-faint">Chưa có eval Tier-1.</span>
                    )}
                    {run.tier2Eval && (
                      <span className="rounded border border-line bg-surface-subtle px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-muted">
                        Judge ({run.tier2Eval.mode}):{" "}
                        {run.tier2Eval.groundednessScore ?? "n/a"}
                      </span>
                    )}
                  </div>

                  {run.tier2Eval && run.tier2Eval.unsupportedClaims.length > 0 && (
                    <div className="rounded-md border border-line bg-warn-soft px-3 py-2 text-warn-text">
                      <div className="font-semibold">
                        Claim thiếu nguồn ({run.tier2Eval.unsupportedClaims.length})
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {run.tier2Eval.unsupportedClaims.map((claim, i) => (
                          <li key={i}>{claim}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* Collapsed raw JSON by default */}
              <div className="border-t border-line-subtle pt-2">
                <button
                  type="button"
                  onClick={() => setShowRawJson((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-faint hover:text-ink"
                >
                  {showRawJson ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  Xem JSON thô (đã che secret)
                </button>
                {showRawJson && (
                  <pre className="mt-2 max-h-64 overflow-auto rounded-md border border-line bg-surface-sidebar p-3 font-mono text-[10.5px] leading-relaxed text-ink-muted">
                    {JSON.stringify(activeStage.rawPayload, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
