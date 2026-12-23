import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { listMcpPlatformCatalog } from "@/mastra/mcp/catalog";
import {
  createMcpServer,
  discoverMcpTools,
  exportRedactedMcpConfig,
  importMcpConfig,
  listMcpServerSummaries,
  mcpConfigSchema,
  mcpServerEntrySchema,
  probeMcpServerDraft,
} from "@/mastra/mcp/registry";

const createBodySchema = z.object({
  action: z.literal("create").default("create"),
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9_]+$/i, "Server ID must be alphanumeric/underscore"),
  server: mcpServerEntrySchema,
});

const probeDraftBodySchema = z.object({
  action: z.literal("probe_draft"),
  id: z.string().max(64).optional(),
  server: mcpServerEntrySchema,
});

const importBodySchema = z.object({
  action: z.literal("import"),
  config: mcpConfigSchema,
  merge: z.boolean().default(true),
});

const postSchema = z.union([probeDraftBodySchema, importBodySchema, createBodySchema]);

/**
 * Lists configured MCP servers (without exposing tokens/headers) plus the static
 * platform catalog for the "Add Connection" flow.
 * - `?probe=1` runs live tool discovery across enabled servers.
 * - `?export=1` returns a redacted JSON export (`__REDACTED__` for literal secrets).
 */
export async function GET(request: Request) {
  await connection();
  const { searchParams } = new URL(request.url);

  if (searchParams.get("export") === "1") {
    const exported = exportRedactedMcpConfig();
    return NextResponse.json(exported, {
      headers: {
        "Content-Disposition": 'attachment; filename="mcp.servers.redacted.json"',
      },
    });
  }

  const shouldProbe = searchParams.get("probe") === "1";
  const registry = listMcpServerSummaries();
  const catalog = listMcpPlatformCatalog();

  if (!shouldProbe) {
    return NextResponse.json({
      ...registry,
      catalog,
    });
  }

  const discovery = await discoverMcpTools();
  return NextResponse.json({
    ...registry,
    catalog,
    probe: {
      activeIds: discovery.activeIds,
      toolNames: Object.keys(discovery.tools),
      tools: discovery.toolDetails,
      skipped: discovery.skipped,
      errors: discovery.errors,
    },
  });
}

/**
 * Mutating MCP control plane actions (requires `canManageMcp`: infra/admin):
 * - `action: "create"` — add a new MCP server to the local registry
 * - `action: "probe_draft"` — dry-run connection test without writing to disk
 * - `action: "import"` — import JSON config (preserves existing secrets on `__REDACTED__`)
 */
export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "mcp.create_denied",
    targetType: "mcp_server",
    targetId: "registry",
    message: "Forbidden: only infra or admin can manage MCP servers.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid MCP server payload",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const data = parsed.data;

  if (data.action === "probe_draft") {
    const result = await probeMcpServerDraft(data.server, data.id ?? "draft_probe");
    await appendAuditLog({
      actorRole: auth.role,
      action: "mcp.probe_draft",
      targetType: "mcp_server",
      targetId: data.id ?? "draft_probe",
      detail: { ok: result.ok, latencyMs: result.latencyMs, toolCount: result.tools.length },
    });
    return NextResponse.json({ probe: result });
  }

  if (data.action === "import") {
    try {
      const result = importMcpConfig(data.config, { merge: data.merge });
      await appendAuditLog({
        actorRole: auth.role,
        action: "mcp.imported",
        targetType: "mcp_server",
        targetId: "registry",
        detail: { importedCount: result.importedCount, merge: data.merge },
      });
      return NextResponse.json(result);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to import MCP config" },
        { status: 400 },
      );
    }
  }

  try {
    const server = createMcpServer(data.id, data.server);
    await appendAuditLog({
      actorRole: auth.role,
      action: "mcp.created",
      targetType: "mcp_server",
      targetId: server.id,
      detail: { platform: server.platform, transport: server.transport },
    });
    return NextResponse.json({ server }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create server";
    const status = message.includes("already exists") ? 409 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
