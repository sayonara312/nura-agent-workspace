import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import {
  createChannelGrant,
  isSqliteUniqueConstraintError,
  listChannelGrants,
} from "@/db/channel-grants-repository";
import { appendAuditLog } from "@/db/governance-repository";
import { listSkills } from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { BUILTIN_TOOL_IDS } from "@/mastra/auth/capabilities";
import { isServerInRoleScope } from "@/mastra/auth/effective-mcp";
import { ROLE_POLICIES } from "@/mastra/auth/scopes";
import { listMcpServerSummaries } from "@/mastra/mcp/registry";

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

const createSchema = z.object({
  id: z.string().min(2).max(48).optional(),
  name: z.string().min(2).max(120),
  platform: PLATFORM_ENUM,
  connectionId: z.string().min(1).max(120).nullable().optional(),
  scopeLabel: z.string().max(180).optional(),
  userId: z.string().min(1).max(120).nullable().optional(),
  teamId: z.string().min(1).max(120).nullable().optional(),
  defaultRole: ROLE_ENUM.default("viewer"),
  allowedAgents: z.array(z.string().min(1).max(120)).default([]),
  allowedMcpServers: z.array(z.string().min(1).max(120)).default([]),
  allowedTools: z.array(z.string().min(1).max(120)).default([]),
  allowedSkills: z.array(z.string().min(1).max(120)).default([]),
  enabled: z.boolean().default(true),
});

export async function GET() {
  await connection();
  const [grants, skillList] = await Promise.all([
    listChannelGrants(),
    listSkills(),
  ]);
  const mcpServers = listMcpServerSummaries().servers.map((s) => ({
    id: s.id,
    label: s.label,
    platform: s.platform,
    enabled: s.enabled,
  }));
  return NextResponse.json({
    grants,
    rolePolicies: ROLE_POLICIES,
    system: {
      mcpServers,
      tools: [...BUILTIN_TOOL_IDS],
      skills: skillList.map((s) => ({ id: s.id, name: s.name, enabled: s.enabled })),
    },
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "channel_grant.create_denied",
    targetType: "channel_grant",
    targetId: "new",
    message: "Forbidden: only infra or admin can create channel grants.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid channel grant payload" },
      { status: 400 },
    );
  }

  if (auth.role !== "admin") {
    if (parsed.data.defaultRole === "admin") {
      await appendAuditLog({
        actorRole: auth.role,
        action: "channel_grant.create_denied",
        targetType: "channel_grant",
        targetId: parsed.data.id ?? "new",
        detail: { reason: "role_escalation", requestedRole: "admin" },
      });
      return NextResponse.json(
        { error: "Forbidden: only admin can assign admin default role." },
        { status: 403 },
      );
    }
    if (parsed.data.allowedMcpServers.some((id) => id.trim() === "*")) {
      await appendAuditLog({
        actorRole: auth.role,
        action: "channel_grant.create_denied",
        targetType: "channel_grant",
        targetId: parsed.data.id ?? "new",
        detail: { reason: "wildcard_mcp_requires_admin" },
      });
      return NextResponse.json(
        { error: "Forbidden: only admin can grant wildcard MCP server access." },
        { status: 403 },
      );
    }
    const outOfScopeServers = parsed.data.allowedMcpServers
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== "*" && !isServerInRoleScope(auth.role, s));
    if (outOfScopeServers.length > 0) {
      await appendAuditLog({
        actorRole: auth.role,
        action: "channel_grant.create_denied",
        targetType: "channel_grant",
        targetId: parsed.data.id ?? "new",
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

  try {
    const grant = await createChannelGrant(parsed.data);
    await appendAuditLog({
      actorRole: auth.role,
      action: "channel_grant.created",
      targetType: "channel_grant",
      targetId: grant.id,
      detail: {
        platform: grant.platform,
        defaultRole: grant.defaultRole,
        version: grant.version,
      },
    });
    return NextResponse.json({ grant }, { status: 201 });
  } catch (err) {
    if (isSqliteUniqueConstraintError(err)) {
      return NextResponse.json(
        {
          error: "A channel grant with this ID already exists.",
          code: "CONFLICT",
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: "Failed to create channel grant" },
      { status: 500 },
    );
  }
}
