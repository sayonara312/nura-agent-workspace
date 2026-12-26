"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  ExternalLink,
  Loader2,
  MessageSquare,
  RotateCcw,
  Search,
} from "lucide-react";
import { PipelineGraph } from "./pipeline-graph";
import { RunDiffPanel } from "./run-diff-panel";
import {
  formatDuration,
  formatRelativeVi,
  type EnrichedRunSummary,
  type RunTraceDetail,
} from "./types";

type RunFilter = "all" | "error" | "fallback" | "eval" | "slow";

const SOURCE_LABEL: Record<EnrichedRunSummary["source"], string> = {
  chat: "Chat",
  schedule: "Lịch",
  api: "API",
};

export function PipelineRunsTab({
  runs,
  runP95DurationMs,
  selectedRunId,
  onSelectRun,
  onRefreshAll,
  onOpenThread,
}: {
  runs: EnrichedRunSummary[];
  runP95DurationMs: number;
  selectedRunId: string | null;
  onSelectRun: (id: string) => void;
  onRefreshAll: () => Promise<void>;
  onOpenThread: (threadId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<RunFilter>("all");
  const [runDetail, setRunDetail] = useState<RunTraceDetail | null>(null);
  const [loadingRun, setLoadingRun] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const [diffOpen, setDiffOpen] = useState(false);
  const [compareTargetId, setCompareTargetId] = useState<string | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [replayBanner, setReplayBanner] = useState<{
    kind: "ok" | "err";
    text: string;
    newRunId?: string;
  } | null>(null);

  const counts = useMemo(
    () => ({
      error: runs.filter((r) => r.hasError).length,
      fallback: runs.filter((r) => r.fallbackCount > 0).length,
      eval: runs.filter(
        (r) => r.evalVerdict === "fail" || r.evalVerdict === "warn",
      ).length,
      slow: runs.filter((r) => runP95DurationMs > 0 && r.durationMs > runP95DurationMs)
        .length,
    }),
    [runs, runP95DurationMs],
  );

  const filteredRuns = useMemo(() => {
    const q = search.trim().toLowerCase();
    return runs.filter((r) => {
      if (filter === "error" && !r.hasError) return false;
      if (filter === "fallback" && r.fallbackCount === 0) return false;
      if (filter === "eval" && r.evalVerdict !== "fail" && r.evalVerdict !== "warn")
        return false;
      if (filter === "slow" && !(runP95DurationMs > 0 && r.durationMs > runP95DurationMs))
        return false;
      if (!q) return true;
      return (
        r.id.toLowerCase().includes(q) ||
        r.query.toLowerCase().includes(q) ||
        (r.title ?? "").toLowerCase().includes(q) ||
        (r.threadTitle ?? "").toLowerCase().includes(q)
      );
    });
  }, [runs, search, filter, runP95DurationMs]);

  const effectiveRunId = selectedRunId ?? filteredRuns[0]?.id ?? null;

  useEffect(() => {
    if (!effectiveRunId) return;
    let cancelled = false;
    void (async () => {
      setLoadingRun(true);
      setRunError(null);
      setReplayBanner(null);
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(effectiveRunId)}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          if (!cancelled) setRunError(`Không thể tải run (${res.status}).`);
          return;
        }
        const data = (await res.json()) as { run: RunTraceDetail };
        if (!cancelled) setRunDetail(data.run);
      } catch {
        if (!cancelled) setRunError("Lỗi mạng khi tải trace pipeline.");
      } finally {
        if (!cancelled) setLoadingRun(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [effectiveRunId]);

  async function handleReplay(runId: string) {
    setReplaying(true);
    setReplayBanner(null);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/replay`, {
        method: "POST",
      });
      const body = (await res.json().catch(() => ({}))) as {
        runId?: string;
        error?: string;
      };
      if (!res.ok || !body.runId) {
        setReplayBanner({
          kind: "err",
          text: body.error ?? `Không thể Replay (${res.status}).`,
        });
        return;
      }
      setReplayBanner({
        kind: "ok",
        text: `Đã tạo run mới ${body.runId.slice(0, 8)} (Replay).`,
        newRunId: body.runId,
      });
      await onRefreshAll();
    } catch {
      setReplayBanner({ kind: "err", text: "Lỗi mạng khi gọi Replay." });
    } finally {
      setReplaying(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
      {/* Left pane: Filterable run list */}
      <div className="flex max-h-[75vh] flex-col overflow-hidden rounded-lg border border-line bg-surface">
        <div className="space-y-2 border-b border-line bg-surface-subtle p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-placeholder" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm run ID, query…"
              className="w-full rounded-md border border-line bg-surface py-1.5 pr-3 pl-8 text-xs text-ink placeholder:text-ink-placeholder focus:border-accent focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: "all", label: "Tất cả", count: runs.length },
                { id: "error", label: "Lỗi", count: counts.error },
                { id: "fallback", label: "Fallback", count: counts.fallback },
                { id: "eval", label: "Eval", count: counts.eval },
                { id: "slow", label: "> P95", count: counts.slow },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setFilter(pill.id)}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                  filter === pill.id
                    ? "border-accent-border bg-accent-soft text-accent"
                    : "border-line bg-surface text-ink-faint hover:text-ink"
                }`}
              >
                <span>{pill.label}</span>
                {pill.count > 0 && (
                  <span className="font-mono text-[9.5px] tabular-nums opacity-80">
                    {pill.count}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 divide-y divide-line-subtle overflow-y-auto">
          {filteredRuns.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-ink-faint">
              Không có run nào khớp bộ lọc.
            </div>
          ) : (
            filteredRuns.map((r) => {
              const selected = r.id === effectiveRunId;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setDiffOpen(false);
                    setCompareTargetId(null);
                    onSelectRun(r.id);
                  }}
                  className={`block w-full px-3.5 py-2.5 text-left transition-colors ${
                    selected
                      ? "border-l-2 border-l-accent bg-accent-tint/60"
                      : "hover:bg-surface-row-hover"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={`min-w-0 flex-1 truncate text-xs ${
                        selected ? "font-semibold text-ink" : "font-medium text-ink-body"
                      }`}
                    >
                      {r.title ?? r.query}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-placeholder">
                      {formatRelativeVi(r.createdAt)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[9.5px] tabular-nums">
                    <span className="rounded border border-line bg-surface-sidebar px-1.5 py-0.5 text-ink-muted">
                      {SOURCE_LABEL[r.source]}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 uppercase ${
                        r.status === "failed"
                          ? "bg-danger-soft text-danger-text"
                          : r.status === "completed"
                            ? "bg-accent-soft text-accent"
                            : "bg-surface-active text-ink-muted"
                      }`}
                    >
                      {r.status}
                    </span>
                    <span className="text-ink-faint">
                      {formatDuration(r.durationMs)}
                    </span>
                    {r.totalCostUsd > 0 && (
                      <span className="text-ink-faint">
                        ${r.totalCostUsd.toFixed(4)}
                      </span>
                    )}
                    {r.fallbackCount > 0 && (
                      <span className="rounded bg-warn-soft px-1 text-warn-text">
                        fb:{r.fallbackCount}
                      </span>
                    )}
                    {r.evalVerdict && r.evalVerdict !== "pass" && (
                      <span
                        className={`rounded px-1 uppercase ${
                          r.evalVerdict === "fail"
                            ? "bg-danger-soft text-danger-text"
                            : "bg-warn-soft text-warn-text"
                        }`}
                      >
                        eval:{r.evalVerdict}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right pane: Pipeline debugger */}
      <div className="min-w-0 space-y-3">
        {loadingRun && !runDetail ? (
          <div className="flex items-center justify-center gap-2 rounded-lg border border-line bg-surface p-12 text-xs text-ink-faint">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Đang tải trace pipeline…</span>
          </div>
        ) : runError ? (
          <div className="rounded-lg border border-danger-border bg-danger-soft p-4 text-xs text-danger-text">
            {runError}
          </div>
        ) : !runDetail ? (
          <div className="rounded-lg border border-line bg-surface p-12 text-center text-xs text-ink-faint">
            Chọn một run ở cột trái để soi sơ đồ pipeline.
          </div>
        ) : (
          <div className="space-y-3 rounded-lg border border-line bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-semibold text-ink">
                  {runDetail.title ?? runDetail.query}
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums text-ink-faint">
                  <span>{runDetail.id.slice(0, 8)}</span>
                  <span>·</span>
                  <span className="uppercase">{runDetail.status}</span>
                  <span>·</span>
                  <span>
                    {formatDuration(
                      Math.max(
                        0,
                        Date.parse(runDetail.updatedAt) -
                          Date.parse(runDetail.createdAt),
                      ),
                    )}
                  </span>
                  {runDetail.reliabilityScore !== undefined && (
                    <>
                      <span>·</span>
                      <span>rel {runDetail.reliabilityScore}%</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {runDetail.thread && (
                  <button
                    type="button"
                    onClick={() => onOpenThread(runDetail.thread!.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-muted hover:border-accent-border hover:text-accent"
                  >
                    <MessageSquare className="h-3 w-3" />
                    Xem chat
                  </button>
                )}
                <button
                  type="button"
                  disabled={replaying}
                  onClick={() => void handleReplay(runDetail.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink hover:border-accent-border hover:text-accent disabled:opacity-50"
                >
                  {replaying ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3 w-3" />
                  )}
                  Replay
                </button>
                <button
                  type="button"
                  onClick={() => setDiffOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                    diffOpen
                      ? "border-accent-border bg-accent-soft text-accent"
                      : "border-line bg-surface text-ink-muted hover:text-ink"
                  }`}
                >
                  <ArrowLeftRight className="h-3 w-3" />
                  Diff
                </button>
                <Link
                  href={`/runs/${runDetail.id}`}
                  className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-muted hover:text-accent"
                >
                  Chi tiết
                  <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            </div>

            {replayBanner && (
              <div
                className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
                  replayBanner.kind === "ok"
                    ? "border-accent-border bg-accent-tint text-accent"
                    : "border-danger-border bg-danger-soft text-danger-text"
                }`}
              >
                <span>{replayBanner.text}</span>
                {replayBanner.newRunId && (
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setCompareTargetId(runDetail.id);
                        setDiffOpen(true);
                        onSelectRun(replayBanner.newRunId!);
                      }}
                      className="font-semibold underline"
                    >
                      Diff với bản gốc
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDiffOpen(false);
                        onSelectRun(replayBanner.newRunId!);
                      }}
                      className="font-semibold underline"
                    >
                      Mở run mới
                    </button>
                  </div>
                )}
              </div>
            )}

            {diffOpen && (
              <RunDiffPanel
                baseRun={runDetail}
                allRuns={runs}
                initialCompareRunId={compareTargetId}
                onClose={() => setDiffOpen(false)}
              />
            )}

            <PipelineGraph run={runDetail} />
          </div>
        )}
      </div>
    </div>
  );
}
