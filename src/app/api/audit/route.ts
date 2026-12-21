import { NextResponse, connection } from "next/server";
import { listAuditLogs } from "@/db/governance-repository";

export async function GET() {
  await connection();
  const logs = await listAuditLogs(100);
  return NextResponse.json({ logs });
}
