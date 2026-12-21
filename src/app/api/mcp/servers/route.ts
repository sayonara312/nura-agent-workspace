import { NextResponse, connection } from "next/server";
import { discoverMcpTools, listMcpServerSummaries } from "@/mastra/mcp/registry";

/**
 * Lists configured MCP servers (without exposing tokens/headers).
 * Pass `?probe=1` to attempt live tool discovery across enabled servers.
 */
export async function GET(request: Request) {
  await connection();
  const { searchParams } = new URL(request.url);
  const shouldProbe = searchParams.get("probe") === "1";

  const registry = listMcpServerSummaries();

  if (!shouldProbe) {
    return NextResponse.json(registry);
  }

  const discovery = await discoverMcpTools();
  return NextResponse.json({
    ...registry,
    probe: {
      activeIds: discovery.activeIds,
      toolNames: Object.keys(discovery.tools),
      skipped: discovery.skipped,
      errors: discovery.errors,
    },
  });
}
