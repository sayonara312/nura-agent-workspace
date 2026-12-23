import { NextRequest, NextResponse } from "next/server";
import { getDatabaseOverview } from "@/db/admin-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import { getRolePolicy } from "@/mastra/auth/scopes";

export async function GET(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    allowedRoles: ["infra", "admin"],
    deniedAction: "database.read_denied",
    targetType: "database",
    targetId: "overview",
    message: "Forbidden: only infra or admin can inspect database status.",
  });
  if (!auth.ok) return auth.response;

  try {
    const overview = await getDatabaseOverview();
    const policy = getRolePolicy(auth.role);
    return NextResponse.json({
      ...overview,
      permissions: {
        role: auth.role,
        canInspect: true,
        canManageDatabase: policy.canManageDatabase,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load database overview" },
      { status: 500 },
    );
  }
}
