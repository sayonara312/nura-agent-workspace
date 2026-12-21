import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  appendAuditLog,
  decideApprovalRequest,
} from "@/db/governance-repository";
import { resolveRoleFromHeaders } from "@/mastra/auth/scopes";

const patchSchema = z.object({
  status: z.enum(["approved", "rejected"]),
  decidedBy: z.string().min(1).max(80).optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid status" }, { status: 400 });
  }

  const role = resolveRoleFromHeaders(request.headers);
  const decidedBy = parsed.data.decidedBy?.trim() || `role:${role}`;
  const updated = await decideApprovalRequest(id, parsed.data.status, decidedBy);

  if (!updated) {
    return NextResponse.json({ error: "Approval request not found" }, { status: 404 });
  }

  await appendAuditLog({
    actorRole: role,
    action: `approval.${parsed.data.status}`,
    targetType: "approval_request",
    targetId: updated.id,
    detail: { actionType: updated.actionType, targetServer: updated.targetServer, decidedBy },
  });

  return NextResponse.json({ approval: updated });
}
