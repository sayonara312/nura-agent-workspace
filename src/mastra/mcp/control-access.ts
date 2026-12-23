/**
 * RBAC rules of the MCP control plane that go beyond `canManageMcp`. Kept out of
 * `route.ts` files (which may only export HTTP handlers) so they are testable.
 */
import { NextResponse } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import {
  getRolePolicy,
  resolveRoleFromHeaders,
  type AgentRole,
} from "@/mastra/auth/scopes";
import { listMcpPlatformCatalog } from "@/mastra/mcp/catalog";
import {
  discoverMcpTools,
  exportRedactedMcpConfig,
  listMcpServerSummaries,
  type McpServerSummary,
} from "@/mastra/mcp/registry";

/**
 * A STDIO server is a local process launch, so only `admin` may introduce or
 * rewrite one. Returns the 403 response, or `null` when allowed.
 */
export async function denyStdioUnlessAdmin(
  role: AgentRole,
  targetId: string,
): Promise<NextResponse | null> {
  if (role === "admin") return null;
  await appendAuditLog({
    actorRole: role,
    action: "mcp.stdio_denied",
    targetType: "mcp_server",
    targetId,
    detail: { reason: "stdio_requires_admin" },
  });
  return NextResponse.json(
    { error: "Forbidden: only admin can add or change STDIO MCP commands." },
    { status: 403 },
  );
}

function withoutConnectionTarget(summary: McpServerSummary): McpServerSummary {
  const safe = { ...summary };
  delete safe.url;
  delete safe.command;
  delete safe.args;
  delete safe.headerKeys;
  delete safe.envKeys;
  return safe;
}

/** Body of `GET /api/mcp/servers`. */
export async function handleMcpServersRead(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const wantsExport = searchParams.get("export") === "1";
  const wantsProbe = searchParams.get("probe") === "1";

  if (wantsExport || wantsProbe) {
    const auth = await requireAuthorization(request, {
      permission: "canManageMcp",
      deniedAction: "mcp.read_denied",
      targetType: "mcp_server",
      targetId: "registry",
      message: "Forbidden: only infra or admin can probe or export MCP servers.",
      detail: { probe: wantsProbe, export: wantsExport },
    });
    if (!auth.ok) return auth.response;
  }

  if (wantsExport) {
    return NextResponse.json(exportRedactedMcpConfig(), {
      headers: {
        "Content-Disposition": 'attachment; filename="mcp.servers.redacted.json"',
      },
    });
  }

  const role = resolveRoleFromHeaders(request.headers);
  const registry = listMcpServerSummaries();
  const body = {
    sourcePath: registry.sourcePath,
    servers: getRolePolicy(role).canManageMcp
      ? registry.servers
      : registry.servers.map(withoutConnectionTarget),
    catalog: listMcpPlatformCatalog(),
  };

  if (!wantsProbe) {
    return NextResponse.json(body);
  }

  const discovery = await discoverMcpTools();
  return NextResponse.json({
    ...body,
    probe: {
      activeIds: discovery.activeIds,
      toolNames: Object.keys(discovery.tools),
      tools: discovery.toolDetails,
      skipped: discovery.skipped,
      errors: discovery.errors,
    },
  });
}
