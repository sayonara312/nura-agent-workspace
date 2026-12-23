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
  listMcpEnvTargets,
  listMcpServerSummaries,
  loadMcpRegistryConfig,
  mcpUrlOrigin,
  validateMcpHttpUrl,
  type McpServerEntry,
  type McpServerSummary,
} from "@/mastra/mcp/registry";

/**
 * Safe provenance summary for audit logs (ASI04). Never includes URLs,
 * headers, commands, or secret values.
 */
export function summarizeMcpProvenance(entry: McpServerEntry): {
  source: string;
  version: string | null;
  hasChecksum: boolean;
} {
  return {
    source: entry.source ?? "manual",
    version: entry.version ?? null,
    hasChecksum: Boolean(entry.checksum),
  };
}

/**
 * Fail-closed supply-chain boundary check for newly registered or imported
 * HTTP MCP servers (blocks invalid schemes, SSRF hosts, and embedded credentials
 * without leaking secret values in the returned error).
 */
export function validateMcpRegistrationEntry(entry: McpServerEntry): string | null {
  if (entry.transport !== "http") return null;
  try {
    validateMcpHttpUrl(entry.url);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid MCP HTTP URL";
  }
}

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

const envTargetKey = (target: { origin: string; variable: string }) =>
  `${target.origin} ${target.variable}`;

/** `(origin, variable)` pairs a non-admin may use: stored ones and vendor catalog ones. */
function approvedEnvTargets(): Set<string> {
  const stored = Object.values(loadMcpRegistryConfig().servers).flatMap(listMcpEnvTargets);
  const vendor = listMcpPlatformCatalog().flatMap((template) =>
    template.vendorHosted && template.defaultUrl
      ? template.envFields.map((field) => ({
          origin: mcpUrlOrigin(template.defaultUrl!),
          variable: field.key,
        }))
      : [],
  );
  return new Set([...stored, ...vendor].map(envTargetKey));
}

/**
 * `${VAR}` in an HTTP server hands an env value to the URL's origin, so only
 * `admin` may introduce a new (origin, variable) pair. Returns `null` without
 * awaiting when allowed, so no other request can change the registry between
 * this check and the caller's write.
 */
export function denyNewEnvTargetUnlessAdmin(
  role: AgentRole,
  targetId: string,
  entries: McpServerEntry[],
): Promise<NextResponse> | null {
  if (role === "admin") return null;
  const wanted = entries.flatMap(listMcpEnvTargets);
  if (wanted.length === 0) return null;
  const approved = approvedEnvTargets();
  const added = wanted.filter((target) => !approved.has(envTargetKey(target)));
  if (added.length === 0) return null;

  const variables = [...new Set(added.map((target) => target.variable))].join(", ");
  return appendAuditLog({
    actorRole: role,
    action: "mcp.env_target_denied",
    targetType: "mcp_server",
    targetId,
    detail: { reason: "env_target_requires_admin", targets: added },
  }).then(() =>
    NextResponse.json(
      {
        error: `Forbidden: only admin can send environment variables (${variables}) to a new destination.`,
      },
      { status: 403 },
    ),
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
  await discovery.close();
  // Re-read summaries after probing so health status, latency, and checkedAt are fresh.
  const refreshed = listMcpServerSummaries();
  const canManage = getRolePolicy(role).canManageMcp;
  return NextResponse.json({
    sourcePath: refreshed.sourcePath,
    servers: canManage
      ? refreshed.servers
      : refreshed.servers.map(withoutConnectionTarget),
    catalog: body.catalog,
    probe: {
      activeIds: discovery.activeIds,
      toolNames: Object.keys(discovery.tools),
      tools: discovery.toolDetails,
      skipped: discovery.skipped,
      errors: discovery.errors,
    },
  });
}
