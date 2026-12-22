"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";

interface ReadinessPayload {
  generatedAt: string;
  checks: Array<{
    id: string;
    label: string;
    status: "pass" | "warn" | "environment_blocked" | "local_only";
    detail: string;
  }>;
  counts: {
    runs: number;
    steps: number;
    citations: number;
    pendingApprovals: number;
    budgetOverrideApprovals: number;
    approvedLessons: number;
    draftLessons: number;
  };
  telemetry: {
    totalEvents: number;
    okCount: number;
    exhaustedCount: number;
    noCandidatesCount: number;
    budgetBlockedCount: number;
    totalFallbacksUsed: number;
    avgLatencyMs: number;
    p95LatencyMs: number;
  };
  budget: {
    policy: {
      maxCostUsdPerRun: number;
      maxCostUsdPerDay: number;
      maxSteps: number;
    };
    daily: { costUsd: number; entries: number; day: string };
    total: { totalEntries: number; totalInputTokens: number; totalOutputTokens: number; totalCostUsd: number };
  };
  providers: Array<{
    id: string;
    label: string;
    configured: boolean;
    keyHint: string | null;
    probeStatus: string;
    probeLatencyMs: number | null;
    probeCheckedAt: string | null;
    circuitState: string;
    consecutiveFailures: number;
    discoveredCount: number;
  }>;
  recentRuns: Array<{
    id: string;
    query: string;
    mode: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  }>;
  recentAudit: Array<{
    id: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    createdAt: string;
  }>;
}

const BADGE_CLASS: Record<string, string> = {
  pass: "bg-[#10b981]/15 text-[#10b981] border-[#10b981]/30",
  warn: "bg-[#f59e0b]/15 text-[#f59e0b] border-[#f59e0b]/30",
  environment_blocked: "bg-[#ef4444]/15 text-[#ef4444] border-[#ef4444]/30",
  local_only: "bg-surface-sidebar text-ink-muted border-line",
};

const BADGE_LABEL: Record<string, string> = {
  pass: "PASS",
  warn: "WARN",
  environment_blocked: "ENVIRONMENT_BLOCKED",
  local_only: "LOCAL_ONLY",
};

export default function ReadinessPage() {
  const [data, setData] = useState<ReadinessPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
  }, []);

  const dailyPct =
    data && data.budget.policy.maxCostUsdPerDay > 0
      ? Math.min(100, (data.budget.daily.costUsd / data.budget.policy.maxCostUsdPerDay) * 100)
      : 0;

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-ink">
              <Activity className="h-5 w-5 text-accent" />
              <span>L4 Readiness Dashboard</span>
            </h1>
            <p className="mt-0.5 text-xs text-ink-faint">
              100% dữ liệu sống từ SQLite &amp; provider control plane (không số hardcode).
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
            <span>Làm mới</span>
          </button>
        </div>

        {error ? (
          <div className="rounded-lg border border-[#ef4444]/40 bg-surface p-4 text-sm text-[#ef4444]">
            {error}
          </div>
        ) : !data ? (
          <div className="rounded-lg border border-line bg-surface p-6 text-sm text-ink-faint">
            Đang tải dữ liệu thực tế từ database…
          </div>
        ) : (
          <>
            {/* Live KPIs */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-xs text-ink-faint">Research Runs / Steps</div>
                <div className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                  {data.counts.runs} / {data.counts.steps}
                </div>
                <div className="mt-1 text-[11px] text-ink-subtle tabular-nums">
                  {data.counts.citations} citations đã lưu
                </div>
              </div>
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-xs text-ink-faint">Persisted Telemetry</div>
                <div className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                  {data.telemetry.totalEvents}
                </div>
                <div className="mt-1 text-[11px] text-ink-subtle tabular-nums">
                  OK: {data.telemetry.okCount} · Avg: {data.telemetry.avgLatencyMs}ms · P95: {data.telemetry.p95LatencyMs}ms
                </div>
              </div>
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-xs text-ink-faint">Chi tiêu hôm nay ({data.budget.daily.day})</div>
                <div className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                  ${data.budget.daily.costUsd.toFixed(4)}
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded bg-surface-sidebar">
                  <div
                    className={`h-full ${dailyPct >= 90 ? "bg-[#ef4444]" : dailyPct >= 70 ? "bg-[#f59e0b]" : "bg-[#10b981]"}`}
                    style={{ width: `${dailyPct}%` }}
                  />
                </div>
                <div className="mt-1 text-[11px] text-ink-subtle tabular-nums">
                  Cap: ${data.budget.policy.maxCostUsdPerDay.toFixed(2)}/ngày · ${data.budget.policy.maxCostUsdPerRun.toFixed(2)}/run · {data.budget.policy.maxSteps} steps
                </div>
              </div>
              <div className="rounded-lg border border-line bg-surface p-4">
                <div className="text-xs text-ink-faint">Approvals &amp; Lessons</div>
                <div className="mt-1 font-mono text-lg font-semibold text-ink tabular-nums">
                  {data.counts.pendingApprovals} pending
                </div>
                <div className="mt-1 text-[11px] text-ink-subtle tabular-nums">
                  Budget overrides: {data.counts.budgetOverrideApprovals} · Lessons: {data.counts.approvedLessons}/{data.counts.draftLessons}
                </div>
              </div>
            </div>

            {/* Readiness Checks */}
            <div className="overflow-hidden rounded-lg border border-line bg-surface">
              <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                L4 Gate Checks
              </div>
              <div className="divide-y divide-line-subtle">
                {data.checks.map((c) => (
                  <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="flex min-w-0 items-start gap-2.5">
                      {c.status === "pass" ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#10b981]" />
                      ) : c.status === "warn" ? (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#f59e0b]" />
                      ) : (
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" />
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-ink">{c.label}</div>
                        <div className="text-xs text-ink-faint">{c.detail}</div>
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
                        <td className="px-4 py-2.5 font-mono text-ink-muted">{p.probeStatus}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-muted">
                          {p.probeLatencyMs !== null ? `${p.probeLatencyMs}ms` : "—"}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-ink">
                          {p.circuitState}
                          {p.consecutiveFailures > 0 ? ` (${p.consecutiveFailures} fails)` : ""}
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
                <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                  Recent Research Runs (Trace Waterfall)
                </div>
                {data.recentRuns.length === 0 ? (
                  <div className="p-4 text-xs text-ink-faint">Chưa có run nào trong SQLite.</div>
                ) : (
                  <div className="divide-y divide-line-subtle">
                    {data.recentRuns.map((r) => (
                      <Link
                        key={r.id}
                        href={`/runs/${r.id}`}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-surface-hover"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">{r.query}</div>
                          <div className="font-mono text-[10px] text-ink-faint">
                            {r.mode} · {new Date(r.createdAt).toLocaleString("vi-VN")}
                          </div>
                        </div>
                        <span className="shrink-0 rounded border border-line bg-surface-sidebar px-2 py-0.5 font-mono text-[10px] uppercase text-ink-muted">
                          {r.status}
                        </span>
                      </Link>
                    ))}
                  </div>
                )}
              </div>

              <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
                <div className="border-b border-line px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                  Recent Audit Logs (Redacted)
                </div>
                {data.recentAudit.length === 0 ? (
                  <div className="p-4 text-xs text-ink-faint">Chưa có audit log nào.</div>
                ) : (
                  <div className="divide-y divide-line-subtle">
                    {data.recentAudit.map((l) => (
                      <div key={l.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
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
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}
