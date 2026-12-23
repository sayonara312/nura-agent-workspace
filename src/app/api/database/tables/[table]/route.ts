import { NextRequest, NextResponse } from "next/server";
import { browseDatabaseTable, DatabaseAdminError } from "@/db/admin-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ table: string }> },
) {
  const { table } = await context.params;
  const auth = await requireAuthorization(request, {
    allowedRoles: ["infra", "admin"],
    deniedAction: "database.table_read_denied",
    targetType: "database_table",
    targetId: table,
    message: "Forbidden: only infra or admin can browse database tables.",
  });
  if (!auth.ok) return auth.response;

  const url = request.nextUrl;
  const page = Number(url.searchParams.get("page") ?? "1") || 1;
  const pageSize = Number(url.searchParams.get("pageSize") ?? "20") || 20;
  const search = url.searchParams.get("search") ?? "";

  try {
    const result = await browseDatabaseTable(table, { page, pageSize, search });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof DatabaseAdminError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to browse table" },
      { status: 500 },
    );
  }
}
