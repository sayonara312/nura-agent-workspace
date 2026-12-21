import { NextResponse, connection } from "next/server";
import { client, ensureDbInitialized } from "@/db";
import { listMcpServerSummaries } from "@/mastra/mcp/registry";
import { listProviderStatuses } from "@/mastra/models/config";

export async function GET() {
  await connection();
  let dbOk = false;
  try {
    await ensureDbInitialized();
    await client.execute("SELECT 1");
    dbOk = true;
  } catch {
    dbOk = false;
  }

  const mcp = listMcpServerSummaries();
  const providers = listProviderStatuses();

  return NextResponse.json(
    {
      status: dbOk ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      checks: {
        database: dbOk ? "up" : "down",
        mcpEnabled: mcp.servers.filter((s) => s.enabled).length,
        mcpTotal: mcp.servers.length,
        providersReady: providers.filter((p) => p.configured).length,
        providersTotal: providers.length,
      },
    },
    { status: dbOk ? 200 : 503 },
  );
}
