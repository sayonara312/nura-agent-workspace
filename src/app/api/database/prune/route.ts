import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DatabaseAdminError, pruneDatabaseRecords } from "@/db/admin-repository";
import { appendAuditLog } from "@/db/governance-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";

const pruneSchema = z.object({
  target: z.string().min(1).max(64),
  olderThanDays: z.number().int().min(0).max(3650).default(30),
  modeFilter: z.enum(["all", "demo"]).default("all"),
  dryRun: z.boolean().default(true),
});

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageDatabase",
    deniedAction: "database.prune_denied",
    targetType: "database",
    targetId: "prune",
    message: "Forbidden: only admin can prune database records.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = pruneSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid prune payload" },
      { status: 400 },
    );
  }

  try {
    const result = await pruneDatabaseRecords(parsed.data);
    await appendAuditLog({
      actorRole: auth.role,
      action: result.dryRun ? "database.prune_preview" : "database.pruned",
      targetType: "database_table",
      targetId: result.target,
      detail: {
        olderThanDays: result.olderThanDays,
        modeFilter: result.modeFilter,
        matchedCount: result.matchedCount,
        deletedCount: result.deletedCount,
      },
    });
    return NextResponse.json({ result });
  } catch (err) {
    if (err instanceof DatabaseAdminError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Database prune failed" },
      { status: 500 },
    );
  }
}
