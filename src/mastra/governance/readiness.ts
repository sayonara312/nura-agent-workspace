import { count, desc, eq, inArray } from "drizzle-orm";
import { db, ensureDbInitialized } from "@/db";
import {
  agentLessons,
  approvalRequests,
  auditLogs,
  messages,
  researchCitations,
  researchRuns,
  researchSteps,
  runtimeTelemetry,
  threads,
  usageLedger,
} from "@/db/schema";
import { getDailyUsageTotal, getUsageSummary } from "@/db/governance-repository";
import { ensureTelemetryHydrated } from "@/db/telemetry-bootstrap";
import { getTelemetryAggregateStats } from "@/db/telemetry-repository";
import {
  capVerdictForNewsItems,
  extractTier2JudgeFromSteps,
} from "@/lib/run-diagnostics";
import { isAuthProxySecretConfigured } from "@/mastra/auth/scopes";
import { evaluateReport } from "@/mastra/evals/report-scorer";
import { getBudgetPolicy } from "@/mastra/governance/budget";
import { listCredentialStatuses } from "@/mastra/models/credentials";
import { listProviderStatuses, redactSecrets } from "@/mastra/models/registry";
import { resolveSecretStoreMode } from "@/mastra/models/secret-vault";
import type { ResearchReport } from "@/mastra/schemas/research";

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function computeP95(values: number[], fallback: number): number {
  const positive = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (positive.length === 0) return fallback;
  const idx = Math.min(positive.length - 1, Math.ceil(positive.length * 0.95) - 1);
  return positive[idx] ?? fallback;
}

/**
 * Shared payload builder for `GET /api/readiness` so both the HTTP route and
 * contract tests execute the exact same readiness & secret-redaction logic.
 */
export async function buildReadinessPayload() {
  await ensureDbInitialized();
  await ensureTelemetryHydrated();

  const [
    runCountRow,
    stepCountRow,
    citationCountRow,
    pendingApprovalsRow,
    pendingBudgetApprovalsRow,
    approvedLessonsRow,
    draftLessonsRow,
    rawRecentRuns,
    rawRecentThreads,
    recentAudit,
    telemetryStats,
    usageSummary,
    dailyUsage,
  ] = await Promise.all([
    db.select({ value: count() }).from(researchRuns),
    db.select({ value: count() }).from(researchSteps),
    db.select({ value: count() }).from(researchCitations),
    db
      .select({ value: count() })
      .from(approvalRequests)
      .where(eq(approvalRequests.status, "pending")),
    db
      .select({ value: count() })
      .from(approvalRequests)
      .where(eq(approvalRequests.actionType, "budget.override")),
    db
      .select({ value: count() })
      .from(agentLessons)
      .where(eq(agentLessons.status, "approved")),
    db
      .select({ value: count() })
      .from(agentLessons)
      .where(eq(agentLessons.status, "draft")),
    db
      .select({
        id: researchRuns.id,
        query: researchRuns.query,
        mode: researchRuns.mode,
        status: researchRuns.status,
        reportJson: researchRuns.reportJson,
        createdAt: researchRuns.createdAt,
        updatedAt: researchRuns.updatedAt,
      })
      .from(researchRuns)
      .orderBy(desc(researchRuns.createdAt))
      .limit(40),
    db
      .select({
        id: threads.id,
        title: threads.title,
        agentProfileId: threads.agentProfileId,
        role: threads.role,
        createdAt: threads.createdAt,
        updatedAt: threads.updatedAt,
      })
      .from(threads)
      .orderBy(desc(threads.updatedAt))
      .limit(40),
    db
      .select({
        id: auditLogs.id,
        actorRole: auditLogs.actorRole,
        action: auditLogs.action,
        targetType: auditLogs.targetType,
        targetId: auditLogs.targetId,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(20),
    getTelemetryAggregateStats(),
    getUsageSummary(),
    getDailyUsageTotal(),
  ]);

  const runIds = rawRecentRuns.map((r) => r.id);
  const threadIds = rawRecentThreads.map((t) => t.id);

  const [runStepsRows, runTelemetryRows, runUsageRows, runMessagesRows, threadMessagesRows] =
    await Promise.all([
      runIds.length > 0
        ? db
            .select({
              id: researchSteps.id,
              runId: researchSteps.runId,
              stepName: researchSteps.stepName,
              status: researchSteps.status,
              payloadJson: researchSteps.payloadJson,
            })
            .from(researchSteps)
            .where(inArray(researchSteps.runId, runIds))
        : Promise.resolve([]),
      runIds.length > 0
        ? db
            .select({
              runId: runtimeTelemetry.runId,
              outcome: runtimeTelemetry.outcome,
              errorClass: runtimeTelemetry.errorClass,
              fallbacksUsed: runtimeTelemetry.fallbacksUsed,
            })
            .from(runtimeTelemetry)
            .where(inArray(runtimeTelemetry.runId, runIds))
        : Promise.resolve([]),
      runIds.length > 0
        ? db
            .select({
              runId: usageLedger.runId,
              estimatedCostUsd: usageLedger.estimatedCostUsd,
            })
            .from(usageLedger)
            .where(inArray(usageLedger.runId, runIds))
        : Promise.resolve([]),
      runIds.length > 0
        ? db
            .select({
              runId: messages.runId,
              threadId: messages.threadId,
            })
            .from(messages)
            .where(inArray(messages.runId, runIds))
        : Promise.resolve([]),
      threadIds.length > 0
        ? db
            .select({
              threadId: messages.threadId,
              runId: messages.runId,
              createdAt: messages.createdAt,
            })
            .from(messages)
            .where(inArray(messages.threadId, threadIds))
        : Promise.resolve([]),
    ]);

  // Lookup thread titles for any linked runs not in rawRecentThreads
  const knownThreadTitles = new Map<string, string>(
    rawRecentThreads.map((t) => [t.id, redactSecrets(t.title)]),
  );
  const missingThreadIds = Array.from(
    new Set(
      runMessagesRows
        .map((m) => m.threadId)
        .filter((tid) => !knownThreadTitles.has(tid)),
    ),
  );
  if (missingThreadIds.length > 0) {
    const extraThreads = await db
      .select({ id: threads.id, title: threads.title })
      .from(threads)
      .where(inArray(threads.id, missingThreadIds));
    for (const et of extraThreads) {
      knownThreadTitles.set(et.id, redactSecrets(et.title));
    }
  }

  // Lookup run status/duration for any thread-linked runs missing from rawRecentRuns
  const runMetaMap = new Map<
    string,
    { status: string; durationMs: number; hasError: boolean }
  >();
  const threadRunIds = Array.from(
    new Set(
      threadMessagesRows
        .map((m) => m.runId)
        .filter((rid): rid is string => Boolean(rid)),
    ),
  );
  const missingRunIds = threadRunIds.filter(
    (rid) => !rawRecentRuns.some((r) => r.id === rid),
  );
  if (missingRunIds.length > 0) {
    const extraRuns = await db
      .select({
        id: researchRuns.id,
        status: researchRuns.status,
        createdAt: researchRuns.createdAt,
        updatedAt: researchRuns.updatedAt,
      })
      .from(researchRuns)
      .where(inArray(researchRuns.id, missingRunIds));
    for (const er of extraRuns) {
      runMetaMap.set(er.id, {
        status: er.status,
        durationMs: Math.max(0, Date.parse(er.updatedAt) - Date.parse(er.createdAt)),
        hasError: er.status === "failed",
      });
    }
  }

  const stepsByRun = new Map<
    string,
    Array<{ id: string; stepName: string; status: string; payload: unknown }>
  >();
  for (const s of runStepsRows) {
    const list = stepsByRun.get(s.runId) ?? [];
    list.push({
      id: s.id,
      stepName: s.stepName,
      status: s.status,
      payload: safeParseJson(s.payloadJson),
    });
    stepsByRun.set(s.runId, list);
  }

  const telemetryByRun = new Map<
    string,
    { fallbacks: number; hasError: boolean }
  >();
  for (const tel of runTelemetryRows) {
    if (!tel.runId) continue;
    const prev = telemetryByRun.get(tel.runId) ?? { fallbacks: 0, hasError: false };
    telemetryByRun.set(tel.runId, {
      fallbacks: prev.fallbacks + tel.fallbacksUsed,
      hasError: prev.hasError || tel.outcome !== "ok" || Boolean(tel.errorClass),
    });
  }

  const costByRun = new Map<string, number>();
  for (const u of runUsageRows) {
    const prev = costByRun.get(u.runId) ?? 0;
    costByRun.set(u.runId, prev + (Number(u.estimatedCostUsd) || 0));
  }

  const threadByRun = new Map<string, string>();
  for (const rm of runMessagesRows) {
    if (rm.runId && !threadByRun.has(rm.runId)) {
      threadByRun.set(rm.runId, rm.threadId);
    }
  }

  const recentRuns = rawRecentRuns.map((r) => {
    const report = safeParseJson<ResearchReport>(r.reportJson);
    const steps = stepsByRun.get(r.id) ?? [];
    const tier2Eval = extractTier2JudgeFromSteps(steps);
    const evalResult = report
      ? capVerdictForNewsItems(evaluateReport(report), tier2Eval)
      : null;
    const telAgg = telemetryByRun.get(r.id);
    const stepFailed = steps.some((s) => s.status === "failed");
    const hasError = r.status === "failed" || stepFailed || Boolean(telAgg?.hasError);
    const durationMs = Math.max(0, Date.parse(r.updatedAt) - Date.parse(r.createdAt));
    const linkedThreadId = threadByRun.get(r.id) ?? null;
    const source: "chat" | "schedule" | "api" = linkedThreadId
      ? "chat"
      : r.query.startsWith("[Schedule:")
        ? "schedule"
        : "api";

    runMetaMap.set(r.id, {
      status: r.status,
      durationMs,
      hasError,
    });

    return {
      id: r.id,
      query: redactSecrets(r.query),
      mode: r.mode,
      status: r.status,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      title: report?.title ? redactSecrets(report.title) : null,
      durationMs,
      source,
      threadId: linkedThreadId,
      threadTitle: linkedThreadId ? knownThreadTitles.get(linkedThreadId) ?? null : null,
      hasError,
      fallbackCount: telAgg?.fallbacks ?? 0,
      evalVerdict: evalResult ? evalResult.verdict : null,
      evalScore: evalResult ? evalResult.overallScore : null,
      totalCostUsd: Number((costByRun.get(r.id) ?? 0).toFixed(6)),
    };
  });

  const runP95DurationMs = computeP95(
    recentRuns.map((r) => r.durationMs),
    telemetryStats.p95LatencyMs,
  );

  // Group message & run metadata per thread
  const messagesByThread = new Map<
    string,
    Array<{ runId: string | null; createdAt: string }>
  >();
  for (const m of threadMessagesRows) {
    const list = messagesByThread.get(m.threadId) ?? [];
    list.push({ runId: m.runId, createdAt: m.createdAt });
    messagesByThread.set(m.threadId, list);
  }

  const recentThreads = rawRecentThreads.map((t) => {
    const msgs = messagesByThread.get(t.id) ?? [];
    const linkedRuns = msgs
      .filter((m): m is { runId: string; createdAt: string } => Boolean(m.runId))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const uniqueRunIds = Array.from(new Set(linkedRuns.map((m) => m.runId)));
    const failedRunCount = uniqueRunIds.filter(
      (rid) => runMetaMap.get(rid)?.hasError,
    ).length;
    const latestRunId = linkedRuns[0]?.runId ?? null;
    const latestMeta = latestRunId ? runMetaMap.get(latestRunId) : undefined;

    return {
      id: t.id,
      title: redactSecrets(t.title),
      agentProfileId: t.agentProfileId,
      role: t.role,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      messageCount: msgs.length,
      runCount: uniqueRunIds.length,
      failedRunCount,
      latestRunId,
      latestRunStatus: latestMeta?.status ?? null,
      latestRunDurationMs: latestMeta?.durationMs ?? null,
    };
  });

  const providers = listProviderStatuses();
  const credentials = listCredentialStatuses();
  const secretStoreMode = resolveSecretStoreMode();
  const configuredProviders = providers.filter((p) => p.configured);
  const configuredCredentials = credentials.filter((c) => c.configured);
  const healthyProviders = providers.filter((p) => p.probe.status === "healthy");
  const openBreakers = providers.filter((p) => p.circuit.state === "open");
  const budgetPolicy = getBudgetPolicy();
  const authProxySecretConfigured = isAuthProxySecretConfigured();
  const isProduction = process.env.NODE_ENV === "production";

  const checks = [
    {
      id: "sqlite-persistence",
      label: "Durable SQLite Telemetry & Checkpoints",
      status: "pass" as const,
      detail: `${runCountRow[0]?.value ?? 0} runs, ${stepCountRow[0]?.value ?? 0} steps, ${telemetryStats.totalEvents} telemetry events persisted`,
    },
    {
      id: "budget-enforcement",
      label: "Fail-Closed Budget Cap Gate",
      status: dailyUsage.costUsd >= budgetPolicy.maxCostUsdPerDay ? ("warn" as const) : ("pass" as const),
      detail: `Daily $${dailyUsage.costUsd.toFixed(4)} / $${budgetPolicy.maxCostUsdPerDay.toFixed(2)} · Per-run cap $${budgetPolicy.maxCostUsdPerRun.toFixed(2)} · Max steps ${budgetPolicy.maxSteps}`,
    },
    {
      id: "provider-control-plane",
      label: "LLM Provider Connectivity",
      status:
        configuredProviders.length === 0
          ? ("environment_blocked" as const)
          : openBreakers.length > 0
            ? ("warn" as const)
            : healthyProviders.length > 0
              ? ("pass" as const)
              : ("environment_blocked" as const),
      detail: `${configuredProviders.length}/${providers.length} configured · ${healthyProviders.length} healthy probe · ${openBreakers.length} open breaker`,
    },
    {
      id: "local-queue-runtime",
      label: "Background Queue Runtime",
      status: "local_only" as const,
      detail: "In-process SQLite queue active (external Inngest/Trigger.dev not attached in local mode).",
    },
    {
      id: "secret-redaction-audit",
      label: "Redacted Audit & Approval Queue",
      status: (pendingApprovalsRow[0]?.value ?? 0) > 0 ? ("warn" as const) : ("pass" as const),
      detail: `${pendingApprovalsRow[0]?.value ?? 0} pending approvals (${pendingBudgetApprovalsRow[0]?.value ?? 0} budget overrides) · secretStoreMode=${secretStoreMode} · ${configuredCredentials.length}/${credentials.length} credentials configured`,
    },
    {
      id: "auth-proxy-secret",
      label: "Auth Proxy Secret Verification",
      status: authProxySecretConfigured
        ? ("pass" as const)
        : isProduction
          ? ("warn" as const)
          : ("local_only" as const),
      detail: authProxySecretConfigured
        ? "NURA_AUTH_PROXY_SECRET configured (x-nura-role requires constant-time x-nura-proxy-secret match)."
        : isProduction
          ? "WARNING: NURA_AUTH_PROXY_SECRET missing in production — x-nura-role fails closed to viewer."
          : "NURA_AUTH_PROXY_SECRET not set (local mode; production enforces fail-closed fallback to viewer).",
    },
  ];

  return {
    generatedAt: new Date().toISOString(),
    secretStoreMode,
    checks,
    counts: {
      runs: runCountRow[0]?.value ?? 0,
      steps: stepCountRow[0]?.value ?? 0,
      citations: citationCountRow[0]?.value ?? 0,
      pendingApprovals: pendingApprovalsRow[0]?.value ?? 0,
      budgetOverrideApprovals: pendingBudgetApprovalsRow[0]?.value ?? 0,
      approvedLessons: approvedLessonsRow[0]?.value ?? 0,
      draftLessons: draftLessonsRow[0]?.value ?? 0,
    },
    telemetry: telemetryStats,
    runP95DurationMs,
    budget: {
      policy: budgetPolicy,
      daily: dailyUsage,
      total: usageSummary,
    },
    credentials,
    providers: providers.map((p) => ({
      id: p.id,
      label: p.label,
      configured: p.configured,
      keyHint: p.keyHint,
      probeStatus: p.probe.status,
      probeLatencyMs: p.probe.latencyMs,
      probeCheckedAt: p.probe.checkedAt,
      circuitState: p.circuit.state,
      consecutiveFailures: p.circuit.consecutiveFailures,
      discoveredCount: p.discoveredModels.length,
    })),
    recentRuns,
    recentThreads,
    recentAudit,
  };
}
