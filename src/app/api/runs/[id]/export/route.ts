import { NextRequest, NextResponse } from "next/server";
import { ensureDynamicRequest } from "@/lib/next-connection";
import { appendAuditLog } from "@/db/governance-repository";
import { getResearchRunById } from "@/db/repository";
import { ActorForbiddenError, resolveActorFromHeaders } from "@/mastra/auth/actor";
import { evaluateReport } from "@/mastra/evals/report-scorer";
import { renderReportHtml } from "@/mastra/export/report-html";

function sanitizeFilenameSegment(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return cleaned || "report";
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  await ensureDynamicRequest();
  const { id } = await context.params;
  const actor = resolveActorFromHeaders(req.headers);
  const format = req.nextUrl.searchParams.get("format") ?? "html";
  if (format !== "html") {
    return NextResponse.json(
      { error: "Unsupported export format. Use ?format=html." },
      { status: 400 },
    );
  }

  let run: Awaited<ReturnType<typeof getResearchRunById>>;
  try {
    run = await getResearchRunById(id, actor);
  } catch (err) {
    if (err instanceof ActorForbiddenError) {
      await appendAuditLog({
        actorRole: actor.role,
        action: "run.export_denied",
        targetType: "research_run",
        targetId: id,
        detail: { reason: "ownership_mismatch", actorUserId: actor.userId },
      });
      return NextResponse.json(
        { error: "Forbidden: you do not have access to export this run." },
        { status: 403 },
      );
    }
    throw err;
  }
  if (!run) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }
  if (!run.report) {
    return NextResponse.json(
      { error: "Run has no completed report to export." },
      { status: 409 },
    );
  }

  const evalResult = evaluateReport(run.report);
  const html = renderReportHtml(run.report, evalResult);
  const filename = `nura-report-${sanitizeFilenameSegment(id)}.html`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}
