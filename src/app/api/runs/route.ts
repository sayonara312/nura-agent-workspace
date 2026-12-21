import { NextResponse, connection } from "next/server";
import { listResearchRuns } from "@/db/repository";

export async function GET() {
  await connection();
  try {
    const runs = await listResearchRuns(30);
    return NextResponse.json({ runs });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load runs" },
      { status: 500 },
    );
  }
}
