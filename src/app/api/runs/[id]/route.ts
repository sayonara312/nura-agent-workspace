import { NextResponse } from "next/server";
import { deleteResearchRun, getResearchRunById } from "@/db/repository";
import { evaluateReport } from "@/mastra/evals/report-scorer";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const run = await getResearchRunById(id);
  if (!run) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }
  const evalResult = run.report ? evaluateReport(run.report) : null;
  return NextResponse.json({ run: { ...run, eval: evalResult } });
}

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const ok = await deleteResearchRun(id);
  if (!ok) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
