import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DatabaseAdminError, runDatabaseMaintenance } from "@/db/admin-repository";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const bodySchema = z.object({
  action: z.enum(["integrity_check", "optimize", "vacuum"]),
});

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid maintenance action" },
      { status: 400 },
    );
  }

  const { action } = parsed.data;
  const auth = await requireAuthorization(request, {
    ...(action === "vacuum"
      ? { permission: "canManageDatabase" as const }
      : { allowedRoles: ["infra", "admin"] as const }),
    deniedAction: "database.maintenance_denied",
    targetType: "database",
    targetId: action,
    detail: { action },
    message:
      action === "vacuum"
        ? "Forbidden: only admin can execute database VACUUM."
        : "Forbidden: only infra or admin can run database maintenance.",
  });
  if (!auth.ok) return auth.response;

  try {
    const result = await runDatabaseMaintenance(action);
    await appendAuditLog({
      actorRole: auth.role,
      action: `database.maintenance_${action}`,
      targetType: "database",
      targetId: "sqlite",
      detail: {
        ok: result.ok,
        durationMs: result.durationMs,
        bytesBefore: result.bytesBefore,
        bytesAfter: result.bytesAfter,
        reclaimedBytes: result.reclaimedBytes,
      },
    });
    return NextResponse.json({ result });
  } catch (err) {
    if (err instanceof DatabaseAdminError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Database maintenance failed" },
      { status: 500 },
    );
  }
}
