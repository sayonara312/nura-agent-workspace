import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { isServerInRoleScope } from "@/mastra/auth/effective-mcp";
import {
  denyNewEnvTargetUnlessAdmin,
  denyStdioUnlessAdmin,
} from "@/mastra/mcp/control-access";
import {
  MCP_PLATFORMS,
  deleteMcpServer,
  invokeMcpToolSafe,
  loadMcpRegistryConfig,
  mcpToolPolicySchema,
  previewMcpServerUpdate,
  setMcpToolPolicy,
  updateMcpServer,
} from "@/mastra/mcp/registry";

const toolPolicyActionSchema = z.object({
  action: z.literal("tool_policy"),
  toolName: z.string().min(1).max(128),
  policy: mcpToolPolicySchema,
});

const callToolActionSchema = z.object({
  action: z.literal("call_tool"),
  toolName: z.string().min(1).max(128),
  args: z.record(z.string(), z.unknown()).default({}),
});

const updateFieldsSchema = z.object({
  action: z.literal("update").optional(),
  label: z.string().min(1).max(120).optional(),
  platform: z.enum(MCP_PLATFORMS).optional(),
  enabled: z.boolean().optional(),
  description: z.string().max(400).optional(),
  transport: z.enum(["http", "stdio"]).optional(),
  url: z.string().max(2048).optional(),
  headers: z.record(z.string().min(1).max(128), z.string().max(2048)).optional(),
  command: z.string().max(256).optional(),
  args: z.array(z.string().max(512)).max(64).optional(),
  env: z.record(z.string().min(1).max(128), z.string().max(2048)).optional(),
});

const patchSchema = z.union([toolPolicyActionSchema, callToolActionSchema, updateFieldsSchema]);

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "mcp.update_denied",
    targetType: "mcp_server",
    targetId: id,
    message: "Forbidden: only infra or admin can modify MCP servers.",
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
      {
        error: "Invalid MCP update payload",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const data = parsed.data;

  try {
    if (data.action === "tool_policy") {
      const server = setMcpToolPolicy(id, data.toolName, data.policy);
      await appendAuditLog({
        actorRole: auth.role,
        action: "mcp.tool_policy_updated",
        targetType: "mcp_server",
        targetId: id,
        detail: { toolName: data.toolName, policy: data.policy },
      });
      return NextResponse.json({ server });
    }

    if (data.action === "call_tool") {
      if (!isServerInRoleScope(auth.role, id)) {
        await appendAuditLog({
          actorRole: auth.role,
          action: "mcp.tool_call_denied",
          targetType: "mcp_server",
          targetId: id,
          detail: { reason: "blocked_by_role", toolName: data.toolName },
        });
        return NextResponse.json(
          { error: `Forbidden: role "${auth.role}" cannot use MCP server "${id}".` },
          { status: 403 },
        );
      }
      const result = await invokeMcpToolSafe(id, data.toolName, data.args);
      await appendAuditLog({
        actorRole: auth.role,
        action: "mcp.tool_called",
        targetType: "mcp_server",
        targetId: id,
        detail: {
          toolName: data.toolName,
          ok: result.ok,
          isError: result.isError,
          latencyMs: result.latencyMs,
          risk: result.risk,
        },
      });
      return NextResponse.json({ result });
    }

    const { action: _ignored, ...patch } = data;
    void _ignored;
    const isToggleOnly =
      Object.keys(patch).length === 1 && typeof patch.enabled === "boolean";
    const touchesLaunch = [patch.transport, patch.command, patch.args, patch.env].some(
      (value) => value !== undefined,
    );
    if (
      touchesLaunch &&
      (patch.transport ?? loadMcpRegistryConfig().servers[id]?.transport) === "stdio"
    ) {
      const denied = await denyStdioUnlessAdmin(auth.role, id);
      if (denied) return denied;
    }
    const deniedEnv = denyNewEnvTargetUnlessAdmin(auth.role, id, [
      previewMcpServerUpdate(id, patch),
    ]);
    if (deniedEnv) return deniedEnv;
    const server = updateMcpServer(id, patch);
    await appendAuditLog({
      actorRole: auth.role,
      action: isToggleOnly
        ? server.enabled
          ? "mcp.enabled"
          : "mcp.disabled"
        : "mcp.updated",
      targetType: "mcp_server",
      targetId: id,
    });
    return NextResponse.json({ server });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update server";
    const status = message.includes("not found") ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "mcp.delete_denied",
    targetType: "mcp_server",
    targetId: id,
    message: "Forbidden: only infra or admin can delete MCP servers.",
  });
  if (!auth.ok) return auth.response;

  try {
    const result = deleteMcpServer(id);
    await appendAuditLog({
      actorRole: auth.role,
      action: "mcp.deleted",
      targetType: "mcp_server",
      targetId: id,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete server" },
      { status: 404 },
    );
  }
}
