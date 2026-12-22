import { NextRequest, NextResponse, connection } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import { getRolePolicy, resolveRoleFromHeaders } from "@/mastra/auth/scopes";
import {
  AGENT_ROLES,
  listProviderStatuses,
  loadModelRoutingConfig,
  modelRoutingSchema,
  resolveExecutionChain,
  saveModelRoutingConfig,
} from "@/mastra/models/config";
import { listPricingTable } from "@/mastra/models/pricing";

function buildSimulations(routing: ReturnType<typeof loadModelRoutingConfig>["routing"]) {
  return Object.fromEntries(
    AGENT_ROLES.map((role) => [
      role,
      resolveExecutionChain(role, routing, { escalate: true }),
    ]),
  );
}

export async function GET() {
  await connection();
  const { source, routing } = loadModelRoutingConfig();
  return NextResponse.json({
    source,
    providers: listProviderStatuses(),
    pricing: listPricingTable(),
    routing,
    simulations: buildSimulations(routing),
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
    simulations: buildSimulations(routing),
  });
}
