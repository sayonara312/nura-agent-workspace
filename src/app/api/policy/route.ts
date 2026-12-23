import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { getRolePolicy, resolveRoleFromHeaders } from "@/mastra/auth/scopes";
import { computePolicyImpactDryRun } from "@/mastra/evals/golden-suite";
import {
  POLICY_FIELD_METADATA,
  POLICY_GROUPS,
  PolicyInvariantError,
  PolicyVersionConflictError,
  checkPolicyHardInvariants,
  getDefaultPolicyConfig,
  loadPolicyConfig,
  policyConfigSchema,
  resetPolicyGroup,
  savePolicyConfig,
  type PolicyConfig,
  type PolicyGroupKey,
} from "@/mastra/governance/policy";
import { hasEnvValue } from "@/mastra/models/registry";

const postBodySchema = z.object({
  action: z.literal("dry_run"),
  policy: z.unknown(),
});

const putBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update"),
    policy: z.unknown(),
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("reset_group"),
    group: z.enum(POLICY_GROUPS),
    expectedVersion: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("reset_all"),
    expectedVersion: z.number().int().min(1).optional(),
  }),
]);

function getLiveJudgeStatus(): {
  status: "ready" | "ENVIRONMENT_BLOCKED";
  reason: string;
} {
  const hasKey =
    hasEnvValue("OPENAI_API_KEY") ||
    hasEnvValue("ANTHROPIC_API_KEY") ||
    hasEnvValue("GOOGLE_API_KEY");
  if (hasKey) {
    return {
      status: "ready",
      reason: "At least one live LLM provider key is configured for Tier-2 judging.",
    };
  }
  return {
    status: "ENVIRONMENT_BLOCKED",
    reason:
      "No live LLM API key configured (OPENAI_API_KEY / ANTHROPIC_API_KEY / GOOGLE_API_KEY). Live LLM-as-a-Judge is skipped without mocking.",
  };
}

function diffPolicyGroups(before: PolicyConfig, after: PolicyConfig): PolicyGroupKey[] {
  return POLICY_GROUPS.filter(
    (g) => JSON.stringify(before[g]) !== JSON.stringify(after[g]),
  );
}

function buildPolicyPayload() {
  const current = loadPolicyConfig();
  const defaults = getDefaultPolicyConfig({ ignoreEnvOverrides: true });
  return {
    source: current.source,
    version: current.version,
    updatedAt: current.updatedAt,
    policy: current.policy,
    defaults,
    metadata: POLICY_FIELD_METADATA,
    liveJudge: getLiveJudgeStatus(),
  };
}

export async function GET() {
  await connection();
  return NextResponse.json(buildPolicyPayload());
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsedBody = postBodySchema.safeParse(body);
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: parsedBody.error.issues[0]?.message ?? "Invalid dry-run request" },
      { status: 400 },
    );
  }

  const hardViolations = checkPolicyHardInvariants(parsedBody.data.policy);
  if (hardViolations.length > 0) {
    return NextResponse.json(
      {
        error: hardViolations[0],
        impact: {
          baseline: { total: 62, passed: 0, failed: 0 },
          candidate: { total: 62, passed: 0, failed: 0 },
          deltaPassed: 0,
          deltaFailed: 0,
          regressions: [],
          improvements: [],
          hardInvariantViolations: hardViolations,
          canSave: false,
        },
      },
      { status: 422 },
    );
  }

  const parsedPolicy = policyConfigSchema.safeParse(parsedBody.data.policy);
  if (!parsedPolicy.success) {
    return NextResponse.json(
      {
        error:
          parsedPolicy.error.issues[0]?.message ??
          "Candidate policy failed Zod bounds validation.",
        issues: parsedPolicy.error.issues,
      },
      { status: 400 },
    );
  }

  const impact = computePolicyImpactDryRun(parsedPolicy.data);
  return NextResponse.json({
    impact,
    liveJudge: getLiveJudgeStatus(),
  });
}

export async function PUT(request: NextRequest) {
  const actorRole = resolveRoleFromHeaders(request.headers);
  if (!getRolePolicy(actorRole).canManageModels) {
    await appendAuditLog({
      actorRole,
      action: "policy.update_denied",
      targetType: "policy_config",
      targetId: "global",
      detail: { reason: "insufficient_role" },
    });
    return NextResponse.json(
      { error: "Forbidden: only admin can modify system policy thresholds." },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = putBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid policy payload" },
      { status: 400 },
    );
  }

  const before = loadPolicyConfig();

  try {
    if (parsed.data.action === "update") {
      const hardViolations = checkPolicyHardInvariants(parsed.data.policy);
      if (hardViolations.length > 0) {
        await appendAuditLog({
          actorRole,
          action: "policy.update_blocked_invariant",
          targetType: "policy_config",
          targetId: "global",
          detail: { violations: hardViolations },
        });
        return NextResponse.json(
          { error: hardViolations[0], violations: hardViolations },
          { status: 422 },
        );
      }

      const validated = policyConfigSchema.safeParse(parsed.data.policy);
      if (!validated.success) {
        return NextResponse.json(
          {
            error:
              validated.error.issues[0]?.message ??
              "Policy failed schema bounds validation.",
            issues: validated.error.issues,
          },
          { status: 400 },
        );
      }

      const impact = computePolicyImpactDryRun(validated.data, before.policy);
      if (!impact.canSave) {
        return NextResponse.json(
          {
            error: "Policy blocked by hard invariant violations.",
            impact,
          },
          { status: 422 },
        );
      }

      const saved = savePolicyConfig({
        policy: validated.data,
        expectedVersion: parsed.data.expectedVersion,
      });
      const changedGroups = diffPolicyGroups(before.policy, saved.policy);

      await appendAuditLog({
        actorRole,
        action: "policy.updated",
        targetType: "policy_config",
        targetId: `v${saved.version}`,
        detail: {
          previousVersion: before.version,
          newVersion: saved.version,
          changedGroups,
          deltaPassed: impact.deltaPassed,
          deltaFailed: impact.deltaFailed,
        },
      });

      return NextResponse.json({
        ...buildPolicyPayload(),
        impact,
      });
    }

    if (parsed.data.action === "reset_group") {
      const saved = resetPolicyGroup({
        group: parsed.data.group,
        expectedVersion: parsed.data.expectedVersion,
      });
      await appendAuditLog({
        actorRole,
        action: "policy.group_reset",
        targetType: "policy_config",
        targetId: parsed.data.group,
        detail: {
          previousVersion: before.version,
          newVersion: saved.version,
          group: parsed.data.group,
        },
      });
      return NextResponse.json(buildPolicyPayload());
    }

    const saved = resetPolicyGroup({
      group: "all",
      expectedVersion: parsed.data.expectedVersion,
    });
    await appendAuditLog({
      actorRole,
      action: "policy.all_reset",
      targetType: "policy_config",
      targetId: `v${saved.version}`,
      detail: {
        previousVersion: before.version,
        newVersion: saved.version,
      },
    });
    return NextResponse.json(buildPolicyPayload());
  } catch (err) {
    if (err instanceof PolicyVersionConflictError) {
      return NextResponse.json(
        { error: err.message, currentVersion: err.currentVersion },
        { status: 409 },
      );
    }
    if (err instanceof PolicyInvariantError) {
      return NextResponse.json(
        { error: err.message, violations: err.violations },
        { status: 422 },
      );
    }
    return NextResponse.json(
      { error: "Failed to save policy configuration." },
      { status: 500 },
    );
  }
}
