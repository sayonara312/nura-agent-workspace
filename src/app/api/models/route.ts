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
} from "@/mastra/models/config";
import { upsertProviderEnvVars } from "@/mastra/models/env-store";
import { listPricingTable } from "@/mastra/models/pricing";
import {
  clearProbeCache,
  listProviderDefinitions,
  probeAllProviders,
  probeProvider,
  type ProviderId,
} from "@/mastra/models/registry";
import { listExecutionTelemetry } from "@/mastra/models/runner";

const providerIdEnum = z.enum(
  listProviderDefinitions().map((p) => p.id) as [ProviderId, ...ProviderId[]],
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
    action: z.literal("configure_provider"),
    providerId: providerIdEnum,
    apiKey: z.string().max(400).nullable().optional(),
    baseUrl: z.string().max(400).nullable().optional(),
    probeAfterSave: z.boolean().optional(),
  }),
]);

export async function GET() {
  await connection();
  await ensureTelemetryHydrated();
  const { source, routing } = loadModelRoutingConfig();
  const persisted = await listPersistedTelemetry(25);
  return NextResponse.json({
    source,
    providers: listProviderStatuses(),
    pricing: listPricingTable(),
    routing,
    simulations: simulateAllRoles(routing),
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
        : listExecutionTelemetry(25),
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
    });
  }

  // Both live probes and API key configuration are strictly restricted to admin.
  const actorRole = resolveRoleFromHeaders(request.headers);
  if (!getRolePolicy(actorRole).canManageModels) {
    await appendAuditLog({
      actorRole,
      action:
        parsed.data.action === "configure_provider"
          ? "models.provider_config_denied"
          : "models.probe_denied",
      targetType: "provider",
      targetId: parsed.data.providerId ?? "all",
      detail: { reason: "insufficient_role" },
    });
    return NextResponse.json(
      {
        error:
          parsed.data.action === "configure_provider"
            ? "Forbidden: only admin can configure provider API keys."
            : "Forbidden: only admin can trigger live provider probes.",
      },
      { status: 403 },
    );
  }

  if (parsed.data.action === "configure_provider") {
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
        },
      });

      if (parsed.data.probeAfterSave !== false) {
        await probeProvider(parsed.data.providerId, { force: true });
      }
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to save provider configuration.",
        },
        { status: 400 },
      );
    }

    const { source, routing } = loadModelRoutingConfig();
    return NextResponse.json({
      source,
      providers: listProviderStatuses(),
      pricing: listPricingTable(),
      routing,
      simulations: simulateAllRoles(routing),
      telemetry: listExecutionTelemetry(25),
    });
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

  const { source, routing } = loadModelRoutingConfig();
  return NextResponse.json({
    source,
    providers: listProviderStatuses(),
    pricing: listPricingTable(),
    routing,
    simulations: simulateAllRoles(routing),
    telemetry: listExecutionTelemetry(25),
  });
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

  const routing = saveModelRoutingConfig(parsed.data);
  await appendAuditLog({
    actorRole,
    action: "models.routing_updated",
    targetType: "model_config",
    targetId: "global",
    detail: { updatedRoles: Object.keys(parsed.data) },
  });
  return NextResponse.json({
    source: "file",
    providers: listProviderStatuses(),
    pricing: listPricingTable(),
    routing,
    simulations: simulateAllRoles(routing),
    telemetry: listExecutionTelemetry(25),
  });
}
