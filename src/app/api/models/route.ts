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
  listCredentialStatuses,
  probeCredentialWithOverrides,
  type ExternalCredentialId,
} from "@/mastra/models/credentials";
import { upsertProviderEnvVars } from "@/mastra/models/env-store";
import {
  capabilityOverrideSchema,
  customProviderConfigSchema,
  loadProviderExtensionsConfig,
  pricingOverrideSchema,
  registerCustomProvider,
  removeCustomProvider,
  upsertCapabilityOverride,
  upsertPricingOverride,
} from "@/mastra/models/extensions";
import { resetProviderKeyPool } from "@/mastra/models/key-pool";
import { listPricingTable } from "@/mastra/models/pricing";
import {
  clearProbeCache,
  getProviderDefinition,
  probeAllProviders,
  probeProvider,
  redactSecrets,
  resetCircuitBreaker,
  type ProviderId,
} from "@/mastra/models/registry";
import { listExecutionTelemetry } from "@/mastra/models/runner";
import { resolveSecretStoreMode } from "@/mastra/models/secret-vault";

const dynamicIdSchema = z
  .string()
  .min(2)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "Invalid provider/credential ID format");

const postActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("simulate"),
    routing: modelRoutingSchema,
  }),
  z.object({
    action: z.literal("probe"),
    providerId: dynamicIdSchema.optional(),
    force: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("test_connection"),
    providerId: dynamicIdSchema,
    apiKey: z.string().max(400).nullable().optional(),
    baseUrl: z.string().max(400).nullable().optional(),
    timeoutMs: z.number().int().min(500).max(15_000).optional(),
  }),
  z.object({
    action: z.literal("reset_breaker"),
    providerId: dynamicIdSchema,
  }),
  z.object({
    action: z.literal("reset_key_pool"),
    providerId: dynamicIdSchema,
  }),
  z.object({
    action: z.literal("configure_provider"),
    providerId: dynamicIdSchema,
    apiKey: z.string().max(400).nullable().optional(),
    baseUrl: z.string().max(400).nullable().optional(),
    probeAfterSave: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("register_provider"),
    provider: customProviderConfigSchema,
  }),
  z.object({
    action: z.literal("remove_provider"),
    providerId: dynamicIdSchema,
  }),
  z.object({
    action: z.literal("upsert_metadata_override"),
    model: z.string().min(2).max(120),
    capabilities: capabilityOverrideSchema.optional(),
    pricing: pricingOverrideSchema.optional(),
  }),
]);

function buildControlPlaneSnapshot() {
  const { source, routing } = loadModelRoutingConfig();
  const extensions = loadProviderExtensionsConfig();
  return {
    source,
    secretStoreMode: resolveSecretStoreMode(),
    providers: listProviderStatuses(),
    credentials: listCredentialStatuses(),
    customProviders: extensions.customProviders,
    capabilityOverrides: extensions.capabilityOverrides,
    pricingOverrides: extensions.pricingOverrides,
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

  // Live probes, breaker resets, key pool resets, dynamic provider registration,
  // metadata overrides, dry-run tests with draft keys, and credential writes are admin-only.
  const actorRole = resolveRoleFromHeaders(request.headers);
  if (!getRolePolicy(actorRole).canManageModels) {
    const targetId =
      parsed.data.action === "register_provider"
        ? parsed.data.provider.id
        : parsed.data.action === "upsert_metadata_override"
          ? parsed.data.model
          : parsed.data.providerId ?? "all";
    const auditAction =
      parsed.data.action === "configure_provider"
        ? "models.provider_config_denied"
        : parsed.data.action === "test_connection"
          ? "models.test_connection_denied"
          : parsed.data.action === "reset_breaker"
            ? "models.breaker_reset_denied"
            : parsed.data.action === "reset_key_pool"
              ? "models.key_pool_reset_denied"
              : parsed.data.action === "register_provider"
                ? "models.provider_register_denied"
                : parsed.data.action === "remove_provider"
                  ? "models.provider_remove_denied"
                  : parsed.data.action === "upsert_metadata_override"
                    ? "models.metadata_override_denied"
                    : "models.probe_denied";
    const errorMessage =
      parsed.data.action === "configure_provider"
        ? "Forbidden: only admin can configure provider API keys."
        : parsed.data.action === "test_connection"
          ? "Forbidden: only admin can test provider connections."
          : parsed.data.action === "reset_breaker"
            ? "Forbidden: only admin can reset provider circuit breakers."
            : parsed.data.action === "reset_key_pool"
              ? "Forbidden: only admin can reset provider key pools."
              : parsed.data.action === "register_provider"
                ? "Forbidden: only admin can register custom providers."
                : parsed.data.action === "remove_provider"
                  ? "Forbidden: only admin can remove custom providers."
                  : parsed.data.action === "upsert_metadata_override"
                    ? "Forbidden: only admin can modify model metadata overrides."
                    : "Forbidden: only admin can trigger live provider probes.";
    await appendAuditLog({
      actorRole,
      action: auditAction,
      targetType: "provider",
      targetId,
      detail: { reason: "insufficient_role" },
    });
    return NextResponse.json({ error: errorMessage }, { status: 403 });
  }

  if (parsed.data.action === "register_provider") {
    try {
      const { provider } = registerCustomProvider(parsed.data.provider);
      clearProbeCache();
      await appendAuditLog({
        actorRole,
        action: "models.provider_registered",
        targetType: "provider",
        targetId: provider.id,
        detail: {
          label: provider.label,
          allowLocal: provider.allowLocal,
          envVar: provider.envVar,
          baseUrlEnvVar: provider.baseUrlEnvVar,
        },
      });
      return NextResponse.json(buildControlPlaneSnapshot());
    } catch (err) {
      return NextResponse.json(
        { error: redactSecrets(err instanceof Error ? err.message : String(err)) },
        { status: 400 },
      );
    }
  }

  if (parsed.data.action === "remove_provider") {
    try {
      const { removed } = removeCustomProvider(parsed.data.providerId);
      resetCircuitBreaker(parsed.data.providerId);
      resetProviderKeyPool(parsed.data.providerId);
      clearProbeCache();
      await appendAuditLog({
        actorRole,
        action: "models.provider_removed",
        targetType: "provider",
        targetId: parsed.data.providerId,
        detail: { removed },
      });
      return NextResponse.json(buildControlPlaneSnapshot());
    } catch (err) {
      return NextResponse.json(
        { error: redactSecrets(err instanceof Error ? err.message : String(err)) },
        { status: 400 },
      );
    }
  }

  if (parsed.data.action === "upsert_metadata_override") {
    try {
      if (!parsed.data.capabilities && !parsed.data.pricing) {
        return NextResponse.json(
          { error: "Provide at least one of capabilities or pricing override." },
          { status: 400 },
        );
      }
      if (parsed.data.capabilities) {
        upsertCapabilityOverride(parsed.data.model, parsed.data.capabilities);
      }
      if (parsed.data.pricing) {
        upsertPricingOverride(parsed.data.model, parsed.data.pricing);
      }
      await appendAuditLog({
        actorRole,
        action: "models.metadata_override_updated",
        targetType: "model_metadata",
        targetId: parsed.data.model,
        detail: {
          updatedCapabilities: Boolean(parsed.data.capabilities),
          updatedPricing: Boolean(parsed.data.pricing),
        },
      });
      return NextResponse.json(buildControlPlaneSnapshot());
    } catch (err) {
      return NextResponse.json(
        { error: redactSecrets(err instanceof Error ? err.message : String(err)) },
        { status: 400 },
      );
    }
  }

  if (parsed.data.action === "reset_key_pool") {
    if (!getProviderDefinition(parsed.data.providerId)) {
      return NextResponse.json(
        { error: `Unknown provider: ${parsed.data.providerId}` },
        { status: 404 },
      );
    }
    resetProviderKeyPool(parsed.data.providerId);
    await appendAuditLog({
      actorRole,
      action: "models.key_pool_reset",
      targetType: "provider",
      targetId: parsed.data.providerId,
      detail: { state: "active" },
    });
    return NextResponse.json(buildControlPlaneSnapshot());
  }

  if (parsed.data.action === "reset_breaker") {
    if (!getProviderDefinition(parsed.data.providerId)) {
      return NextResponse.json(
        { error: `Unknown provider: ${parsed.data.providerId}` },
        { status: 404 },
      );
    }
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
    if (!getCredentialDefinition(parsed.data.providerId)) {
      return NextResponse.json(
        { error: `Unknown credential: ${parsed.data.providerId}` },
        { status: 404 },
      );
    }
    const probe = await probeCredentialWithOverrides({
      credentialId: parsed.data.providerId as ExternalCredentialId,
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
    if (!getCredentialDefinition(parsed.data.providerId)) {
      return NextResponse.json(
        { error: `Unknown credential: ${parsed.data.providerId}` },
        { status: 404 },
      );
    }
    const extraSecrets = parsed.data.apiKey?.trim() ? [parsed.data.apiKey.trim()] : undefined;
    try {
      const result = upsertProviderEnvVars(
        parsed.data.providerId as ExternalCredentialId,
        {
          apiKey: parsed.data.apiKey,
          baseUrl: parsed.data.baseUrl,
        },
      );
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
        // Rotating or clearing an API key resets any stale open circuit breaker and key pool.
        resetCircuitBreaker(parsed.data.providerId as ProviderId);
        resetProviderKeyPool(parsed.data.providerId as ProviderId);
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
    if (!getProviderDefinition(parsed.data.providerId)) {
      return NextResponse.json(
        { error: `Unknown provider: ${parsed.data.providerId}` },
        { status: 404 },
      );
    }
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
