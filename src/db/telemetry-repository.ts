import { desc, eq } from "drizzle-orm";
import { redactSecrets } from "@/mastra/models/registry";
import type {
  CircuitState,
  ProbeStatus,
  ProviderErrorClass,
  ProviderId,
  ProviderProbeResult,
} from "@/mastra/models/registry";
import { db, ensureDbInitialized } from "./index";
import {
  providerCircuitBreakers,
  providerProbeSnapshots,
  runtimeTelemetry,
  type RuntimeTelemetryRow,
} from "./schema";

export type TelemetryOutcome = "ok" | "exhausted" | "no_candidates" | "budget_blocked";

export interface PersistedTelemetryInput {
  id: string;
  runId?: string | null;
  role: string;
  model: string | null;
  providerId: ProviderId | null;
  startTier: string;
  finalTier: string | null;
  attempts: number;
  fallbacksUsed: number;
  latencyMs: number;
  outcome: TelemetryOutcome;
  errorClass: ProviderErrorClass | null;
  skippedCount: number;
  timestamp: string;
}

export interface PersistedCircuitInput {
  providerId: ProviderId;
  state: CircuitState;
  consecutiveFailures: number;
  lastErrorClass: ProviderErrorClass | null;
  openedAtMs: number | null;
}

export async function persistTelemetryEvent(
  event: PersistedTelemetryInput,
): Promise<void> {
  await ensureDbInitialized();
  await db
    .insert(runtimeTelemetry)
    .values({
      id: event.id,
      runId: event.runId ?? null,
      role: event.role,
      model: event.model,
      providerId: event.providerId,
      startTier: event.startTier,
      finalTier: event.finalTier,
      attempts: event.attempts,
      fallbacksUsed: event.fallbacksUsed,
      latencyMs: Math.max(0, Math.round(event.latencyMs)),
      outcome: event.outcome,
      errorClass: event.errorClass,
      skippedCount: event.skippedCount,
      createdAt: event.timestamp,
    })
    .onConflictDoNothing();
}

export async function listPersistedTelemetry(
  limit = 50,
  runId?: string,
): Promise<RuntimeTelemetryRow[]> {
  await ensureDbInitialized();
  const boundedLimit = Math.max(1, Math.min(limit, 500));
  if (runId) {
    return db
      .select()
      .from(runtimeTelemetry)
      .where(eq(runtimeTelemetry.runId, runId))
      .orderBy(desc(runtimeTelemetry.createdAt))
      .limit(boundedLimit);
  }
  return db
    .select()
    .from(runtimeTelemetry)
    .orderBy(desc(runtimeTelemetry.createdAt))
    .limit(boundedLimit);
}

export async function getTelemetryAggregateStats(): Promise<{
  totalEvents: number;
  okCount: number;
  exhaustedCount: number;
  noCandidatesCount: number;
  budgetBlockedCount: number;
  totalFallbacksUsed: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
}> {
  await ensureDbInitialized();
  const rows = await db
    .select()
    .from(runtimeTelemetry)
    .orderBy(desc(runtimeTelemetry.createdAt))
    .limit(500);

  if (rows.length === 0) {
    return {
      totalEvents: 0,
      okCount: 0,
      exhaustedCount: 0,
      noCandidatesCount: 0,
      budgetBlockedCount: 0,
      totalFallbacksUsed: 0,
      avgLatencyMs: 0,
      p95LatencyMs: 0,
    };
  }

  let okCount = 0;
  let exhaustedCount = 0;
  let noCandidatesCount = 0;
  let budgetBlockedCount = 0;
  let totalFallbacksUsed = 0;
  let latencySum = 0;
  const latencies: number[] = [];

  for (const r of rows) {
    if (r.outcome === "ok") okCount += 1;
    else if (r.outcome === "exhausted") exhaustedCount += 1;
    else if (r.outcome === "no_candidates") noCandidatesCount += 1;
    else if (r.outcome === "budget_blocked") budgetBlockedCount += 1;
    totalFallbacksUsed += r.fallbacksUsed;
    latencySum += r.latencyMs;
    latencies.push(r.latencyMs);
  }

  latencies.sort((a, b) => a - b);
  const p95Index = Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95));

  return {
    totalEvents: rows.length,
    okCount,
    exhaustedCount,
    noCandidatesCount,
    budgetBlockedCount,
    totalFallbacksUsed,
    avgLatencyMs: Math.round(latencySum / rows.length),
    p95LatencyMs: latencies[p95Index] ?? 0,
  };
}

export async function upsertCircuitBreakerSnapshot(
  input: PersistedCircuitInput,
): Promise<void> {
  await ensureDbInitialized();
  const now = new Date().toISOString();
  await db
    .insert(providerCircuitBreakers)
    .values({
      providerId: input.providerId,
      state: input.state,
      consecutiveFailures: input.consecutiveFailures,
      lastErrorClass: input.lastErrorClass,
      openedAtMs: input.openedAtMs,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: providerCircuitBreakers.providerId,
      set: {
        state: input.state,
        consecutiveFailures: input.consecutiveFailures,
        lastErrorClass: input.lastErrorClass,
        openedAtMs: input.openedAtMs,
        updatedAt: now,
      },
    });
}

export async function loadCircuitBreakerSnapshots(): Promise<PersistedCircuitInput[]> {
  await ensureDbInitialized();
  const rows = await db.select().from(providerCircuitBreakers);
  return rows.map((r) => ({
    providerId: r.providerId as ProviderId,
    state: r.state as CircuitState,
    consecutiveFailures: r.consecutiveFailures,
    lastErrorClass: (r.lastErrorClass as ProviderErrorClass | null) ?? null,
    openedAtMs: r.openedAtMs ?? null,
  }));
}

export async function upsertProbeSnapshot(
  probe: ProviderProbeResult,
): Promise<void> {
  await ensureDbInitialized();
  const now = new Date().toISOString();
  const safeError = probe.errorMessage
    ? redactSecrets(probe.errorMessage).slice(0, 220)
    : null;
  await db
    .insert(providerProbeSnapshots)
    .values({
      providerId: probe.providerId,
      status: probe.status,
      httpStatus: probe.httpStatus,
      latencyMs: probe.latencyMs,
      errorClass: probe.errorClass,
      errorMessage: safeError,
      checkedAt: probe.checkedAt,
      discoveredModelsJson: JSON.stringify(probe.discoveredModels),
      discoverySource: probe.discoverySource,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: providerProbeSnapshots.providerId,
      set: {
        status: probe.status,
        httpStatus: probe.httpStatus,
        latencyMs: probe.latencyMs,
        errorClass: probe.errorClass,
        errorMessage: safeError,
        checkedAt: probe.checkedAt,
        discoveredModelsJson: JSON.stringify(probe.discoveredModels),
        discoverySource: probe.discoverySource,
        updatedAt: now,
      },
    });
}

export async function loadProbeSnapshots(): Promise<ProviderProbeResult[]> {
  await ensureDbInitialized();
  const rows = await db.select().from(providerProbeSnapshots);
  return rows.map((r) => {
    let discoveredModels: string[] = [];
    try {
      const parsed = JSON.parse(r.discoveredModelsJson) as unknown;
      if (Array.isArray(parsed)) {
        discoveredModels = parsed.filter((m): m is string => typeof m === "string");
      }
    } catch {
      discoveredModels = [];
    }
    return {
      providerId: r.providerId as ProviderId,
      status: r.status as ProbeStatus,
      httpStatus: r.httpStatus ?? null,
      latencyMs: r.latencyMs ?? null,
      errorClass: (r.errorClass as ProviderErrorClass | null) ?? null,
      errorMessage: r.errorMessage ?? null,
      checkedAt: r.checkedAt ?? null,
      discoveredModels,
      discoverySource: r.discoverySource,
      cached: true,
    };
  });
}
