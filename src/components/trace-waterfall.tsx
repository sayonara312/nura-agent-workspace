"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Loader2 } from "lucide-react";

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

interface SpanRow {
  key: string;
  label: string;
  subLabel: string | null;
  kind: "step" | "llm";
  status: "done" | "running" | "failed" | "blocked";
  startMs: number;
  durationMs: number;
  offsetPct: number;
  widthPct: number;
  detail: unknown;
}

const STATUS_BAR_CLASS: Record<SpanRow["status"], string> = {
  done: "bg-[#10b981]",
  running: "bg-accent",
  failed: "bg-[#ef4444]",
  blocked: "bg-[#f59e0b]",
};

export function TraceWaterfall({
  runCreatedAt,
  runUpdatedAt,
  steps,
  telemetry,
}: {
  runCreatedAt: string;
  runUpdatedAt: string;
  steps: TraceStepItem[];
  telemetry: TraceTelemetryItem[];
}) {
  const spans = useMemo<SpanRow[]>(() => {
    const runStart = Date.parse(runCreatedAt);
    const runEnd = Math.max(runStart + 1, Date.parse(runUpdatedAt));

    const items: Array<{
      key: string;
      label: string;
      subLabel: string | null;
      kind: "step" | "llm";
      status: SpanRow["status"];
      startMs: number;
      endMs: number;
      detail: unknown;
    }> = [];

    // Pair researcher running -> done by subQueryId for accurate parallel latency bars
    const openResearch = new Map<string, number>();

    steps.forEach((step, idx) => {
      const ts = Date.parse(step.createdAt);
      const safeTs = Number.isFinite(ts) ? ts : runStart;

      if (step.stepName === "researcher" && step.subQueryId) {
        if (step.status === "running") {
          openResearch.set(step.subQueryId, safeTs);
          return;
        }
        const startMs = openResearch.get(step.subQueryId) ?? (idx > 0 ? Date.parse(steps[idx - 1].createdAt) || runStart : runStart);
        openResearch.delete(step.subQueryId);
        items.push({
          key: `step-${step.id}`,
          label: `researcher`,
          subLabel: step.subQueryId,
          kind: "step",
          status: step.status,
          startMs: Math.min(startMs, safeTs),
          endMs: Math.max(startMs + 20, safeTs),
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
        detail: step.payload,
      });
    });

    // Include any unclosed running researcher spans
    for (const [sqId, startMs] of openResearch.entries()) {
      items.push({
        key: `open-${sqId}`,
        label: "researcher",
        subLabel: sqId,
        kind: "step",
        status: "running",
        startMs,
        endMs: Math.max(startMs + 20, runEnd),
        detail: { state: "running" },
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
      items.push({
        key: `tel-${tel.id}`,
        label: `llm:${tel.role}`,
        subLabel: tel.model ?? tel.outcome,
        kind: "llm",
        status,
        startMs,
        endMs: Math.max(startMs + 10, endMs),
        detail: tel,
      });
    }

    items.sort((a, b) => a.startMs - b.startMs);

    const minMs = items.length > 0 ? Math.min(runStart, ...items.map((i) => i.startMs)) : runStart;
    const maxMs = items.length > 0 ? Math.max(runEnd, ...items.map((i) => i.endMs)) : runEnd;
    const totalSpan = Math.max(1, maxMs - minMs);

    return items.map((item) => {
      const durationMs = Math.max(1, item.endMs - item.startMs);
      const offsetPct = Math.max(0, Math.min(98, ((item.startMs - minMs) / totalSpan) * 100));
      const widthPct = Math.max(2, Math.min(100 - offsetPct, (durationMs / totalSpan) * 100));
      return {
        key: item.key,
        label: item.label,
        subLabel: item.subLabel,
        kind: item.kind,
        status: item.status,
        startMs: item.startMs,
        durationMs,
        offsetPct,
        widthPct,
        detail: item.detail,
      };
    });
  }, [runCreatedAt, runUpdatedAt, steps, telemetry]);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const activeSpan = spans.find((s) => s.key === selectedKey) ?? spans[0] ?? null;

  if (spans.length === 0) {
    return (
      <div className="rounded-lg border border-line bg-surface p-6 text-sm text-ink-faint">
        Chưa có dữ liệu step hoặc telemetry cho phiên chạy này.
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface lg:col-span-2">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-ink-faint">
            <Clock className="h-3.5 w-3.5" />
            <span>Pipeline Trace Waterfall</span>
          </div>
          <span className="font-mono text-xs text-ink-subtle tabular-nums">
            {spans.length} spans
          </span>
        </div>

        <div className="divide-y divide-line-subtle">
          {spans.map((span) => {
            const isSelected = activeSpan?.key === span.key;
            return (
              <button
                key={span.key}
                type="button"
                onClick={() => setSelectedKey(span.key)}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                  isSelected ? "bg-surface-sidebar" : "hover:bg-surface-hover"
                }`}
              >
                <div className="flex w-44 min-w-0 shrink-0 items-center gap-2">
                  {span.status === "done" ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#10b981]" />
                  ) : span.status === "running" ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                  ) : (
                    <AlertTriangle
                      className={`h-3.5 w-3.5 shrink-0 ${
                        span.status === "blocked" ? "text-[#f59e0b]" : "text-[#ef4444]"
                      }`}
                    />
                  )}
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs font-medium text-ink">
                      {span.label}
                    </div>
                    {span.subLabel ? (
                      <div className="truncate text-[11px] text-ink-faint">
                        {span.subLabel}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="relative h-5 min-w-0 flex-1 rounded bg-surface-sidebar">
                  <div
                    className={`absolute top-1 bottom-1 rounded ${STATUS_BAR_CLASS[span.status]}`}
                    style={{
                      left: `${span.offsetPct}%`,
                      width: `${span.widthPct}%`,
                    }}
                  />
                </div>

                <div className="w-20 shrink-0 text-right font-mono text-[11px] text-ink-subtle tabular-nums">
                  {span.durationMs}ms
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
        <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
          Step Inspector
        </div>
        {activeSpan ? (
          <div className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs font-semibold text-ink">
                {activeSpan.label}
                {activeSpan.subLabel ? ` · ${activeSpan.subLabel}` : ""}
              </span>
              <span className="rounded bg-surface-sidebar px-2 py-0.5 font-mono text-[10px] uppercase text-ink-muted">
                {activeSpan.kind} · {activeSpan.status}
              </span>
            </div>
            <div className="font-mono text-[11px] text-ink-subtle tabular-nums">
              Latency: {activeSpan.durationMs} ms
            </div>
            <pre className="max-h-96 overflow-auto rounded border border-line bg-surface-sidebar p-3 font-mono text-[11px] leading-relaxed text-ink-muted">
              {JSON.stringify(activeSpan.detail ?? null, null, 2)}
            </pre>
          </div>
        ) : null}
      </div>
    </div>
  );
}
