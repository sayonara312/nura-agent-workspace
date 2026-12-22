import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { setMcpServerEnabled } from "@/mastra/mcp/registry";

const patchSchema = z.object({
  enabled: z.boolean(),
});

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
      { error: "Field `enabled` (boolean) is required" },
      { status: 400 },
    );
  }

  try {
    const server = setMcpServerEnabled(id, parsed.data.enabled);
    await appendAuditLog({
      actorRole: auth.role,
      action: server.enabled ? "mcp.enabled" : "mcp.disabled",
      targetType: "mcp_server",
      targetId: id,
    });
    return NextResponse.json({ server });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update server" },
      { status: 404 },
    );
  }
}
