import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import {
  appendAuditLog,
  createApprovalRequest,
  listApprovalRequests,
} from "@/db/governance-repository";
import { resolveRoleFromHeaders } from "@/mastra/auth/scopes";
import { redactSecrets } from "@/mastra/models/registry";

const createSchema = z.object({
  runId: z.string().optional().nullable(),
  actionType: z.string().min(2).max(60),
  targetServer: z.string().min(2).max(80),
  summary: z.string().min(4).max(300),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export async function GET(request: Request) {
  await connection();
  const { searchParams } = new URL(request.url);
  const rawStatus = searchParams.get("status");
  const status =
    rawStatus === "pending" || rawStatus === "approved" || rawStatus === "rejected"
      ? rawStatus
      : undefined;
  const approvals = (await listApprovalRequests(status)).map((item) => ({
    ...item,
    summary: redactSecrets(item.summary),
    payloadJson: redactSecrets(item.payloadJson ?? "{}"),
  }));
  return NextResponse.json({ approvals });
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid approval request" },
      { status: 400 },
    );
  }

  const role = resolveRoleFromHeaders(request.headers);
  const approval = await createApprovalRequest({
    ...parsed.data,
    requestedByRole: role,
  });

  await appendAuditLog({
    actorRole: role,
    action: "approval.created",
    targetType: "approval_request",
    targetId: approval.id,
    detail: { actionType: approval.actionType, targetServer: approval.targetServer },
  });

  return NextResponse.json({ approval }, { status: 201 });
}
