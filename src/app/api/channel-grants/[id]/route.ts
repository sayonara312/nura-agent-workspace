import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import {
  CORE_DEFAULT_CHANNEL_GRANT_IDS,
  ChannelGrantVersionConflictError,
  deleteChannelGrant,
  getChannelGrantById,
  isSqliteUniqueConstraintError,
  updateChannelGrant,
} from "@/db/channel-grants-repository";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { isServerInRoleScope } from "@/mastra/auth/effective-mcp";

function normOptIdentity(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const PLATFORM_ENUM = z.enum([
  "web",
  "mattermost",
  "telegram",
  "slack",
  "discord",
  "teams",
  "custom",
  "webhook",
  "schedule",
  "system",
]);

const ROLE_ENUM = z.enum(["viewer", "product", "infra", "admin"]);

const patchSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: z.string().min(2).max(120).optional(),
  platform: PLATFORM_ENUM.optional(),
  connectionId: z.string().min(1).max(120).nullable().optional(),
  scopeLabel: z.string().max(180).optional(),
  userId: z.string().min(1).max(120).nullable().optional(),
  teamId: z.string().min(1).max(120).nullable().optional(),
  defaultRole: ROLE_ENUM.optional(),
  allowedAgents: z.array(z.string().min(1).max(120)).optional(),
  allowedMcpServers: z.array(z.string().min(1).max(120)).optional(),
  allowedTools: z.array(z.string().min(1).max(120)).optional(),
  allowedSkills: z.array(z.string().min(1).max(120)).optional(),
  enabled: z.boolean().optional(),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await context.params;
  const grant = await getChannelGrantById(id);
  if (!grant) {
    return NextResponse.json({ error: "Channel grant not found" }, { status: 404 });
  }
  return NextResponse.json({ grant });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "channel_grant.update_denied",
    targetType: "channel_grant",
    targetId: id,
    message: "Forbidden: only infra or admin can modify channel grants.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid patch payload" },
      { status: 400 },
    );
  }

  const existing = await getChannelGrantById(id);
  if (!existing) {
    return NextResponse.json({ error: "Channel grant not found" }, { status: 404 });
  }

  if (CORE_DEFAULT_CHANNEL_GRANT_IDS.has(id)) {
    const platformChanged =
      parsed.data.platform !== undefined &&
      parsed.data.platform.trim().toLowerCase() !== existing.platform.toLowerCase();
    const connectionChanged =
      parsed.data.connectionId !== undefined &&
      normOptIdentity(parsed.data.connectionId) !== normOptIdentity(existing.connectionId);
    const userChanged =
      parsed.data.userId !== undefined &&
      normOptIdentity(parsed.data.userId) !== normOptIdentity(existing.userId);
    const teamChanged =
      parsed.data.teamId !== undefined &&
      normOptIdentity(parsed.data.teamId) !== normOptIdentity(existing.teamId);

    if (platformChanged || connectionChanged || userChanged || teamChanged) {
      return NextResponse.json(
        {
          error:
            "Cannot modify identity fields (platform, connectionId, userId, teamId) of a built-in default channel grant.",
        },
        { status: 400 },
      );
    }
  }

  if (auth.role !== "admin") {
    if (existing.defaultRole === "admin") {
      await appendAuditLog({
        actorRole: auth.role,
        action: "channel_grant.update_denied",
        targetType: "channel_grant",
        targetId: id,
        detail: { reason: "cannot_modify_admin_grant" },
      });
      return NextResponse.json(
        { error: "Forbidden: only admin can modify a channel grant with admin default role." },
        { status: 403 },
      );
    }
    if (parsed.data.defaultRole === "admin") {
      await appendAuditLog({
        actorRole: auth.role,
        action: "channel_grant.update_denied",
        targetType: "channel_grant",
        targetId: id,
        detail: { reason: "role_escalation", requestedRole: "admin" },
      });
      return NextResponse.json(
        { error: "Forbidden: only admin can assign admin default role." },
        { status: 403 },
      );
    }
    if (parsed.data.allowedMcpServers?.some((s) => s.trim() === "*")) {
      await appendAuditLog({
        actorRole: auth.role,
        action: "channel_grant.update_denied",
        targetType: "channel_grant",
        targetId: id,
        detail: { reason: "wildcard_mcp_requires_admin" },
      });
      return NextResponse.json(
        { error: "Forbidden: only admin can grant wildcard MCP server access." },
        { status: 403 },
      );
    }
    const outOfScopeServers = (parsed.data.allowedMcpServers ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== "*" && !isServerInRoleScope(auth.role, s));
    if (outOfScopeServers.length > 0) {
      await appendAuditLog({
        actorRole: auth.role,
        action: "channel_grant.update_denied",
        targetType: "channel_grant",
        targetId: id,
        detail: { reason: "exceeds_role_scope", invalidIds: outOfScopeServers },
      });
      return NextResponse.json(
        {
          error: `Forbidden: role "${auth.role}" cannot grant MCP server(s): ${outOfScopeServers.join(", ")}.`,
        },
        { status: 403 },
      );
    }
  }

  const { expectedVersion, ...patch } = parsed.data;

  try {
    const grant = await updateChannelGrant(id, patch, expectedVersion);
    if (!grant) {
      return NextResponse.json({ error: "Channel grant not found" }, { status: 404 });
    }
    await appendAuditLog({
      actorRole: auth.role,
      action: "channel_grant.updated",
      targetType: "channel_grant",
      targetId: grant.id,
      detail: {
        previousVersion: expectedVersion,
        newVersion: grant.version,
        fields: Object.keys(patch),
      },
    });
    return NextResponse.json({ grant });
  } catch (err) {
    if (err instanceof ChannelGrantVersionConflictError) {
      return NextResponse.json(
        {
          error: err.message,
          code: "VERSION_CONFLICT",
          currentVersion: err.currentVersion,
        },
        { status: 409 },
      );
    }
    if (isSqliteUniqueConstraintError(err)) {
      return NextResponse.json(
        { error: "Channel grant update conflicts with an existing record.", code: "CONFLICT" },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: "Failed to update channel grant" },
      { status: 500 },
    );
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(req, {
    permission: "canManageMcp",
    deniedAction: "channel_grant.delete_denied",
    targetType: "channel_grant",
    targetId: id,
    message: "Forbidden: only infra or admin can delete channel grants.",
  });
  if (!auth.ok) return auth.response;

  if (CORE_DEFAULT_CHANNEL_GRANT_IDS.has(id)) {
    return NextResponse.json(
      { error: "Cannot delete a built-in default channel grant. Disable it instead." },
      { status: 400 },
    );
  }

  const existing = await getChannelGrantById(id);
  if (!existing) {
    return NextResponse.json({ error: "Channel grant not found" }, { status: 404 });
  }
  if (auth.role !== "admin" && existing.defaultRole === "admin") {
    await appendAuditLog({
      actorRole: auth.role,
      action: "channel_grant.delete_denied",
      targetType: "channel_grant",
      targetId: id,
      detail: { reason: "cannot_delete_admin_grant" },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can delete a channel grant with admin default role." },
      { status: 403 },
    );
  }

  const ok = await deleteChannelGrant(id);
  if (!ok) {
    return NextResponse.json({ error: "Channel grant not found" }, { status: 404 });
  }
  await appendAuditLog({
    actorRole: auth.role,
    action: "channel_grant.deleted",
    targetType: "channel_grant",
    targetId: id,
  });
  return NextResponse.json({ deleted: true });
}
