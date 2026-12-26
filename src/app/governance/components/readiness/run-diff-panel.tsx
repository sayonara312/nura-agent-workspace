"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, Loader2, X } from "lucide-react";
import {
  formatDuration,
  type EnrichedRunSummary,
  type RunTraceDetail,
} from "./types";

function getRunDurationMs(run: RunTraceDetail): number {
  return Math.max(0, Date.parse(run.updatedAt) - Date.parse(run.createdAt));
}

function getFallbackCount(run: RunTraceDetail): number {
  return run.trace.telemetry.reduce((sum, t) => sum + t.fallbacksUsed, 0);
}

function getStageStatus(
  run: RunTraceDetail,
  stage: "plan" | "researcher" | "critique" | "synthesize",
): string {
  const steps = run.steps.filter((s) => s.stepName === stage);
  if (steps.length === 0) return "—";
  if (steps.some((s) => s.status === "failed")) return "failed";
  if (steps.some((s) => s.status === "done")) return "done";
  return steps[steps.length - 1]?.status ?? "—";
}

function deltaClass(delta: number, lowerIsBetter: boolean): string {
  if (delta === 0) return "text-ink-faint";
  const improved = lowerIsBetter ? delta < 0 : delta > 0;
  return improved ? "text-accent" : "text-danger-text";
}

export function RunDiffPanel({
  baseRun,
  allRuns,
  initialCompareRunId,
  onClose,
}: {
  baseRun: RunTraceDetail;
  allRuns: EnrichedRunSummary[];
  initialCompareRunId?: string | null;
  onClose: () => void;
}) {
  const candidates = useMemo(
    () => allRuns.filter((r) => r.id !== baseRun.id),
    [allRuns, baseRun.id],
  );
  const [compareRunId, setCompareRunId] = useState<string>(
    initialCompareRunId && initialCompareRunId !== baseRun.id
      ? initialCompareRunId
      : candidates[0]?.id ?? "",
  );
  const [compareRun, setCompareRun] = useState<RunTraceDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!compareRunId) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(compareRunId)}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          if (!cancelled) setError(`Không thể tải run ${compareRunId.slice(0, 8)} (${res.status}).`);
          return;
        }
        const data = (await res.json()) as { run: RunTraceDetail };
        if (!cancelled) setCompareRun(data.run);
      } catch {
        if (!cancelled) setError("Lỗi mạng khi tải dữ liệu so sánh.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [compareRunId]);

  const baseDuration = getRunDurationMs(baseRun);
  const compDuration = compareRun ? getRunDurationMs(compareRun) : 0;
  const baseFb = getFallbackCount(baseRun);
  const compFb = compareRun ? getFallbackCount(compareRun) : 0;
  const baseTokens = baseRun.trace.totalInputTokens + baseRun.trace.totalOutputTokens;
  const compTokens = compareRun
    ? compareRun.trace.totalInputTokens + compareRun.trace.totalOutputTokens
    : 0;
  const baseUnsupported = baseRun.tier2Eval?.unsupportedClaims.length ?? 0;
  const compUnsupported = compareRun?.tier2Eval?.unsupportedClaims.length ?? 0;

  return (
    <div className="overflow-hidden rounded-lg border border-accent-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-accent-tint px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-accent">
          <ArrowLeftRight className="h-3.5 w-3.5" />
          <span>So sánh (Diff)</span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <select
            aria-label="Chọn run so sánh"
            value={compareRunId}
            onChange={(e) => setCompareRunId(e.target.value)}
            className="max-w-[260px] rounded border border-line bg-surface px-2 py-1 text-[11px] text-ink focus:border-accent focus:outline-none"
          >
            {candidates.length === 0 ? (
              <option value="">Không có run khác để so sánh</option>
            ) : (
              candidates.map((r) => (
                <option key={r.id} value={r.id}>
                  [{r.status}] {r.id.slice(0, 8)} · {(r.title ?? r.query).slice(0, 36)}
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng so sánh"
            className="rounded p-1 text-ink-muted hover:bg-surface hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 p-6 text-xs text-ink-faint">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Đang tải dữ liệu so sánh…</span>
        </div>
      ) : error ? (
        <div className="p-4 text-xs text-danger-text">{error}</div>
      ) : !compareRun ? (
        <div className="p-4 text-xs text-ink-faint">
          Chọn một run khác để so sánh chi tiết bước, độ trễ, chi phí và eval.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-left text-xs">
            <thead>
              <tr className="border-b border-line bg-surface-subtle text-[10.5px] uppercase tracking-wider text-ink-faint">
                <th className="px-4 py-2">Chỉ số</th>
                <th className="px-4 py-2 font-mono">Run A ({baseRun.id.slice(0, 8)})</th>
                <th className="px-4 py-2 font-mono">Run B ({compareRun.id.slice(0, 8)})</th>
                <th className="px-4 py-2 text-right">Chênh lệch (B − A)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle tabular-nums">
              <tr>
                <td className="px-4 py-2 font-medium text-ink">Trạng thái</td>
                <td className="px-4 py-2 font-mono text-ink-muted">{baseRun.status}</td>
                <td className="px-4 py-2 font-mono text-ink-muted">{compareRun.status}</td>
                <td className="px-4 py-2 text-right text-ink-faint">
                  {baseRun.status === compareRun.status ? "Không đổi" : "Khác"}
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2 font-medium text-ink">Độ trễ</td>
                <td className="px-4 py-2 font-mono">{formatDuration(baseDuration)}</td>
                <td className="px-4 py-2 font-mono">{formatDuration(compDuration)}</td>
                <td className={`px-4 py-2 text-right font-mono ${deltaClass(compDuration - baseDuration, true)}`}>
                  {compDuration - baseDuration >= 0 ? "+" : ""}
                  {formatDuration(compDuration - baseDuration)}
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2 font-medium text-ink">Chi phí (USD)</td>
                <td className="px-4 py-2 font-mono">${baseRun.trace.totalCostUsd.toFixed(4)}</td>
                <td className="px-4 py-2 font-mono">${compareRun.trace.totalCostUsd.toFixed(4)}</td>
                <td
                  className={`px-4 py-2 text-right font-mono ${deltaClass(
                    compareRun.trace.totalCostUsd - baseRun.trace.totalCostUsd,
                    true,
                  )}`}
                >
                  {compareRun.trace.totalCostUsd - baseRun.trace.totalCostUsd >= 0 ? "+" : ""}
                  ${(compareRun.trace.totalCostUsd - baseRun.trace.totalCostUsd).toFixed(4)}
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2 font-medium text-ink">Tokens</td>
                <td className="px-4 py-2 font-mono">{baseTokens}</td>
                <td className="px-4 py-2 font-mono">{compTokens}</td>
                <td className={`px-4 py-2 text-right font-mono ${deltaClass(compTokens - baseTokens, true)}`}>
                  {compTokens - baseTokens >= 0 ? "+" : ""}
                  {compTokens - baseTokens}
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2 font-medium text-ink">Fallbacks</td>
                <td className="px-4 py-2 font-mono">{baseFb}</td>
                <td className="px-4 py-2 font-mono">{compFb}</td>
                <td className={`px-4 py-2 text-right font-mono ${deltaClass(compFb - baseFb, true)}`}>
                  {compFb - baseFb >= 0 ? "+" : ""}
                  {compFb - baseFb}
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2 font-medium text-ink">Eval Tier-1</td>
                <td className="px-4 py-2 font-mono">
                  {baseRun.eval ? `${baseRun.eval.overallScore} (${baseRun.eval.verdict})` : "—"}
                </td>
                <td className="px-4 py-2 font-mono">
                  {compareRun.eval ? `${compareRun.eval.overallScore} (${compareRun.eval.verdict})` : "—"}
                </td>
                <td
                  className={`px-4 py-2 text-right font-mono ${
                    baseRun.eval && compareRun.eval
                      ? deltaClass(compareRun.eval.overallScore - baseRun.eval.overallScore, false)
                      : "text-ink-faint"
                  }`}
                >
                  {baseRun.eval && compareRun.eval
                    ? `${compareRun.eval.overallScore - baseRun.eval.overallScore >= 0 ? "+" : ""}${
                        compareRun.eval.overallScore - baseRun.eval.overallScore
                      }`
                    : "—"}
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2 font-medium text-ink">Claim thiếu nguồn</td>
                <td className="px-4 py-2 font-mono">{baseUnsupported}</td>
                <td className="px-4 py-2 font-mono">{compUnsupported}</td>
                <td className={`px-4 py-2 text-right font-mono ${deltaClass(compUnsupported - baseUnsupported, true)}`}>
                  {compUnsupported - baseUnsupported >= 0 ? "+" : ""}
                  {compUnsupported - baseUnsupported}
                </td>
              </tr>
              {(["plan", "researcher", "critique", "synthesize"] as const).map((stage) => {
                const a = getStageStatus(baseRun, stage);
                const b = getStageStatus(compareRun, stage);
                return (
                  <tr key={stage} className="bg-surface-subtle/40">
                    <td className="px-4 py-1.5 font-mono text-[11px] text-ink-muted">
                      step:{stage}
                    </td>
                    <td className="px-4 py-1.5 font-mono text-[11px]">{a}</td>
                    <td className="px-4 py-1.5 font-mono text-[11px]">{b}</td>
                    <td className="px-4 py-1.5 text-right text-[11px] text-ink-faint">
                      {a === b ? "Giống" : "Đổi"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
