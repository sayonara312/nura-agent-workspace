"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  GitBranch,
  Loader2,
  XCircle,
} from "lucide-react";
import type {
  AgentActivityRecord,
  AgentActivityStatus,
} from "@/lib/agent-activity";

function formatCompactDuration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return null;
  }
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)}s`;
}

function StepIcon({ status }: { status: AgentActivityStatus }) {
  if (status === "running") {
    return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />;
  }
  if (status === "done") {
    return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-accent" />;
  }
  if (status === "warn") {
    return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn-text" />;
  }
  if (status === "failed") {
    return <XCircle className="h-3.5 w-3.5 shrink-0 text-danger-text" />;
  }
  return <Clock className="h-3.5 w-3.5 shrink-0 text-ink-placeholder" />;
}

export function AgentActivityBlock({
  activity,
  runId,
  onInspectDeep,
}: {
  activity: AgentActivityRecord;
  runId?: string | null;
  onInspectDeep?: (runId: string) => void;
}) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const isRunning = activity.status === "running";
  const isFailed = activity.status === "failed";
  const expanded = manualOpen ?? (isRunning || isFailed);

  const durationText = formatCompactDuration(activity.durationMs);
  const costText =
    typeof activity.costUsd === "number" && activity.costUsd > 0
      ? `$${activity.costUsd.toFixed(4)}`
      : null;

  const headerTone = isFailed
    ? "border-danger-border bg-danger-soft/50 text-danger-text"
    : isRunning
      ? "border-accent-border bg-accent-tint/60 text-ink"
      : "border-line bg-surface-subtle text-ink-muted";

  return (
    <div className={`min-w-0 overflow-hidden rounded-lg border ${headerTone}`}>
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setManualOpen(!expanded)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[11.5px]"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
          )}
          <StepIcon
            status={
              isRunning
                ? "running"
                : isFailed
                  ? "failed"
                  : activity.status === "cancelled"
                    ? "warn"
                    : "done"
            }
          />
          <span className="min-w-0 truncate font-medium text-ink">
            {activity.summaryLine}
          </span>
          {(durationText || costText) && (
            <span className="ml-auto hidden shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums text-ink-faint sm:inline-flex">
              {durationText && <span>{durationText}</span>}
              {durationText && costText && <span aria-hidden="true">·</span>}
              {costText && <span>{costText}</span>}
            </span>
          )}
        </button>

        {runId && onInspectDeep && (
          <button
            type="button"
            onClick={() => onInspectDeep(runId)}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 text-[10.5px] font-medium text-ink-muted hover:border-accent-border hover:text-accent"
          >
            <GitBranch className="h-3 w-3" />
            <span>Soi sâu</span>
          </button>
        )}
      </div>

      {expanded && (
        <div className="space-y-1.5 border-t border-line-subtle bg-surface px-3 py-2.5">
          {activity.steps.map((step, idx) => {
            const stepDur = formatCompactDuration(step.durationMs);
            return (
              <div
                key={`${step.label}-${idx}`}
                className="flex min-w-0 items-start gap-2 text-[11.5px]"
              >
                <div className="mt-0.5 shrink-0">
                  <StepIcon status={step.status} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium text-ink">{step.label}</span>
                    {stepDur && (
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-faint">
                        {stepDur}
                      </span>
                    )}
                  </div>
                  {step.detail && (
                    <p className="mt-0.5 break-words text-[10.5px] text-ink-faint">
                      {step.detail}
                    </p>
                  )}
                </div>
              </div>
            );
          })}

          {(activity.modelUsed || (activity.fallbacksUsed ?? 0) > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-line-subtle pt-1.5 font-mono text-[10px] tabular-nums text-ink-faint">
              {activity.modelUsed && (
                <span>
                  {[activity.providerId, activity.modelUsed]
                    .filter(Boolean)
                    .join(" / ")}
                </span>
              )}
              {(activity.fallbacksUsed ?? 0) > 0 && (
                <span className="rounded bg-warn-soft px-1.5 py-0.5 text-warn-text">
                  fallback: {activity.fallbacksUsed}
                </span>
              )}
              {durationText && <span className="sm:hidden">{durationText}</span>}
              {costText && <span className="sm:hidden">{costText}</span>}
            </div>
          )}

          {activity.errorMessage && (
            <div className="rounded border border-danger-border bg-danger-soft px-2.5 py-1.5 text-[11px] text-danger-text">
              {activity.errorMessage}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
