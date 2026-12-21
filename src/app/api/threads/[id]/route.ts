import { NextResponse } from "next/server";
import {
  deleteThread,
  getThreadWithMessages,
} from "@/db/platform-repository";
import { getResearchRunById } from "@/db/repository";
import { evaluateReport } from "@/mastra/evals/report-scorer";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const data = await getThreadWithMessages(id);
  if (!data) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }

  // Hydrate linked research runs + eval scorecards for assistant turns
  const enrichedMessages = await Promise.all(
    data.messages.map(async (m) => {
      if (!m.runId) return { ...m, run: null };
      const run = await getResearchRunById(m.runId);
      if (!run) return { ...m, run: null };
      return {
        ...m,
        run: {
          ...run,
          eval: run.report ? evaluateReport(run.report) : null,
        },
      };
    }),
  );

  return NextResponse.json({
    thread: data.thread,
    messages: enrichedMessages,
  });
}

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const ok = await deleteThread(id);
  if (!ok) {
    return NextResponse.json({ error: "Thread not found" }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
