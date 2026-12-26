"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { PipelineRunsTab } from "./readiness/pipeline-runs-tab";
import { formatDuration, type ReadinessPayload } from "./readiness/types";

type TabId = "health" | "pipeline";

const BADGE_CLASS: Record<string, string> = {
  pass: "bg-accent-soft text-accent border-accent-border",
  warn: "bg-warn-soft text-warn-text border-line",
  environment_blocked: "bg-danger-soft text-danger-text border-danger-border",
  local_only: "bg-surface-sidebar text-ink-muted border-line",
};

const BADGE_LABEL: Record<string, string> = {
  pass: "PASS",
  warn: "WARN",
  environment_blocked: "ENVIRONMENT_BLOCKED",
  local_only: "LOCAL_ONLY",
};

function syncUrlParams(tab: TabId, runId: string | null) {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams();
  if (tab !== "health") params.set("tab", tab);
  if (tab === "pipeline" && runId) params.set("run", runId);
  const qs = params.toString();
  window.history.replaceState(null, "", qs ? `/governance?tab=health&${qs}` : "/governance?tab=health");
}

export function ReadinessPanel() {
  const router = useRouter();
  const [data, setData] = useState<ReadinessPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("health");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/readiness", { cache: "no-store" });
      if (!res.ok) {
        setError(`API returned ${res.status}`);
        return;
      }
      setData((await res.json()) as ReadinessPayload);
    } catch {
      setError("Không thể kết nối /api/readiness");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const params = new URLSearchParams(window.location.search);
      const urlTab = params.get("tab");
      const urlThread = params.get("thread");
      const urlRun = params.get("run");

      if (urlTab === "chat") {
        router.replace(
          urlThread ? `/?thread=${encodeURIComponent(urlThread)}` : "/",
        );
        return;
      }

      if (!cancelled) {
        if (urlTab === "pipeline" || urlTab === "health") {
          setTab(urlTab);
        }
        if (urlRun) setSelectedRunId(urlRun);
      }

      try {
        const res = await fetch("/api/readiness", { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) {
          setError(`API returned ${res.status}`);
          return;
        }
        const json = (await res.json()) as ReadinessPayload;
        if (!cancelled) setData(json);
      } catch {
        if (!cancelled) setError("Không thể kết nối /api/readiness");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  const anomalyRunCount = useMemo(
    () =>
      (data?.recentRuns ?? []).filter(
        (r) =>
          r.hasError ||
          r.fallbackCount > 0 ||
          r.evalVerdict === "fail" ||
          r.evalVerdict === "warn",
      ).length,
    [data?.recentRuns],
  );

  const switchTab = (next: TabId) => {
    setTab(next);
    syncUrlParams(next, selectedRunId);
  };

  const openRunInPipeline = (runId: string) => {
    setSelectedRunId(runId);
    setTab("pipeline");
    syncUrlParams("pipeline", runId);
  };

  const openThreadInChat = (threadId: string) => {
    router.push(`/?thread=${encodeURIComponent(threadId)}`);
  };

  const dailyPct = data
    ? Math.min(
        100,
        data.budget.policy.maxCostUsdPerDay > 0
          ? (data.budget.daily.costUsd / data.budget.policy.maxCostUsdPerDay) * 100
          : 0,
      )
    : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-lg font-semibold text-ink">
              <Activity className="h-5 w-5 text-accent" />
              Giám sát hệ thống
            </h1>
            <p className="mt-0.5 text-xs text-ink-faint">
              100% dữ liệu sống từ SQLite &amp; provider control plane (che secret tự động).
              {data ? ` Cập nhật: ${new Date(data.generatedAt).toLocaleString("vi-VN")}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Làm mới
          </button>
        </div>

        {/* 2-Tab Console Bar */}
        <div className="inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-line bg-surface-subtle p-1">
          <button
            type="button"
            onClick={() => switchTab("health")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === "health"
                ? "bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-line"
                : "text-ink-faint hover:text-ink"
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>Sức khỏe hệ thống</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab("pipeline")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === "pipeline"
                ? "bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-line"
                : "text-ink-faint hover:text-ink"
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>Pipeline Runs</span>
            {data && (
              <span className="rounded-full bg-surface-active px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-muted">
                {data.recentRuns.length}
              </span>
            )}
            {anomalyRunCount > 0 && (
              <span className="rounded-full bg-warn-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-warn-text">
                {anomalyRunCount} cảnh báo
              </span>
            )}
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text">
            {error}
          </div>
        )}

        {!data && loading && (
          <div className="rounded-lg border border-line bg-surface p-8 text-center text-xs text-ink-faint">
            Đang tải dữ liệu giám sát từ SQLite…
          </div>
        )}

        {data && tab === "health" && (
          <div className="space-y-6">
            {/* Summary KPI Cards */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-[11px] font-medium text-ink-faint">
                  Research Runs / Steps
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                  {data.counts.runs} / {data.counts.steps}
                </div>
                <div className="mt-1 text-[11px] text-ink-subtle">
                  {data.counts.citations} citations đã lưu
                </div>
              </div>

              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-[11px] font-medium text-ink-faint">
                  Persisted Telemetry
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                  {data.telemetry.totalEvents}
                </div>
                <div className="mt-1 text-[11px] tabular-nums text-ink-subtle">
                  OK: {data.telemetry.okCount} · Avg: {data.telemetry.avgLatencyMs}ms · P95:{" "}
                  {data.telemetry.p95LatencyMs}ms
                </div>
              </div>

              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-[11px] font-medium text-ink-faint">
                  Chi tiêu hôm nay ({data.budget.daily.day})
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                  ${data.budget.daily.costUsd.toFixed(4)}
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-sidebar">
                  <div
                    className={`h-full transition-all ${
                      dailyPct >= 90 ? "bg-danger-text" : "bg-accent"
                    }`}
                    style={{ width: `${dailyPct}%` }}
                  />
                </div>
                <div className="mt-1 text-[11px] tabular-nums text-ink-subtle">
                  Cap: ${data.budget.policy.maxCostUsdPerDay.toFixed(2)}/ngày · $
                  {data.budget.policy.maxCostUsdPerRun.toFixed(2)}/run ·{" "}
                  {data.budget.policy.maxSteps} steps
                </div>
              </div>

              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-[11px] font-medium text-ink-faint">
                  Approvals &amp; Lessons
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                  {data.counts.pendingApprovals} pending
                </div>
                <div className="mt-1 text-[11px] tabular-nums text-ink-subtle">
                  Budget overrides: {data.counts.budgetOverrideApprovals} · Lessons:{" "}
                  {data.counts.approvedLessons}/{data.counts.approvedLessons + data.counts.draftLessons}
                </div>
              </div>
            </div>

            {/* Readiness Gate Checks */}
            <div className="overflow-hidden rounded-lg border border-line bg-surface">
              <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                System Gate Checks
              </div>
              <div className="divide-y divide-line-subtle">
                {data.checks.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      {c.status === "pass" ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                      ) : c.status === "warn" ? (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn-text" />
                      ) : (
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-ink-subtle" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-ink">{c.label}</div>
                        <div className="text-[11px] text-ink-faint">{c.detail}</div>
                      </div>
                    </div>
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${BADGE_CLASS[c.status] ?? ""}`}
                    >
                      {BADGE_LABEL[c.status] ?? c.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Providers Table */}
            <div className="overflow-hidden rounded-lg border border-line bg-surface">
              <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                Provider Control Plane (Persisted Breakers &amp; Probes)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-line text-ink-faint">
                      <th className="px-4 py-2.5">Provider</th>
                      <th className="px-4 py-2.5">Key Hint</th>
                      <th className="px-4 py-2.5">Probe</th>
                      <th className="px-4 py-2.5 text-right">Latency</th>
                      <th className="px-4 py-2.5">Circuit Breaker</th>
                      <th className="px-4 py-2.5 text-right">Discovered</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {data.providers.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-2.5 font-medium text-ink">{p.label}</td>
                        <td className="px-4 py-2.5 font-mono text-ink-muted">
                          {p.keyHint ?? (p.configured ? "configured" : "unset")}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-ink-muted">
                          {p.probeStatus}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-muted">
                          {p.probeLatencyMs !== null ? `${p.probeLatencyMs}ms` : "—"}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-ink">
                          {p.circuitState}
                          {p.consecutiveFailures > 0
                            ? ` (${p.consecutiveFailures} fails)`
                            : ""}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-muted">
                          {p.discoveredCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Recent Runs & Audit Logs */}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
                <div className="flex items-center justify-between border-b border-line px-4 py-3">
                  <span className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
                    Recent Research Runs
                  </span>
                  <button
                    type="button"
                    onClick={() => switchTab("pipeline")}
                    className="text-[11px] font-medium text-accent hover:underline"
                  >
                    Mở Pipeline Debugger →
                  </button>
                </div>
                {data.recentRuns.length === 0 ? (
                  <div className="p-4 text-xs text-ink-faint">
                    Chưa có run nào trong SQLite.
                  </div>
                ) : (
                  <div className="divide-y divide-line-subtle">
                    {data.recentRuns.slice(0, 10).map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => openRunInPipeline(r.id)}
                        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs hover:bg-surface-hover"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">
                            {r.title ?? r.query}
                          </div>
                          <div className="font-mono text-[10px] tabular-nums text-ink-faint">
                            {r.source} · {formatDuration(r.durationMs)} ·{" "}
                            {new Date(r.createdAt).toLocaleString("vi-VN")}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${
                            r.status === "failed"
                              ? "border-danger-border bg-danger-soft text-danger-text"
                              : r.status === "completed"
                                ? "border-accent-border bg-accent-soft text-accent"
                                : "border-line bg-surface-sidebar text-ink-muted"
                          }`}
                        >
                          {r.status}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
                <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                  Recent Audit Logs (Redacted)
                </div>
                {data.recentAudit.length === 0 ? (
                  <div className="p-4 text-xs text-ink-faint">
                    Chưa có audit log nào.
                  </div>
                ) : (
                  <div className="divide-y divide-line-subtle">
                    {data.recentAudit.slice(0, 12).map((l) => (
                      <div
                        key={l.id}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-mono text-ink">{l.action}</div>
                          <div className="truncate text-[10px] text-ink-faint">
                            {l.targetType}:{l.targetId}
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-ink-subtle">
                          {l.actorRole}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {data && tab === "pipeline" && (
          <PipelineRunsTab
            runs={data.recentRuns}
            runP95DurationMs={data.runP95DurationMs}
            selectedRunId={selectedRunId}
            onSelectRun={(rid) => {
              setSelectedRunId(rid);
              syncUrlParams("pipeline", rid);
            }}
            onRefreshAll={load}
            onOpenThread={openThreadInChat}
          />
        )}
    </div>
  );
}
