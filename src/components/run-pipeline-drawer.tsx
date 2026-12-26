"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ArrowLeftRight,
  ExternalLink,
  GitBranch,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { PipelineGraph } from "@/app/governance/components/readiness/pipeline-graph";
import { RunDiffPanel } from "@/app/governance/components/readiness/run-diff-panel";
import type {
  EnrichedRunSummary,
  RunTraceDetail,
} from "@/app/governance/components/readiness/types";

export function RunPipelineDrawer({
  runId,
  onClose,
  onSelectRun,
  onReplayed,
}: {
  runId: string | null;
  onClose: () => void;
  onSelectRun: (nextRunId: string) => void;
  onReplayed?: () => void;
}) {
  const [runDetail, setRunDetail] = useState<RunTraceDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [diffOpen, setDiffOpen] = useState(false);
  const [allRuns, setAllRuns] = useState<EnrichedRunSummary[] | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [compareTargetId, setCompareTargetId] = useState<string | null>(null);

  const [replaying, setReplaying] = useState(false);
  const [replayBanner, setReplayBanner] = useState<{
    kind: "ok" | "err";
    text: string;
    newRunId?: string;
  } | null>(null);

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      setReplayBanner(null);
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(runId)}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          if (!cancelled) setError(`Không thể tải trace pipeline (${res.status}).`);
          return;
        }
        const data = (await res.json()) as { run: RunTraceDetail };
        if (!cancelled) setRunDetail(data.run);
      } catch {
        if (!cancelled) setError("Lỗi mạng khi tải trace pipeline.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runId]);

  useEffect(() => {
    if (!diffOpen || allRuns !== null) return;
    let cancelled = false;
    void (async () => {
      setLoadingRuns(true);
      try {
        const res = await fetch("/api/readiness", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { recentRuns?: EnrichedRunSummary[] };
        if (!cancelled) setAllRuns(data.recentRuns ?? []);
      } catch {
        if (!cancelled) setAllRuns([]);
      } finally {
        if (!cancelled) setLoadingRuns(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [diffOpen, allRuns]);

  useEffect(() => {
    if (!runId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [runId, onClose]);

  async function handleReplay(targetRunId: string) {
    setReplaying(true);
    setReplayBanner(null);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(targetRunId)}/replay`, {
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
      setAllRuns(null);
      onReplayed?.();
    } catch {
      setReplayBanner({ kind: "err", text: "Lỗi mạng khi gọi Replay." });
    } finally {
      setReplaying(false);
    }
  }

  if (!runId) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-label={`Pipeline Run ${runId.slice(0, 8)}`}
        className="flex h-full w-full max-w-2xl flex-col border-l border-line bg-surface shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-subtle px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <GitBranch className="h-4 w-4 shrink-0 text-accent" />
            <span className="truncate font-mono text-xs font-semibold text-ink">
              Pipeline Run {runId.slice(0, 8)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={replaying || !runDetail}
              onClick={() => void handleReplay(runId)}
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
              disabled={!runDetail}
              onClick={() => setDiffOpen((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium disabled:opacity-50 ${
                diffOpen
                  ? "border-accent-border bg-accent-soft text-accent"
                  : "border-line bg-surface text-ink-muted hover:text-ink"
              }`}
            >
              <ArrowLeftRight className="h-3 w-3" />
              Diff
            </button>
            <Link
              href={`/runs/${runId}`}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-muted hover:text-accent"
            >
              Chi tiết
              <ExternalLink className="h-3 w-3" />
            </Link>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="rounded-md p-1 text-ink-faint hover:bg-surface-active hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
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
                      setCompareTargetId(runId);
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

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-ink-faint">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Đang tải trace pipeline…</span>
            </div>
          ) : error ? (
            <div className="rounded-lg border border-danger-border bg-danger-soft p-4 text-xs text-danger-text">
              {error}
            </div>
          ) : runDetail && runDetail.id === runId ? (
            <>
              {diffOpen &&
                (loadingRuns && allRuns === null ? (
                  <div className="flex items-center justify-center gap-2 rounded-lg border border-line bg-surface-subtle py-6 text-xs text-ink-faint">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Đang tải danh sách run để so sánh…</span>
                  </div>
                ) : (
                  <RunDiffPanel
                    baseRun={runDetail}
                    allRuns={allRuns ?? []}
                    initialCompareRunId={compareTargetId}
                    onClose={() => setDiffOpen(false)}
                  />
                ))}
              <PipelineGraph run={runDetail} />
            </>
          ) : (
            <p className="text-xs text-ink-faint">Không tìm thấy trace cho run này.</p>
          )}
        </div>
      </aside>
    </div>
  );
}
