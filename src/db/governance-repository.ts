import crypto from "node:crypto";
import { desc, eq, like } from "drizzle-orm";
import { redactSecrets } from "@/mastra/models/registry";
import { db, ensureDbInitialized } from "./index";
import {
  approvalRequests,
  auditLogs,
  researchRuns,
  usageLedger,
  type ApprovalRequestRow,
  type AuditLogRow,
} from "./schema";

function safeRedactedJson(value: Record<string, unknown>): string {
  return redactSecrets(JSON.stringify(value));
}

export async function createApprovalRequest(input: {
  runId?: string | null;
  actionType: string;
  targetServer: string;
  summary: string;
  payload: Record<string, unknown>;
  requestedByRole: string;
}): Promise<ApprovalRequestRow> {
  await ensureDbInitialized();
  const row: ApprovalRequestRow = {
    id: crypto.randomUUID(),
    runId: input.runId ?? null,
    actionType: input.actionType,
    targetServer: input.targetServer,
    summary: redactSecrets(input.summary).slice(0, 500),
    payloadJson: safeRedactedJson(input.payload),
    requestedByRole: input.requestedByRole,
    status: "pending",
    decidedBy: null,
    decidedAt: null,
    createdAt: new Date().toISOString(),
  };
  await db.insert(approvalRequests).values(row);
  return row;
}

export async function listApprovalRequests(
  status?: ApprovalRequestRow["status"],
): Promise<ApprovalRequestRow[]> {
  await ensureDbInitialized();
  if (status) {
    return db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.status, status))
      .orderBy(desc(approvalRequests.createdAt))
      .limit(50);
  }
  return db
    .select()
    .from(approvalRequests)
    .orderBy(desc(approvalRequests.createdAt))
    .limit(50);
}

export async function decideApprovalRequest(
  id: string,
  status: "approved" | "rejected",
  decidedBy: string,
): Promise<ApprovalRequestRow | null> {
  await ensureDbInitialized();
  const [updated] = await db
    .update(approvalRequests)
    .set({
      status,
      decidedBy,
      decidedAt: new Date().toISOString(),
    })
    .where(eq(approvalRequests.id, id))
    .returning();
  return updated ?? null;
}

export async function appendAuditLog(input: {
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  detail?: Record<string, unknown>;
}): Promise<AuditLogRow> {
  await ensureDbInitialized();
  const row: AuditLogRow = {
    id: crypto.randomUUID(),
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    detailJson: input.detail ? safeRedactedJson(input.detail) : null,
    createdAt: new Date().toISOString(),
  };
  await db.insert(auditLogs).values(row);
  return row;
}

export async function listAuditLogs(limit = 100): Promise<AuditLogRow[]> {
  await ensureDbInitialized();
  return db
    .select()
    .from(auditLogs)
    .orderBy(desc(auditLogs.createdAt))
    .limit(limit);
}

export async function cancelResearchRun(runId: string): Promise<boolean> {
  await ensureDbInitialized();
  const [existing] = await db
    .select({ id: researchRuns.id, status: researchRuns.status })
    .from(researchRuns)
    .where(eq(researchRuns.id, runId))
    .limit(1);
  if (!existing) return false;
  if (
    existing.status === "completed" ||
    existing.status === "failed" ||
    existing.status === "cancelled"
  ) {
    return false;
  }
  await db
    .update(researchRuns)
    .set({ status: "cancelled", updatedAt: new Date().toISOString() })
    .where(eq(researchRuns.id, runId));
  return true;
}

export async function isRunCancelled(runId: string): Promise<boolean> {
  await ensureDbInitialized();
  const [row] = await db
    .select({ status: researchRuns.status })
    .from(researchRuns)
    .where(eq(researchRuns.id, runId))
    .limit(1);
  return row?.status === "cancelled";
}

export async function recordUsage(input: {
  runId: string;
  agentRole: string;
  model: string;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
}): Promise<void> {
  await ensureDbInitialized();
  await db.insert(usageLedger).values({
    id: crypto.randomUUID(),
    runId: input.runId,
    agentRole: input.agentRole,
    model: input.model,
    estimatedInputTokens: input.estimatedInputTokens,
    estimatedOutputTokens: input.estimatedOutputTokens,
    estimatedCostUsd: input.estimatedCostUsd.toFixed(6),
    createdAt: new Date().toISOString(),
  });
}

export async function getUsageSummary() {
  await ensureDbInitialized();
  const rows = await db
    .select()
    .from(usageLedger)
    .orderBy(desc(usageLedger.createdAt))
    .limit(200);

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  const byModel = new Map<string, { tokens: number; costUsd: number; calls: number }>();

  for (const r of rows) {
    totalInputTokens += r.estimatedInputTokens;
    totalOutputTokens += r.estimatedOutputTokens;
    const cost = Number(r.estimatedCostUsd) || 0;
    totalCostUsd += cost;
    const prev = byModel.get(r.model) ?? { tokens: 0, costUsd: 0, calls: 0 };
    byModel.set(r.model, {
      tokens: prev.tokens + r.estimatedInputTokens + r.estimatedOutputTokens,
      costUsd: prev.costUsd + cost,
      calls: prev.calls + 1,
    });
  }

  return {
    totalEntries: rows.length,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
    byModel: Array.from(byModel.entries()).map(([model, stats]) => ({
      model,
      tokens: stats.tokens,
      calls: stats.calls,
      costUsd: Number(stats.costUsd.toFixed(4)),
    })),
  };
}

export async function getRunUsageTotal(runId: string): Promise<{
  costUsd: number;
  entries: number;
  rows: typeof usageLedger.$inferSelect[];
}> {
  await ensureDbInitialized();
  const rows = await db
    .select()
    .from(usageLedger)
    .where(eq(usageLedger.runId, runId))
    .orderBy(desc(usageLedger.createdAt));

  let costUsd = 0;
  for (const r of rows) {
    costUsd += Number(r.estimatedCostUsd) || 0;
  }
  return { costUsd: Number(costUsd.toFixed(6)), entries: rows.length, rows };
}

export async function getDailyUsageTotal(
  dayIsoPrefix: string = new Date().toISOString().slice(0, 10),
): Promise<{ costUsd: number; entries: number; day: string }> {
  await ensureDbInitialized();
  const rows = await db
    .select({
      estimatedCostUsd: usageLedger.estimatedCostUsd,
    })
    .from(usageLedger)
    .where(like(usageLedger.createdAt, `${dayIsoPrefix}%`));

  let costUsd = 0;
  for (const r of rows) {
    costUsd += Number(r.estimatedCostUsd) || 0;
  }
  return { costUsd: Number(costUsd.toFixed(6)), entries: rows.length, day: dayIsoPrefix };
}
