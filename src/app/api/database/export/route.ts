import { NextRequest, NextResponse } from "next/server";
import { DatabaseAdminError, exportDatabaseSnapshot } from "@/db/admin-repository";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

export async function GET(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageDatabase",
    deniedAction: "database.export_denied",
    targetType: "database",
    targetId: "export",
    message: "Forbidden: only admin can export database snapshots.",
  });
  if (!auth.ok) return auth.response;

  const tablesParam = request.nextUrl.searchParams.get("tables");
  const tables = tablesParam
    ? tablesParam
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  try {
    const snapshot = await exportDatabaseSnapshot({ tables });
    await appendAuditLog({
      actorRole: auth.role,
      action: "database.exported",
      targetType: "database",
      targetId: "snapshot",
      detail: {
        tableCount: Object.keys(snapshot.tables).length,
        tables: Object.keys(snapshot.tables),
      },
    });

    const dateTag = snapshot.exportedAt.slice(0, 10);
    return new NextResponse(JSON.stringify(snapshot, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="nura-db-snapshot-${dateTag}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof DatabaseAdminError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Database export failed" },
      { status: 500 },
    );
  }
}
