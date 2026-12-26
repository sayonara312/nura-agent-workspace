import { NextRequest, NextResponse } from "next/server";
import { ensureDynamicRequest } from "@/lib/next-connection";
import { listResearchRuns } from "@/db/repository";
import { resolveActorFromHeaders } from "@/mastra/auth/actor";

export async function GET(request: NextRequest) {
  await ensureDynamicRequest();
  const actor = resolveActorFromHeaders(request.headers);
  try {
    const runs = await listResearchRuns(30, actor);
    return NextResponse.json({ runs });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load runs" },
      { status: 500 },
    );
  }
}
