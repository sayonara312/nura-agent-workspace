import { NextResponse, connection } from "next/server";
import { buildReadinessPayload } from "@/mastra/governance/readiness";

export async function GET() {
  await connection();
  const payload = await buildReadinessPayload();
  return NextResponse.json(payload);
}
