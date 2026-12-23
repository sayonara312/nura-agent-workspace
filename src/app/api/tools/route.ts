import { NextResponse, connection } from "next/server";
import { listAgentProfiles } from "@/db/platform-repository";
import { buildUnifiedToolRegistry } from "@/mastra/tools/registry";

export async function GET() {
  await connection();
  const agents = await listAgentProfiles();
  const tools = buildUnifiedToolRegistry(agents);
  return NextResponse.json({
    tools,
    counts: {
      total: tools.length,
      builtin: tools.filter((t) => t.source === "builtin").length,
      mcp: tools.filter((t) => t.source === "mcp").length,
      configured: tools.filter((t) => t.configured).length,
    },
  });
}
