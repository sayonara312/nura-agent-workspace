import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { ensureTelemetryHydrated } from "@/db/telemetry-bootstrap";
import { listPersistedTelemetry } from "@/db/telemetry-repository";
import { getRolePolicy, resolveRoleFromHeaders } from "@/mastra/auth/scopes";
import {
  listProviderStatuses,
  loadModelRoutingConfig,
  modelRoutingSchema,
  saveModelRoutingConfig,
  simulateAllRoles,
  validateRoutingPreFlight,
} from "@/mastra/models/config";
import {
  getCredentialDefinition,
  listCredentialDefinitions,
  listCredentialStatuses,
  probeCredentialWithOverrides,
  type ExternalCredentialId,
} from "@/mastra/models/credentials";
import { upsertProviderEnvVars } from "@/mastra/models/env-store";
import { listPricingTable } from "@/mastra/models/pricing";
import {
  clearProbeCache,
  listProviderDefinitions,
  probeAllProviders,
  probeProvider,
  redactSecrets,
  resetCircuitBreaker,
  type ProviderId,
} from "@/mastra/models/registry";
import { listExecutionTelemetry } from "@/mastra/models/runner";
import { resolveSecretStoreMode } from "@/mastra/models/secret-vault";

const providerIdEnum = z.enum(
  listProviderDefinitions().map((p) => p.id) as [ProviderId, ...ProviderId[]],
);

const credentialIdEnum = z.enum(
  listCredentialDefinitions().map((c) => c.id) as [
    ExternalCredentialId,
    ...ExternalCredentialId[],
  ],
);

const postActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("simulate"),
    routing: modelRoutingSchema,
  }),
  z.object({
    action: z.literal("probe"),
    providerId: providerIdEnum.optional(),
    force: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("test_connection"),
    providerId: credentialIdEnum,
    apiKey: z.string().max(400).nullable().optional(),
    baseUrl: z.string().max(400).nullable().optional(),
    timeoutMs: z.number().int().min(500).max(15_000).optional(),
  }),
  z.object({
    action: z.literal("reset_breaker"),
    providerId: providerIdEnum,
  }),
  z.object({
    action: z.literal("configure_provider"),
    providerId: credentialIdEnum,
    apiKey: z.string().max(400).nullable().optional(),
    baseUrl: z.string().max(400).nullable().optional(),
    probeAfterSave: z.boolean().optional(),
  }),
]);

function buildControlPlaneSnapshot() {
  const { source, routing } = loadModelRoutingConfig();
  return {
    source,
    secretStoreMode: resolveSecretStoreMode(),
    providers: listProviderStatuses(),
    credentials: listCredentialStatuses(),
    pricing: listPricingTable(),
    routing,
    routingValidation: validateRoutingPreFlight(routing),
    simulations: simulateAllRoles(routing),
    telemetry: listExecutionTelemetry(25),
  };
}

export async function GET() {
  await connection();
  await ensureTelemetryHydrated();
  const snapshot = buildControlPlaneSnapshot();
  const persisted = await listPersistedTelemetry(25);
  return NextResponse.json({
    ...snapshot,
    telemetry:
      persisted.length > 0
        ? persisted.map((r) => ({
            id: r.id,
            runId: r.runId,
            role: r.role,
            model: r.model,
            providerId: r.providerId,
            startTier: r.startTier,
            finalTier: r.finalTier,
            attempts: r.attempts,
            fallbacksUsed: r.fallbacksUsed,
            latencyMs: r.latencyMs,
            outcome: r.outcome,
            errorClass: r.errorClass,
            skippedCount: r.skippedCount,
            timestamp: r.createdAt,
          }))
        : snapshot.telemetry,
  });
}

export async function POST(request: NextRequest) {
  await ensureTelemetryHydrated();
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = postActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request payload" },
      { status: 400 },
    );
  }

  if (parsed.data.action === "simulate") {
    return NextResponse.json({
      simulations: simulateAllRoles(parsed.data.routing),
      routingValidation: validateRoutingPreFlight(parsed.data.routing),
    });
  }

  // Live probes, breaker resets, dry-run tests with draft keys, and credential writes are admin-only.
  const actorRole = resolveRoleFromHeaders(request.headers);
  if (!getRolePolicy(actorRole).canManageModels) {
    const auditAction =
      parsed.data.action === "configure_provider"
        ? "models.provider_config_denied"
        : parsed.data.action === "test_connection"
          ? "models.test_connection_denied"
          : parsed.data.action === "reset_breaker"
            ? "models.breaker_reset_denied"
            : "models.probe_denied";
    const errorMessage =
      parsed.data.action === "configure_provider"
        ? "Forbidden: only admin can configure provider API keys."
        : parsed.data.action === "test_connection"
          ? "Forbidden: only admin can test provider connections."
          : parsed.data.action === "reset_breaker"
            ? "Forbidden: only admin can reset provider circuit breakers."
            : "Forbidden: only admin can trigger live provider probes.";
    await appendAuditLog({
      actorRole,
      action: auditAction,
      targetType: "provider",
      targetId: parsed.data.providerId ?? "all",
      detail: { reason: "insufficient_role" },
    });
    return NextResponse.json({ error: errorMessage }, { status: 403 });
  }

  if (parsed.data.action === "reset_breaker") {
    resetCircuitBreaker(parsed.data.providerId);
    clearProbeCache();
    await appendAuditLog({
      actorRole,
      action: "models.breaker_reset",
      targetType: "provider",
      targetId: parsed.data.providerId,
      detail: { state: "closed" },
    });
    return NextResponse.json(buildControlPlaneSnapshot());
  }

  if (parsed.data.action === "test_connection") {
    const probe = await probeCredentialWithOverrides({
      credentialId: parsed.data.providerId,
      apiKey: parsed.data.apiKey,
      baseUrl: parsed.data.baseUrl,
      timeoutMs: parsed.data.timeoutMs,
    });
    await appendAuditLog({
      actorRole,
      action: "models.test_connection_executed",
      targetType: "provider",
      targetId: parsed.data.providerId,
      detail: {
        status: probe.status,
        httpStatus: probe.httpStatus,
        errorClass: probe.errorClass,
        hasApiKeyOverride: Boolean(parsed.data.apiKey?.trim()),
        hasBaseUrlOverride: Boolean(parsed.data.baseUrl?.trim()),
      },
    });
    return NextResponse.json({ probe });
  }

  if (parsed.data.action === "configure_provider") {
    const extraSecrets = parsed.data.apiKey?.trim() ? [parsed.data.apiKey.trim()] : undefined;
    try {
      const result = upsertProviderEnvVars(parsed.data.providerId, {
        apiKey: parsed.data.apiKey,
        baseUrl: parsed.data.baseUrl,
      });
      clearProbeCache();

      await appendAuditLog({
        actorRole,
        action: "models.provider_configured",
        targetType: "provider",
        targetId: parsed.data.providerId,
        detail: {
          updatedFields: result.updatedFields,
          clearedFields: result.clearedFields,
          storeMode: result.storeMode,
        },
      });

      const credDef = getCredentialDefinition(parsed.data.providerId);
      if (credDef?.category === "llm") {
        // Rotating or clearing an API key resets any stale open circuit breaker.
        resetCircuitBreaker(parsed.data.providerId as ProviderId);
        if (parsed.data.probeAfterSave !== false) {
          await probeProvider(parsed.data.providerId as ProviderId, { force: true });
        }
      }
    } catch (err) {
      const rawMsg =
        err instanceof Error ? err.message : "Failed to save provider configuration.";
      return NextResponse.json(
        { error: redactSecrets(rawMsg, extraSecrets) },
        { status: 400 },
      );
    }

    return NextResponse.json(buildControlPlaneSnapshot());
  }

  if (parsed.data.providerId) {
    await probeProvider(parsed.data.providerId, { force: parsed.data.force ?? true });
  } else {
    await probeAllProviders({ force: parsed.data.force ?? true });
  }

  await appendAuditLog({
    actorRole,
    action: "models.probe_executed",
    targetType: "provider",
    targetId: parsed.data.providerId ?? "all",
    detail: { force: parsed.data.force ?? true },
  });

  return NextResponse.json(buildControlPlaneSnapshot());
}

export async function PATCH(request: NextRequest) {
  const actorRole = resolveRoleFromHeaders(request.headers);
  if (!getRolePolicy(actorRole).canManageModels) {
    await appendAuditLog({
      actorRole,
      action: "models.routing_denied",
      targetType: "model_config",
      targetId: "global",
      detail: { reason: "insufficient_role" },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can modify model routing." },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = modelRoutingSchema.partial().safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid model routing config" },
      { status: 400 },
    );
  }

  saveModelRoutingConfig(parsed.data);
  await appendAuditLog({
    actorRole,
    action: "models.routing_updated",
    targetType: "model_config",
    targetId: "global",
    detail: { updatedRoles: Object.keys(parsed.data) },
  });
  return NextResponse.json({
    ...buildControlPlaneSnapshot(),
    source: "file",
  });
}
