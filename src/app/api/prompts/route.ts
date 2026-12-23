import { NextRequest, NextResponse, connection } from "next/server";
import {
  listAgentProfiles,
  listPromptVersions,
} from "@/db/platform-repository";

export async function GET(request: NextRequest) {
  await connection();
  const agentId = request.nextUrl.searchParams.get("agentId")?.trim();
  const agents = await listAgentProfiles();

  if (agentId) {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent) {
      return NextResponse.json({ error: "Agent not found" }, { status: 404 });
    }
    const versions = await listPromptVersions(agentId);
    return NextResponse.json({ agent, versions });
  }

  const summaries = await Promise.all(
    agents.map(async (agent) => {
      const versions = await listPromptVersions(agent.id);
      return {
        agentId: agent.id,
        name: agent.name,
        modelRole: agent.modelRole,
        enabled: agent.enabled,
        currentVersion: agent.promptVersion,
        versionCount: versions.length,
        rolePrompt: agent.rolePrompt,
        updatedAt: agent.updatedAt,
      };
    }),
  );

  return NextResponse.json({ prompts: summaries });
}
