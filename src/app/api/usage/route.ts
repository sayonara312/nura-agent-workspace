import { NextResponse, connection } from "next/server";
import { getUsageSummary } from "@/db/governance-repository";

export async function GET() {
  await connection();
  const usage = await getUsageSummary();
  return NextResponse.json({ usage });
}
