"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Clock,
  ExternalLink,
  FileText,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { RichMessageContent } from "@/components/rich-message-content";
import {
  TraceWaterfall,
  type TraceStepItem,
  type TraceTelemetryItem,
} from "@/components/trace-waterfall";
import type {
  LocalQueuePosition,
  NormalizedRunErrorCode,
  Tier2JudgeSummary,
} from "@/lib/run-diagnostics";

interface RunTraceResponse {
  run: {
    id: string;
    query: string;
    mode: "live" | "demo";
    status: string;
    maxSubAgents: number;
    title: string | null;
    errorMessage: string | null;
    errorCode?: NormalizedRunErrorCode | null;
    errorCount?: number;
    errorPenalty?: number;
    reliabilityScore?: number;
    queue?: LocalQueuePosition | null;
    createdAt: string;
    updatedAt: string;
    thread?: { id: string; title: string } | null;
    steps: TraceStepItem[];
    eval: { overallScore: number; verdict: string } | null;
    tier2Eval?: Tier2JudgeSummary | null;
    report?: {
      title: string;
      executiveSummary: string;
      sections: Array<{ heading: string; bodyMarkdown: string }>;
      keyTakeaways: string[];
      limitations: string[];
      citations?: Array<{ id: string; title: string; url: string; snippet?: string }>;
    } | null;
    citations?: Array<{ id: string; title: string; url: string; snippet?: string }>;
    trace: {
      totalCostUsd: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      usage: Array<{
        id: string;
        agentRole: string;
        model: string;
        estimatedInputTokens: number;
        estimatedOutputTokens: number;
        estimatedCostUsd: string;
        createdAt: string;
      }>;
      telemetry: TraceTelemetryItem[];
      auditLogs: Array<{
        id: string;
        actorRole: string;
        action: string;
        targetType: string;
        detailJson: string | null;
        createdAt: string;
      }>;
      approvals: Array<{
        id: string;
        actionType: string;
        summary: string;
        status: string;
        createdAt: string;
      }>;
    };
  };
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "planning",
  "researching",
  "critiquing",
  "synthesizing",
]);

const POLL_INTERVAL_MS = 2000;

function formatClockTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  return new Date(ts).toLocaleTimeString("vi-VN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function RunTraceContent() {
  const params = useParams<{ id: string }>();
  const runId = params?.id;
  const [data, setData] = useState<RunTraceResponse["run"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pollWarning, setPollWarning] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const hasDataRef = useRef<boolean>(false);

  const isRunActive =
    data && data.id === runId ? ACTIVE_RUN_STATUSES.has(data.status) : false;

  const fetchRun = useCallback(
    async (opts?: { signal?: AbortSignal }) => {
      if (!runId) return;
      try {
        const res = await fetch(`/api/runs/${runId}`, {
          cache: "no-store",
          signal: opts?.signal,
        });
        if (!res.ok) {
          if (!hasDataRef.current) {
            setError(`Không tải được run (${res.status}).`);
          } else {
            setPollWarning(`Tạm mất đồng bộ (${res.status}). Đang giữ dữ liệu gần nhất.`);
          }
          return;
        }
        const json = (await res.json()) as RunTraceResponse;
        hasDataRef.current = true;
        setData(json.run);
        setError(null);
        setPollWarning(null);
        setLastUpdatedAt(new Date().toISOString());
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (!hasDataRef.current) {
          setError("Lỗi kết nối khi tải trace.");
        } else {
          setPollWarning("Lỗi kết nối khi tự động cập nhật.");
        }
      }
    },
    [runId],
  );

  const handleManualRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await fetchRun();
    } finally {
      setIsRefreshing(false);
    }
  }, [fetchRun]);

  useEffect(() => {
    hasDataRef.current = false;
    if (!runId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/runs/${runId}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          if (!controller.signal.aborted) {
            setError(`Không tải được run (${res.status}).`);
          }
          return;
        }
        const json = (await res.json()) as RunTraceResponse;
        if (!controller.signal.aborted) {
          hasDataRef.current = true;
          setData(json.run);
          setError(null);
          setPollWarning(null);
          setLastUpdatedAt(new Date().toISOString());
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (!controller.signal.aborted) {
          setError("Lỗi kết nối khi tải trace.");
        }
      }
    })();
    return () => controller.abort();
  }, [runId]);

  useEffect(() => {
    if (!runId || !isRunActive || !autoRefresh) return;
    let cancelled = false;
    let timer: number | null = null;

    const schedule = () => {
      if (cancelled) return;
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        if (document.visibilityState === "visible") {
          await fetchRun();
        }
        schedule();
      }, POLL_INTERVAL_MS);
    };

    const handleVisibility = () => {
      if (!cancelled && document.visibilityState === "visible") {
        void fetchRun();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    schedule();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [runId, isRunActive, autoRefresh, fetchRun]);

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <Link
              href={
                data?.thread?.id
                  ? `/?thread=${encodeURIComponent(data.thread.id)}`
                  : "/governance?tab=health"
              }
              className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-faint hover:text-ink"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>
                {data?.thread?.id
                  ? "Mở trong Trò chuyện"
                  : "Quay lại Giám sát"}
              </span>
            </Link>
            <h1 className="truncate text-xl font-semibold tracking-tight text-ink">
              {data?.title || data?.query || `Run Trace`}
            </h1>
            <p className="font-mono text-xs text-ink-subtle">{runId}</p>
          </div>
          {data ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono uppercase ${
                  isRunActive
                    ? "border-accent/40 bg-accent-soft text-accent"
                    : "border-line bg-surface-sidebar text-ink"
                }`}
              >
                {isRunActive ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse" />
                ) : null}
                {data.status}
              </span>
              <span className="rounded border border-line bg-surface-sidebar px-2.5 py-1 font-mono uppercase text-ink-muted">
                {data.mode}
              </span>
              {isRunActive ? (
                <button
                  type="button"
                  onClick={() => setAutoRefresh((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 font-mono transition-colors ${
                    autoRefresh
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "border-line bg-surface-sidebar text-ink-muted hover:text-ink"
                  }`}
                  title={
                    autoRefresh
                      ? "Đang tự động cập nhật mỗi 2 giây (bấm để tạm dừng)"
                      : "Đã tạm dừng tự động cập nhật (bấm để tiếp tục)"
                  }
                >
                  {autoRefresh ? (
                    <>
                      <Pause className="h-3 w-3" />
                      Auto 2s
                    </>
                  ) : (
                    <>
                      <Play className="h-3 w-3" />
                      Tạm dừng
                    </>
                  )}
                </button>
              ) : null}
              <button
                type="button"
                disabled={isRefreshing}
                onClick={() => void handleManualRefresh()}
                className="inline-flex items-center gap-1 rounded border border-line bg-surface-sidebar px-2.5 py-1 font-mono text-ink-muted transition-colors hover:text-ink disabled:opacity-50"
                title="Làm mới ngay"
              >
                <RefreshCw className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`} />
                Làm mới
              </button>
              {lastUpdatedAt ? (
                <span className="font-mono text-[11px] text-ink-faint tabular-nums">
                  {formatClockTime(lastUpdatedAt)}
                </span>
              ) : null}
              {typeof data.reliabilityScore === "number" ? (
                <span
                  className={`rounded border px-2.5 py-1 font-mono tabular-nums ${
                    (data.errorPenalty ?? 0) > 0
                      ? "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300"
                      : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  }`}
                >
                  Độ tin cậy: {data.reliabilityScore}/100
                  {(data.errorPenalty ?? 0) > 0
                    ? ` (-${data.errorPenalty} · ${data.errorCount ?? 0} lỗi)`
                    : ""}
                </span>
              ) : null}
              {data.eval ? (
                <span className="rounded border border-line bg-surface-sidebar px-2.5 py-1 font-mono tabular-nums text-ink">
                  Tier-1: {data.eval.overallScore}/100 ({data.eval.verdict})
                </span>
              ) : null}
              {data.tier2Eval ? (
                <span
                  className={`rounded border px-2.5 py-1 font-mono tabular-nums ${
                    data.tier2Eval.mode === "llm" &&
                    data.tier2Eval.unsupportedClaims.length === 0
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : data.tier2Eval.mode === "llm"
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                        : "border-line bg-surface-sidebar text-ink-muted"
                  }`}
                >
                  {data.tier2Eval.mode === "llm" &&
                  data.tier2Eval.groundednessScore !== null
                    ? `Tier-2: ${data.tier2Eval.groundednessScore}/100`
                    : data.tier2Eval.mode === "skipped"
                      ? "Tier-2: skipped"
                      : "Tier-2: error"}
                </span>
              ) : data.eval ? (
                <span className="rounded border border-line bg-surface-sidebar px-2.5 py-1 font-mono text-ink-faint">
                  Tier-2: chưa chạy
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        {pollWarning ? (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
            {pollWarning}
          </div>
        ) : null}

        {error ? (
          <div className="rounded-lg border border-[#ef4444]/40 bg-surface p-4 text-sm text-[#ef4444]">
            {error}
          </div>
        ) : !data ? (
          <div className="rounded-lg border border-line bg-surface p-6 text-sm text-ink-faint">
            Đang tải trace từ SQLite…
          </div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-xs text-ink-faint">Chi phí ước tính</div>
                <div className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                  ${data.trace.totalCostUsd.toFixed(6)}
                </div>
              </div>
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-xs text-ink-faint">Tokens (In / Out)</div>
                <div className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                  {data.trace.totalInputTokens.toLocaleString("en-US")} /{" "}
                  {data.trace.totalOutputTokens.toLocaleString("en-US")}
                </div>
              </div>
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-xs text-ink-faint">Checkpoints</div>
                <div className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                  {data.steps.length}
                </div>
              </div>
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-xs text-ink-faint">LLM Telemetry Spans</div>
                <div className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                  {data.trace.telemetry.length}
                </div>
              </div>
            </div>

            {data.status === "queued" && data.queue ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-line bg-surface-subtle p-4 text-sm text-ink">
                <Clock className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    <span>Hàng đợi FIFO ({data.queue.provider})</span>
                    {data.queue.position !== null ? (
                      <span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-xs tabular-nums text-accent">
                        Vị trí #{data.queue.position}
                      </span>
                    ) : null}
                  </div>
                  <div className="font-mono text-xs tabular-nums text-ink-faint">
                    Đang chạy: {data.queue.activeCount}/{data.queue.concurrencyLimit} · Chờ: {data.queue.pendingCount}
                  </div>
                </div>
              </div>
            ) : null}

            {(data.errorMessage || data.errorCode) ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-[#f59e0b]/40 bg-surface p-4 text-sm text-ink">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#f59e0b]" />
                <div className="min-w-0 space-y-1 break-words">
                  {data.errorCode ? (
                    <span className="inline-block rounded border border-[#f59e0b]/40 bg-[#f59e0b]/10 px-2 py-0.5 font-mono text-[11px] font-medium text-ink">
                      {data.errorCode}
                    </span>
                  ) : null}
                  {data.errorMessage ? (
                    <div>{data.errorMessage}</div>
                  ) : data.status === "cancelled" ? (
                    <div className="text-ink-muted">
                      Run đã bị hủy bởi người vận hành trước khi hoàn tất.
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {data.tier2Eval ? (
              <div
                className={`rounded-lg border p-4 text-sm ${
                  data.tier2Eval.mode === "llm" &&
                  data.tier2Eval.unsupportedClaims.length > 0
                    ? "border-amber-500/40 bg-amber-500/5"
                    : "border-line bg-surface"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium text-ink">
                    <ShieldAlert
                      className={`h-4 w-4 shrink-0 ${
                        data.tier2Eval.unsupportedClaims.length > 0
                          ? "text-amber-500"
                          : "text-emerald-500"
                      }`}
                    />
                    <span>Hậu kiểm Tier-2 (LLM Groundedness Judge)</span>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-ink-muted">
                    {data.tier2Eval.mode === "llm" &&
                    data.tier2Eval.groundednessScore !== null
                      ? `${data.tier2Eval.groundednessScore}/100`
                      : data.tier2Eval.mode}
                  </span>
                </div>
                {data.tier2Eval.reasoning ? (
                  <p className="mt-2 text-xs leading-relaxed text-ink-muted">
                    {data.tier2Eval.reasoning}
                  </p>
                ) : null}
                {data.tier2Eval.unsupportedClaims.length > 0 ? (
                  <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-ink">
                    {data.tier2Eval.unsupportedClaims.map((claim, idx) => (
                      <li key={idx} className="break-words">
                        {claim}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {data.report ? (
              <section className="space-y-4 rounded-lg border border-line bg-surface p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <FileText className="h-4 w-4 text-accent" />
                    <span>Báo cáo tổng hợp</span>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-ink-faint">
                    {data.report.sections.length} mục ·{" "}
                    {(data.citations ?? data.report.citations ?? []).length} nguồn
                  </span>
                </div>

                <div className="rounded-md bg-surface-subtle p-3.5 text-sm leading-relaxed text-ink">
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
                    Tóm tắt điều hành
                  </div>
                  <RichMessageContent text={data.report.executiveSummary} />
                </div>

                <div className="space-y-4">
                  {data.report.sections.map((section, idx) => (
                    <div key={idx} className="min-w-0 space-y-1.5">
                      <h2 className="text-sm font-semibold text-ink">
                        {section.heading}
                      </h2>
                      <RichMessageContent text={section.bodyMarkdown} />
                    </div>
                  ))}
                </div>

                {data.report.keyTakeaways.length > 0 ? (
                  <div className="space-y-1.5 border-t border-line pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
                      Điểm rút ra & Hành động
                    </h3>
                    <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
                      {data.report.keyTakeaways.map((item, idx) => (
                        <li key={idx}>
                          <RichMessageContent text={item} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {data.report.limitations.length > 0 ? (
                  <div className="space-y-1 border-t border-line pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
                      Giới hạn kiểm chứng
                    </h3>
                    <ul className="list-disc space-y-1 pl-5 text-xs text-ink-muted">
                      {data.report.limitations.map((item, idx) => (
                        <li key={idx}>
                          <RichMessageContent
                            text={item}
                            className="text-xs text-ink-muted"
                          />
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {(data.citations ?? data.report.citations ?? []).length > 0 ? (
                  <div className="space-y-2 border-t border-line pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
                      Nguồn trích dẫn (
                      {(data.citations ?? data.report.citations ?? []).length})
                    </h3>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {(data.citations ?? data.report.citations ?? []).map(
                        (cite) => (
                          <div
                            key={cite.id}
                            id={`citation-${cite.id}`}
                            className="min-w-0 rounded-md border border-line bg-surface-subtle p-2.5 text-xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <span className="mr-1.5 inline-flex rounded bg-accent-soft px-1 py-0.5 font-mono text-[10px] font-semibold text-accent">
                                  {cite.id}
                                </span>
                                <span className="font-medium text-ink break-words">
                                  {cite.title}
                                </span>
                              </div>
                              {isSafeHttpUrl(cite.url) ? (
                                <a
                                  href={cite.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="shrink-0 text-accent hover:text-accent-hover"
                                  title="Mở nguồn"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                              ) : null}
                            </div>
                            <div className="mt-1 truncate font-mono text-[11px] text-ink-faint">
                              {cite.url}
                            </div>
                          </div>
                        ),
                      )}
                    </div>
                  </div>
                ) : null}
              </section>
            ) : null}

            <TraceWaterfall
              runCreatedAt={data.createdAt}
              runUpdatedAt={data.updatedAt}
              steps={data.steps}
              telemetry={data.trace.telemetry}
              isLive={isRunActive && autoRefresh}
            />

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
                <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                  Usage Ledger ({data.trace.usage.length})
                </div>
                {data.trace.usage.length === 0 ? (
                  <div className="p-4 text-xs text-ink-faint">
                    Không có bản ghi chi phí (bản ghi lịch sử cũ hoặc chưa phát sinh LLM call).
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-line text-ink-faint">
                          <th className="px-4 py-2">Role</th>
                          <th className="px-4 py-2">Model</th>
                          <th className="px-4 py-2 text-right">Tokens</th>
                          <th className="px-4 py-2 text-right">Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line-subtle">
                        {data.trace.usage.map((u) => (
                          <tr key={u.id}>
                            <td className="px-4 py-2 font-mono text-ink">{u.agentRole}</td>
                            <td className="px-4 py-2 font-mono text-ink-muted">{u.model}</td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums text-ink-muted">
                              {u.estimatedInputTokens + u.estimatedOutputTokens}
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums text-ink">
                              ${Number(u.estimatedCostUsd).toFixed(6)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
                <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                  Approvals & Audit ({data.trace.approvals.length} / {data.trace.auditLogs.length})
                </div>
                <div className="divide-y divide-line-subtle p-4 text-xs">
                  {data.trace.approvals.length === 0 && data.trace.auditLogs.length === 0 ? (
                    <div className="text-ink-faint">Chưa có sự kiện audit hoặc approval nào.</div>
                  ) : (
                    <>
                      {data.trace.approvals.map((a) => (
                        <div key={a.id} className="py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-[#f59e0b]">
                              {a.actionType}
                            </span>
                            <span className="font-mono uppercase text-ink-subtle">
                              {a.status}
                            </span>
                          </div>
                          <div className="mt-0.5 text-ink-muted">{a.summary}</div>
                        </div>
                      ))}
                      {data.trace.auditLogs.map((l) => (
                        <div key={l.id} className="py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-ink">{l.action}</span>
                            <span className="font-mono text-ink-subtle">{l.actorRole}</span>
                          </div>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}

export default function RunTracePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-surface px-4 py-8 text-sm text-ink-faint sm:px-8">
          Đang tải trace…
        </div>
      }
    >
      <RunTraceContent />
    </Suspense>
  );
}
