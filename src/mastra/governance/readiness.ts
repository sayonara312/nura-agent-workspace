import { count, desc, eq } from "drizzle-orm";
import { db, ensureDbInitialized } from "@/db";
import {
  agentLessons,
  approvalRequests,
  auditLogs,
  researchCitations,
  researchRuns,
  researchSteps,
} from "@/db/schema";
import { getDailyUsageTotal, getUsageSummary } from "@/db/governance-repository";
import { ensureTelemetryHydrated } from "@/db/telemetry-bootstrap";
import { getTelemetryAggregateStats } from "@/db/telemetry-repository";
import { isAuthProxySecretConfigured } from "@/mastra/auth/scopes";
import { getBudgetPolicy } from "@/mastra/governance/budget";
import { listCredentialStatuses } from "@/mastra/models/credentials";
import { listProviderStatuses } from "@/mastra/models/registry";
import { resolveSecretStoreMode } from "@/mastra/models/secret-vault";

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
    recentRuns,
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
        createdAt: researchRuns.createdAt,
        updatedAt: researchRuns.updatedAt,
      })
      .from(researchRuns)
      .orderBy(desc(researchRuns.createdAt))
      .limit(15),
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
      .limit(15),
    getTelemetryAggregateStats(),
    getUsageSummary(),
    getDailyUsageTotal(),
  ]);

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
    recentAudit,
  };
}
