import {
  appendAuditLog,
  createApprovalRequest,
  getDailyUsageTotal,
  getRunUsageTotal,
} from "@/db/governance-repository";
import { loadPolicyConfig } from "./policy";

export interface BudgetPolicy {
  maxCostUsdPerRun: number;
  maxCostUsdPerDay: number;
  maxSteps: number;
  requireApprovalAboveUsd?: number;
}

export type BudgetRuleId =
  | "max_cost_per_run"
  | "max_cost_per_day"
  | "max_steps"
  | "require_approval_above_usd";

export interface BudgetSnapshot {
  runCostUsd: number;
  dailyCostUsd: number;
  stepsUsed: number;
}

export interface BudgetGateDecision {
  allowed: boolean;
  violatedRule: BudgetRuleId | null;
  currentValue: number | null;
  limitValue: number | null;
  reason: string | null;
}

export function getBudgetPolicy(): BudgetPolicy {
  return { ...loadPolicyConfig().policy.budget };
}

/**
 * Pure fail-closed budget evaluation gate.
 * Any non-finite or negative threshold is treated conservatively (fails closed on breach).
 */
export function evaluateBudgetGate(
  snapshot: BudgetSnapshot,
  policy: BudgetPolicy,
): BudgetGateDecision {
  if (snapshot.stepsUsed >= policy.maxSteps) {
    return {
      allowed: false,
      violatedRule: "max_steps",
      currentValue: snapshot.stepsUsed,
      limitValue: policy.maxSteps,
      reason: `Step limit reached (${snapshot.stepsUsed}/${policy.maxSteps}). Approval required to continue.`,
    };
  }

  if (snapshot.runCostUsd >= policy.maxCostUsdPerRun) {
    return {
      allowed: false,
      violatedRule: "max_cost_per_run",
      currentValue: snapshot.runCostUsd,
      limitValue: policy.maxCostUsdPerRun,
      reason: `Per-run budget exceeded ($${snapshot.runCostUsd.toFixed(4)} / $${policy.maxCostUsdPerRun.toFixed(2)}). Approval required to continue.`,
    };
  }

  if (snapshot.dailyCostUsd >= policy.maxCostUsdPerDay) {
    return {
      allowed: false,
      violatedRule: "max_cost_per_day",
      currentValue: snapshot.dailyCostUsd,
      limitValue: policy.maxCostUsdPerDay,
      reason: `Daily budget exceeded ($${snapshot.dailyCostUsd.toFixed(4)} / $${policy.maxCostUsdPerDay.toFixed(2)}). Approval required to continue.`,
    };
  }

  if (
    typeof policy.requireApprovalAboveUsd === "number" &&
    Number.isFinite(policy.requireApprovalAboveUsd) &&
    snapshot.runCostUsd >= policy.requireApprovalAboveUsd
  ) {
    return {
      allowed: false,
      violatedRule: "require_approval_above_usd",
      currentValue: snapshot.runCostUsd,
      limitValue: policy.requireApprovalAboveUsd,
      reason: `Run cost ($${snapshot.runCostUsd.toFixed(4)}) reached approval threshold ($${policy.requireApprovalAboveUsd.toFixed(2)}). Human approval required to continue.`,
    };
  }

  return {
    allowed: true,
    violatedRule: null,
    currentValue: null,
    limitValue: null,
    reason: null,
  };
}

export class BudgetExceededError extends Error {
  readonly rule: BudgetRuleId;
  readonly currentValue: number;
  readonly limitValue: number;
  readonly runId: string | null;
  readonly approvalRequestId: string | null;

  constructor(input: {
    rule: BudgetRuleId;
    currentValue: number;
    limitValue: number;
    reason: string;
    runId?: string | null;
    approvalRequestId?: string | null;
  }) {
    super(input.reason);
    this.name = "BudgetExceededError";
    this.rule = input.rule;
    this.currentValue = input.currentValue;
    this.limitValue = input.limitValue;
    this.runId = input.runId ?? null;
    this.approvalRequestId = input.approvalRequestId ?? null;
  }
}

/**
 * Checks live SQLite usage ledger against the configured budget policy.
 * When a limit is breached, fails closed: creates a pending `approval_requests`
 * record, writes a redacted `audit_logs` entry, and throws `BudgetExceededError`.
 */
export async function enforceBudgetCap(input: {
  runId?: string | null;
  actorRole?: string;
  role: string;
  stepsUsed?: number;
  policy?: BudgetPolicy;
}): Promise<BudgetSnapshot> {
  const policy = input.policy ?? getBudgetPolicy();
  const [runUsage, dailyUsage] = await Promise.all([
    input.runId ? getRunUsageTotal(input.runId) : Promise.resolve({ costUsd: 0, entries: 0, rows: [] }),
    getDailyUsageTotal(),
  ]);

  const snapshot: BudgetSnapshot = {
    runCostUsd: runUsage.costUsd,
    dailyCostUsd: dailyUsage.costUsd,
    stepsUsed: input.stepsUsed ?? 0,
  };

  const decision = evaluateBudgetGate(snapshot, policy);
  if (!decision.allowed && decision.violatedRule && decision.reason) {
    const approval = await createApprovalRequest({
      runId: input.runId ?? null,
      actionType: "budget.override",
      targetServer: "nura_runner",
      summary: `Budget gate blocked ${input.role}: ${decision.violatedRule} (${decision.currentValue} >= ${decision.limitValue})`,
      payload: {
        rule: decision.violatedRule,
        role: input.role,
        currentValue: decision.currentValue,
        limitValue: decision.limitValue,
        snapshot,
        policy,
      },
      requestedByRole: input.actorRole ?? "viewer",
    });

    await appendAuditLog({
      actorRole: input.actorRole ?? "viewer",
      action: "budget.exceeded_blocked",
      targetType: "research_run",
      targetId: input.runId ?? "unscoped",
      detail: {
        rule: decision.violatedRule,
        role: input.role,
        currentValue: decision.currentValue,
        limitValue: decision.limitValue,
        approvalRequestId: approval.id,
      },
    });

    throw new BudgetExceededError({
      rule: decision.violatedRule,
      currentValue: decision.currentValue ?? 0,
      limitValue: decision.limitValue ?? 0,
      reason: decision.reason,
      runId: input.runId ?? null,
      approvalRequestId: approval.id,
    });
  }

  return snapshot;
}
