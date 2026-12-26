import type {
  TraceStepItem,
  TraceTelemetryItem,
} from "@/components/trace-waterfall";
import type {
  NormalizedRunErrorCode,
  Tier2JudgeSummary,
} from "@/lib/run-diagnostics";

export interface EnrichedRunSummary {
  id: string;
  query: string;
  mode: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  title: string | null;
  durationMs: number;
  source: "chat" | "schedule" | "api";
  threadId: string | null;
  threadTitle: string | null;
  hasError: boolean;
  fallbackCount: number;
  evalVerdict: "pass" | "warn" | "fail" | null;
  evalScore: number | null;
  totalCostUsd: number;
}

export interface EnrichedThreadSummary {
  id: string;
  title: string;
  agentProfileId: string | null;
  role: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  runCount: number;
  failedRunCount: number;
  latestRunId: string | null;
  latestRunStatus: string | null;
  latestRunDurationMs: number | null;
}

export interface ReadinessPayload {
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
  runP95DurationMs: number;
  budget: {
    policy: {
      maxCostUsdPerRun: number;
      maxCostUsdPerDay: number;
      maxSteps: number;
    };
    daily: { costUsd: number; entries: number; day: string };
    total: {
      totalEntries: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      totalCostUsd: number;
    };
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
  recentRuns: EnrichedRunSummary[];
  recentThreads: EnrichedThreadSummary[];
  recentAudit: Array<{
    id: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    createdAt: string;
  }>;
}

export interface RunTraceDetail {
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
  createdAt: string;
  updatedAt: string;
  thread?: { id: string; title: string } | null;
  plan: {
    goal?: string;
    strategy?: string;
    subQueries?: Array<{ id: string; question: string; angle?: string }>;
  } | null;
  critique: {
    score?: number;
    needsMoreResearch?: boolean;
    gaps?: string[];
    weaknesses?: string[];
    followUpQueries?: Array<{ id?: string; question: string }>;
    notes?: string;
  } | null;
  report: {
    title: string;
    executiveSummary: string;
    sections: Array<{ heading: string; bodyMarkdown: string }>;
    keyTakeaways: string[];
    limitations: string[];
    citations?: Array<{ id: string; title: string; url: string; snippet?: string }>;
  } | null;
  citations?: Array<{ id: string; title: string; url: string; snippet?: string }>;
  steps: TraceStepItem[];
  eval: { overallScore: number; verdict: "pass" | "warn" | "fail" } | null;
  tier2Eval?: Tier2JudgeSummary | null;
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
}

export interface ThreadMessageDetail {
  id: string;
  sender: "user" | "assistant" | "system";
  content: string;
  runId: string | null;
  meta: {
    agentName?: string;
    promptVersion?: number;
    skillsLoaded?: string[];
  } | null;
  createdAt: string;
  run: {
    id: string;
    status: string;
    errorMessage: string | null;
    errorCode?: NormalizedRunErrorCode | null;
    eval: { overallScore: number; verdict: "pass" | "warn" | "fail" } | null;
    tier2Eval?: Tier2JudgeSummary | null;
    report?: { title?: string } | null;
  } | null;
}

export interface ThreadDetailPayload {
  thread: {
    id: string;
    title: string;
    agentProfileId: string | null;
    role: string;
    createdAt: string;
    updatedAt: string;
  };
  messages: ThreadMessageDetail[];
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)}s`;
}

export function formatRelativeVi(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "—";
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return "Vừa xong";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}p trước`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}g trước`;
  return new Date(ts).toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
  });
}
