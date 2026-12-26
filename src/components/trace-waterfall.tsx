"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Loader2,
  WrapText,
} from "lucide-react";

export interface TraceStepItem {
  id: string;
  stepName: "plan" | "researcher" | "critique" | "synthesize";
  subQueryId: string | null;
  status: "running" | "done" | "failed";
  payload: unknown;
  createdAt: string;
}

export interface TraceTelemetryItem {
  id: string;
  role: string;
  model: string | null;
  providerId: string | null;
  startTier: string;
  finalTier: string | null;
  attempts: number;
  fallbacksUsed: number;
  latencyMs: number;
  outcome: string;
  errorClass: string | null;
  createdAt: string;
}

type SpanFilter = "all" | "step" | "llm" | "issue";

interface SpanRow {
  key: string;
  label: string;
  subLabel: string | null;
  kind: "step" | "llm";
  status: "done" | "running" | "failed" | "blocked";
  startMs: number;
  offsetMs: number;
  durationMs: number;
  offsetPct: number;
  widthPct: number;
  createdAt: string;
  telemetry?: TraceTelemetryItem;
  step?: TraceStepItem;
  hasWarning: boolean;
  detail: unknown;
}

const STATUS_BAR_CLASS: Record<SpanRow["status"], string> = {
  done: "bg-[#10b981]",
  running: "bg-accent animate-pulse",
  failed: "bg-[#ef4444]",
  blocked: "bg-[#f59e0b]",
};

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

function formatClockTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleTimeString("vi-VN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function extractPayloadSummary(payload: unknown): {
  error?: string;
  counts: Array<{ label: string; value: string }>;
} {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { counts: [] };
  }
  const obj = payload as Record<string, unknown>;
  const counts: Array<{ label: string; value: string }> = [];

  if (Array.isArray(obj.subQueries)) {
    counts.push({ label: "Sub-queries", value: String(obj.subQueries.length) });
  }
  if (Array.isArray(obj.findings)) {
    counts.push({ label: "Findings", value: String(obj.findings.length) });
  }
  if (Array.isArray(obj.sources)) {
    counts.push({ label: "Sources", value: String(obj.sources.length) });
  }
  if (Array.isArray(obj.followUpQueries)) {
    counts.push({ label: "Follow-ups", value: String(obj.followUpQueries.length) });
  }
  if (Array.isArray(obj.sections)) {
    counts.push({ label: "Sections", value: String(obj.sections.length) });
  }
  if (typeof obj.groundednessScore === "number") {
    counts.push({ label: "Groundedness", value: `${obj.groundednessScore}/100` });
  }

  const error =
    typeof obj.error === "string"
      ? obj.error
      : typeof obj.errorMessage === "string"
        ? obj.errorMessage
        : undefined;

  return { error, counts };
}

export function TraceWaterfall({
  runCreatedAt,
  runUpdatedAt,
  steps,
  telemetry,
  isLive = false,
}: {
  runCreatedAt: string;
  runUpdatedAt: string;
  steps: TraceStepItem[];
  telemetry: TraceTelemetryItem[];
  isLive?: boolean;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [filter, setFilter] = useState<SpanFilter>("all");
  const [wrapJson, setWrapJson] = useState<boolean>(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!isLive) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isLive]);

  const { spans, totalSpanMs } = useMemo(() => {
    const runStart = Date.parse(runCreatedAt);
    const updatedMs = Date.parse(runUpdatedAt);
    const runEnd = Math.max(
      runStart + 1,
      Number.isFinite(updatedMs) ? updatedMs : runStart + 1,
      isLive ? nowMs : 0,
    );

    const items: Array<{
      key: string;
      label: string;
      subLabel: string | null;
      kind: "step" | "llm";
      status: SpanRow["status"];
      startMs: number;
      endMs: number;
      createdAt: string;
      telemetry?: TraceTelemetryItem;
      step?: TraceStepItem;
      hasWarning: boolean;
      detail: unknown;
    }> = [];

    // Pair researcher running -> done by subQueryId for accurate parallel latency bars
    const openResearch = new Map<string, { startMs: number; step: TraceStepItem }>();

    steps.forEach((step, idx) => {
      const ts = Date.parse(step.createdAt);
      const safeTs = Number.isFinite(ts) ? ts : runStart;

      if (step.stepName === "researcher" && step.subQueryId) {
        if (step.status === "running") {
          openResearch.set(step.subQueryId, { startMs: safeTs, step });
          return;
        }
        const open = openResearch.get(step.subQueryId);
        const startMs =
          open?.startMs ??
          (idx > 0 ? Date.parse(steps[idx - 1].createdAt) || runStart : runStart);
        openResearch.delete(step.subQueryId);
        items.push({
          key: `step-${step.id}`,
          label: "researcher",
          subLabel: step.subQueryId,
          kind: "step",
          status: step.status,
          startMs: Math.min(startMs, safeTs),
          endMs: Math.max(startMs + 20, safeTs),
          createdAt: step.createdAt,
          step,
          hasWarning: step.status === "failed",
          detail: step.payload,
        });
        return;
      }

      const prevTs = idx > 0 ? Date.parse(steps[idx - 1].createdAt) || runStart : runStart;
      items.push({
        key: `step-${step.id}`,
        label: step.stepName,
        subLabel: step.subQueryId,
        kind: "step",
        status: step.status,
        startMs: Math.min(prevTs, safeTs),
        endMs: Math.max(Math.min(prevTs, safeTs) + 20, safeTs),
        createdAt: step.createdAt,
        step,
        hasWarning: step.status === "failed",
        detail: step.payload,
      });
    });

    // Include any unclosed running researcher spans
    for (const [sqId, { startMs, step }] of openResearch.entries()) {
      items.push({
        key: `open-${sqId}`,
        label: "researcher",
        subLabel: sqId,
        kind: "step",
        status: "running",
        startMs,
        endMs: Math.max(startMs + 20, runEnd),
        createdAt: step.createdAt,
        step,
        hasWarning: false,
        detail: step.payload ?? { state: "running" },
      });
    }

    for (const tel of telemetry) {
      const endMs = Date.parse(tel.createdAt) || runEnd;
      const startMs = Math.max(runStart, endMs - Math.max(10, tel.latencyMs));
      const status: SpanRow["status"] =
        tel.outcome === "ok"
          ? "done"
          : tel.outcome === "budget_blocked"
            ? "blocked"
            : "failed";
      const hasWarning =
        status !== "done" ||
        tel.fallbacksUsed > 0 ||
        tel.attempts > 1 ||
        Boolean(tel.errorClass);
      items.push({
        key: `tel-${tel.id}`,
        label: `llm:${tel.role}`,
        subLabel: tel.model ?? tel.outcome,
        kind: "llm",
        status,
        startMs,
        endMs: Math.max(startMs + 10, endMs),
        createdAt: tel.createdAt,
        telemetry: tel,
        hasWarning,
        detail: tel,
      });
    }

    items.sort((a, b) => a.startMs - b.startMs);

    const minMs =
      items.length > 0 ? Math.min(runStart, ...items.map((i) => i.startMs)) : runStart;
    const maxMs =
      items.length > 0 ? Math.max(runEnd, ...items.map((i) => i.endMs)) : runEnd;
    const totalSpan = Math.max(1, maxMs - minMs);

    const mapped: SpanRow[] = items.map((item) => {
      const durationMs = Math.max(1, item.endMs - item.startMs);
      const offsetMs = Math.max(0, item.startMs - minMs);
      const offsetPct = Math.max(0, Math.min(98, (offsetMs / totalSpan) * 100));
      const widthPct = Math.max(2, Math.min(100 - offsetPct, (durationMs / totalSpan) * 100));
      return {
        key: item.key,
        label: item.label,
        subLabel: item.subLabel,
        kind: item.kind,
        status: item.status,
        startMs: item.startMs,
        offsetMs,
        durationMs,
        offsetPct,
        widthPct,
        createdAt: item.createdAt,
        telemetry: item.telemetry,
        step: item.step,
        hasWarning: item.hasWarning,
        detail: item.detail,
      };
    });

    return { spans: mapped, totalSpanMs: totalSpan };
  }, [runCreatedAt, runUpdatedAt, steps, telemetry, isLive, nowMs]);

  const counts = useMemo(
    () => ({
      all: spans.length,
      step: spans.filter((s) => s.kind === "step").length,
      llm: spans.filter((s) => s.kind === "llm").length,
      issue: spans.filter((s) => s.hasWarning).length,
    }),
    [spans],
  );

  const visibleSpans = useMemo(() => {
    if (filter === "all") return spans;
    if (filter === "issue") return spans.filter((s) => s.hasWarning);
    return spans.filter((s) => s.kind === filter);
  }, [spans, filter]);

  const activeIndex = visibleSpans.findIndex((s) => s.key === selectedKey);
  const activeSpan = activeIndex >= 0 ? visibleSpans[activeIndex] : visibleSpans[0] ?? null;
  const resolvedIndex = activeSpan
    ? visibleSpans.findIndex((s) => s.key === activeSpan.key)
    : -1;

  const activeJson = useMemo(
    () => (activeSpan ? JSON.stringify(activeSpan.detail ?? null, null, 2) : ""),
    [activeSpan],
  );

  const payloadSummary = useMemo(
    () =>
      activeSpan?.kind === "step" ? extractPayloadSummary(activeSpan.detail) : null,
    [activeSpan],
  );

  const copied = Boolean(activeSpan && copiedKey === activeSpan.key);

  const handleCopyJson = async () => {
    if (!activeJson || !activeSpan) return;
    const key = activeSpan.key;
    try {
      await navigator.clipboard.writeText(activeJson);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // Clipboard API unavailable (non-HTTPS / permission denied)
    }
  };

  if (spans.length === 0) {
    return (
      <div className="rounded-lg border border-line bg-surface p-6 text-sm text-ink-faint">
        Chưa có dữ liệu step hoặc telemetry cho phiên chạy này.
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-ink-faint">
            <Clock className="h-3.5 w-3.5" />
            <span>Pipeline Trace Waterfall</span>
            {isLive ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 font-mono text-[10px] font-medium normal-case text-accent">
                <span className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse" />
                Live
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {(
              [
                { id: "all", label: "Tất cả", count: counts.all },
                { id: "step", label: "Steps", count: counts.step },
                { id: "llm", label: "LLM", count: counts.llm },
                { id: "issue", label: "Lỗi / Retry", count: counts.issue },
              ] as Array<{ id: SpanFilter; label: string; count: number }>
            ).map((tab) => {
              const active = filter === tab.id;
              const isIssueTab = tab.id === "issue" && tab.count > 0;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded border px-2 py-0.5 font-mono tabular-nums transition-colors ${
                    active
                      ? "border-accent bg-accent-soft text-accent"
                      : isIssueTab
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15"
                        : "border-line bg-surface-sidebar text-ink-muted hover:text-ink"
                  }`}
                >
                  {tab.label} {tab.count}
                </button>
              );
            })}
          </div>
        </div>

        {/* Timeline ruler */}
        <div className="flex items-center gap-3 border-b border-line-subtle bg-surface-subtle px-4 py-1.5 font-mono text-[10px] text-ink-faint tabular-nums">
          <div className="w-44 shrink-0">Span ({visibleSpans.length})</div>
          <div className="flex min-w-0 flex-1 items-center justify-between">
            <span>0s</span>
            <span>{formatDuration(totalSpanMs / 2)}</span>
            <span>{formatDuration(totalSpanMs)}</span>
          </div>
          <div className="w-20 shrink-0 text-right">Duration</div>
        </div>

        {visibleSpans.length === 0 ? (
          <div className="p-6 text-center text-xs text-ink-faint">
            Không có span nào khớp bộ lọc hiện tại.
          </div>
        ) : (
          <div className="divide-y divide-line-subtle">
            {visibleSpans.map((span) => {
              const isSelected = activeSpan?.key === span.key;
              const tel = span.telemetry;
              return (
                <button
                  key={span.key}
                  type="button"
                  onClick={() => setSelectedKey(span.key)}
                  className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                    isSelected
                      ? "bg-surface-sidebar ring-1 ring-inset ring-accent/40"
                      : "hover:bg-surface-hover"
                  }`}
                >
                  <div className="flex w-44 min-w-0 shrink-0 items-start gap-2">
                    <div className="mt-0.5 shrink-0">
                      {span.status === "done" ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#10b981]" />
                      ) : span.status === "running" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                      ) : (
                        <AlertTriangle
                          className={`h-3.5 w-3.5 ${
                            span.status === "blocked" ? "text-[#f59e0b]" : "text-[#ef4444]"
                          }`}
                        />
                      )}
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-xs font-medium text-ink">
                          {span.label}
                        </span>
                      </div>
                      {span.subLabel ? (
                        <div className="truncate text-[11px] text-ink-faint">
                          {span.subLabel}
                        </div>
                      ) : null}
                      {tel && (tel.attempts > 1 || tel.fallbacksUsed > 0 || tel.errorClass) ? (
                        <div className="flex flex-wrap items-center gap-1 pt-0.5 font-mono text-[9px]">
                          {tel.attempts > 1 ? (
                            <span className="rounded bg-amber-500/15 px-1 py-0.5 text-amber-700 dark:text-amber-300 tabular-nums">
                              {tel.attempts} attempts
                            </span>
                          ) : null}
                          {tel.fallbacksUsed > 0 ? (
                            <span className="rounded bg-amber-500/15 px-1 py-0.5 text-amber-700 dark:text-amber-300 tabular-nums">
                              fb:{tel.fallbacksUsed}
                            </span>
                          ) : null}
                          {tel.errorClass ? (
                            <span className="rounded bg-red-500/15 px-1 py-0.5 text-red-700 dark:text-red-300">
                              {tel.errorClass}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="relative h-5 min-w-0 flex-1 rounded bg-surface-sidebar">
                    <div
                      title={`+${formatDuration(span.offsetMs)} → ${formatDuration(span.durationMs)} (${span.durationMs}ms)`}
                      className={`absolute top-1 bottom-1 rounded ${STATUS_BAR_CLASS[span.status]}`}
                      style={{
                        left: `${span.offsetPct}%`,
                        width: `${span.widthPct}%`,
                      }}
                    />
                  </div>

                  <div className="w-20 shrink-0 text-right font-mono tabular-nums">
                    <div className="text-[11px] font-medium text-ink">
                      {formatDuration(span.durationMs)}
                    </div>
                    <div className="text-[10px] text-ink-faint">
                      +{formatDuration(span.offsetMs)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
            Step Inspector
          </span>
          {activeSpan ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={resolvedIndex <= 0}
                onClick={() => {
                  const prev = visibleSpans[resolvedIndex - 1];
                  if (prev) setSelectedKey(prev.key);
                }}
                title="Span trước"
                className="rounded border border-line bg-surface-sidebar p-1 text-ink-muted hover:text-ink disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-1 font-mono text-[10px] text-ink-faint tabular-nums">
                {resolvedIndex + 1}/{visibleSpans.length}
              </span>
              <button
                type="button"
                disabled={resolvedIndex < 0 || resolvedIndex >= visibleSpans.length - 1}
                onClick={() => {
                  const next = visibleSpans[resolvedIndex + 1];
                  if (next) setSelectedKey(next.key);
                }}
                title="Span tiếp theo"
                className="rounded border border-line bg-surface-sidebar p-1 text-ink-muted hover:text-ink disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setWrapJson((w) => !w)}
                title={wrapJson ? "Tắt xuống dòng JSON" : "Bật xuống dòng JSON"}
                className={`ml-1 inline-flex items-center gap-1 rounded border px-1.5 py-1 font-mono text-[10px] transition-colors ${
                  wrapJson
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-line bg-surface-sidebar text-ink-muted hover:text-ink"
                }`}
              >
                <WrapText className="h-3 w-3" />
                Wrap
              </button>
              <button
                type="button"
                onClick={() => void handleCopyJson()}
                title="Copy JSON"
                className="inline-flex items-center gap-1 rounded border border-line bg-surface-sidebar px-1.5 py-1 font-mono text-[10px] text-ink-muted hover:text-ink"
              >
                {copied ? (
                  <>
                    <Check className="h-3 w-3 text-[#10b981]" />
                    Đã copy
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy
                  </>
                )}
              </button>
            </div>
          ) : null}
        </div>

        {activeSpan ? (
          <div className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-all font-mono text-xs font-semibold text-ink">
                {activeSpan.label}
                {activeSpan.subLabel ? ` · ${activeSpan.subLabel}` : ""}
              </span>
              <span
                className={`rounded px-2 py-0.5 font-mono text-[10px] uppercase ${
                  activeSpan.status === "failed"
                    ? "bg-red-500/15 text-red-700 dark:text-red-300"
                    : activeSpan.status === "blocked"
                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                      : activeSpan.status === "running"
                        ? "bg-accent-soft text-accent"
                        : "bg-surface-sidebar text-ink-muted"
                }`}
              >
                {activeSpan.kind} · {activeSpan.status}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-md border border-line bg-surface-subtle p-2.5 text-[11px]">
              <div>
                <div className="text-ink-faint">Latency</div>
                <div className="font-mono font-medium text-ink tabular-nums">
                  {formatDuration(activeSpan.durationMs)} ({activeSpan.durationMs}ms)
                </div>
              </div>
              <div>
                <div className="text-ink-faint">Bắt đầu / Ghi nhận</div>
                <div className="font-mono text-ink tabular-nums">
                  +{formatDuration(activeSpan.offsetMs)} · {formatClockTime(activeSpan.createdAt)}
                </div>
              </div>

              {activeSpan.telemetry ? (
                <>
                  <div>
                    <div className="text-ink-faint">Tier routing</div>
                    <div className="font-mono text-ink">
                      {activeSpan.telemetry.startTier}
                      {activeSpan.telemetry.finalTier &&
                      activeSpan.telemetry.finalTier !== activeSpan.telemetry.startTier
                        ? ` → ${activeSpan.telemetry.finalTier}`
                        : ""}
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-faint">Attempts / Fallbacks</div>
                    <div className="font-mono text-ink tabular-nums">
                      {activeSpan.telemetry.attempts} / {activeSpan.telemetry.fallbacksUsed}
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-faint">Provider</div>
                    <div className="truncate font-mono text-ink">
                      {activeSpan.telemetry.providerId ?? "—"}
                    </div>
                  </div>
                  <div>
                    <div className="text-ink-faint">Outcome / Error</div>
                    <div className="truncate font-mono text-ink">
                      {activeSpan.telemetry.errorClass
                        ? `${activeSpan.telemetry.outcome} (${activeSpan.telemetry.errorClass})`
                        : activeSpan.telemetry.outcome}
                    </div>
                  </div>
                </>
              ) : null}

              {payloadSummary && payloadSummary.counts.length > 0 ? (
                <div className="col-span-2 flex flex-wrap gap-1.5 pt-1">
                  {payloadSummary.counts.map((c) => (
                    <span
                      key={c.label}
                      className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted tabular-nums"
                    >
                      {c.label}: <span className="text-ink">{c.value}</span>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            {payloadSummary?.error ? (
              <div className="rounded-md border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-300 break-words">
                {payloadSummary.error}
              </div>
            ) : null}

            <pre
              className={`max-h-[32rem] overflow-auto rounded border border-line bg-surface-sidebar p-3 font-mono text-[11px] leading-relaxed text-ink-muted ${
                wrapJson ? "whitespace-pre-wrap break-words" : "whitespace-pre"
              }`}
            >
              {activeJson}
            </pre>
          </div>
        ) : null}
      </div>
    </div>
  );
}
