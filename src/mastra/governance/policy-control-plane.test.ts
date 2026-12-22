import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

// Isolate SQLite DB and policy config file BEFORE importing route/db modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-policy-test-"));
const tempDbPath = path.join(tempDir, "policy.db");
const tempPolicyPath = path.join(tempDir, "policy.config.json");

process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;
process.env.POLICY_CONFIG_PATH = tempPolicyPath;
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GOOGLE_API_KEY;
delete process.env.NURA_AUTH_PROXY_SECRET;
delete process.env.MAX_COST_USD_PER_RUN;
delete process.env.MAX_COST_USD_PER_DAY;
delete process.env.MAX_STEPS_PER_RUN;

function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function runTests() {
  const { ensureDbInitialized } = await import("@/db/index");
  const { listAuditLogs } = await import("@/db/governance-repository");
  const { evaluateBudgetGate } = await import("./budget");
  const {
    DEFAULT_POLICY,
    POLICY_HARD_BOUNDS,
    PolicyInvariantError,
    PolicyVersionConflictError,
    checkPolicyHardInvariants,
    decideTierEscalation,
    loadPolicyConfig,
    policyConfigSchema,
    resetPolicyGroup,
    savePolicyConfig,
  } = await import("./policy");
  const { evaluateReport } = await import("@/mastra/evals/report-scorer");
  const { computePolicyImpactDryRun, runGoldenEvalSuite } = await import(
    "@/mastra/evals/golden-suite"
  );
  const { getDefaultModelRouting } = await import("@/mastra/models/config");
  const { executeWithRoutingChain } = await import("@/mastra/models/runner");
  const policyRoute = await import("@/app/api/policy/route");

  await ensureDbInitialized();

  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed += 1;
    console.log(`PASS | ${name}`);
  }

  console.log("\n=== Unified Policy & Thresholds Control Plane Contract Tests ===");

  // 1. Default policy satisfies Zod schema and 62/62 golden evals
  await test("DEFAULT_POLICY validates cleanly and passes 62/62 golden evals", () => {
    const parsed = policyConfigSchema.safeParse(DEFAULT_POLICY);
    assert.equal(parsed.success, true);
    const suite = runGoldenEvalSuite({ policy: DEFAULT_POLICY });
    assert.equal(suite.total, 62);
    assert.equal(suite.failed, 0);
  });

  // 2. Hard-locked invariants cannot be weakened
  await test("Hard invariants reject maxHallucinatedCitations != 0 and enforceStructuredOutput != true", () => {
    const weakCitation = structuredClone(DEFAULT_POLICY) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    weakCitation.quality.maxHallucinatedCitations = 1;
    assert.equal(policyConfigSchema.safeParse(weakCitation).success, false);
    assert.ok(checkPolicyHardInvariants(weakCitation).length > 0);
    assert.throws(
      () => savePolicyConfig({ policy: weakCitation }),
      PolicyInvariantError,
    );

    const weakStructured = structuredClone(DEFAULT_POLICY) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    weakStructured.quality.enforceStructuredOutput = false;
    assert.equal(policyConfigSchema.safeParse(weakStructured).success, false);
    assert.ok(checkPolicyHardInvariants(weakStructured).length > 0);
    assert.throws(
      () => savePolicyConfig({ policy: weakStructured }),
      PolicyInvariantError,
    );
  });

  // 3. Cross-field budget & quality bounds
  await test("Schema rejects cross-field budget and score threshold violations", () => {
    const badApproval = structuredClone(DEFAULT_POLICY);
    badApproval.budget.requireApprovalAboveUsd = 2.0; // > maxCostUsdPerRun (1.0)
    assert.equal(policyConfigSchema.safeParse(badApproval).success, false);

    const badDay = structuredClone(DEFAULT_POLICY);
    badDay.budget.maxCostUsdPerRun = 15.0; // > maxCostUsdPerDay (10.0)
    assert.equal(policyConfigSchema.safeParse(badDay).success, false);

    const badWarn = structuredClone(DEFAULT_POLICY);
    badWarn.quality.warnScoreThreshold = 85; // >= passScoreThreshold (85)
    assert.equal(policyConfigSchema.safeParse(badWarn).success, false);

    const badSteps = structuredClone(DEFAULT_POLICY);
    badSteps.budget.maxSteps = POLICY_HARD_BOUNDS.budget.maxSteps.max + 1;
    assert.equal(policyConfigSchema.safeParse(badSteps).success, false);
  });

  // 4. Version conflict 409 & optimistic concurrency
  await test("Store enforces expectedVersion conflict (PolicyVersionConflictError)", () => {
    const v2 = savePolicyConfig({
      policy: {
        ...DEFAULT_POLICY,
        budget: { ...DEFAULT_POLICY.budget, maxSteps: 20 },
      },
      expectedVersion: 1,
    });
    assert.equal(v2.version, 2);

    assert.throws(
      () =>
        savePolicyConfig({
          policy: DEFAULT_POLICY,
          expectedVersion: 1,
        }),
      PolicyVersionConflictError,
    );

    const v3 = resetPolicyGroup({ group: "budget", expectedVersion: 2 });
    assert.equal(v3.version, 3);
    assert.equal(v3.policy.budget.maxSteps, DEFAULT_POLICY.budget.maxSteps);
  });

  // 5. API RBAC 403 + audit_logs & 409 conflict & 422 invariant block
  await test("PUT /api/policy enforces RBAC 403, audit_logs, 409 conflict, and 422 invariant block", async () => {
    for (const role of ["viewer", "product", "infra"] as const) {
      const req = new NextRequest("http://localhost:3000/api/policy", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-nura-role": role,
        },
        body: JSON.stringify({ action: "update", policy: DEFAULT_POLICY }),
      });
      const res = await policyRoute.PUT(req);
      assert.equal(res.status, 403, `Role ${role} must get 403`);
    }

    const currentVersion = loadPolicyConfig().version;

    // Stale expectedVersion -> 409
    const conflictReq = new NextRequest("http://localhost:3000/api/policy", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "x-nura-role": "admin",
      },
      body: JSON.stringify({
        action: "update",
        policy: DEFAULT_POLICY,
        expectedVersion: Math.max(1, currentVersion - 1),
      }),
    });
    const conflictRes = await policyRoute.PUT(conflictReq);
    assert.equal(conflictRes.status, 409);

    // Weak invariant -> 422
    const badPolicy = structuredClone(DEFAULT_POLICY) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    badPolicy.quality.maxHallucinatedCitations = 2;
    const invReq = new NextRequest("http://localhost:3000/api/policy", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "x-nura-role": "admin",
      },
      body: JSON.stringify({
        action: "update",
        policy: badPolicy,
        expectedVersion: currentVersion,
      }),
    });
    const invRes = await policyRoute.PUT(invReq);
    assert.equal(invRes.status, 422);

    // Valid admin update -> 200
    const nextPolicy = structuredClone(DEFAULT_POLICY);
    nextPolicy.resilience.failureThreshold = 4;
    const okReq = new NextRequest("http://localhost:3000/api/policy", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "x-nura-role": "admin",
      },
      body: JSON.stringify({
        action: "update",
        policy: nextPolicy,
        expectedVersion: currentVersion,
      }),
    });
    const okRes = await policyRoute.PUT(okReq);
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as { version: number };
    assert.equal(okBody.version, currentVersion + 1);

    const logs = await listAuditLogs(20);
    assert.ok(logs.some((l) => l.action === "policy.update_denied"));
    assert.ok(logs.some((l) => l.action === "policy.update_blocked_invariant"));
    assert.ok(logs.some((l) => l.action === "policy.updated"));
  });

  // 6. Dry-run impact reports exact deltas on 62 golden evals
  await test("POST /api/policy dry_run returns delta on 62 golden evals and reports ENVIRONMENT_BLOCKED judge", async () => {
    const stricter = structuredClone(DEFAULT_POLICY);
    stricter.quality.passScoreThreshold = 100;
    const impact = computePolicyImpactDryRun(stricter, DEFAULT_POLICY);
    assert.equal(impact.baseline.passed, 62);
    assert.equal(impact.canSave, true);
    assert.ok(impact.deltaPassed < 0, "Stricter passScoreThreshold must affect some eval scenarios");
    assert.ok(impact.regressions.length > 0);

    const req = new NextRequest("http://localhost:3000/api/policy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "dry_run", policy: stricter }),
    });
    const res = await policyRoute.POST(req);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      impact: { baseline: { total: number } };
      liveJudge: { status: string };
    };
    assert.equal(body.impact.baseline.total, 62);
    assert.equal(body.liveJudge.status, "ENVIRONMENT_BLOCKED");
  });

  // 7. Auto-escalation pure logic & runner integration
  await test("Auto-escalation promotes fast -> standard -> deep only within budget cap", async () => {
    const d1 = decideTierEscalation({
      currentTier: "fast",
      score: 50,
      budgetSnapshot: { runCostUsd: 0.1, dailyCostUsd: 1.0, stepsUsed: 2 },
      policy: DEFAULT_POLICY,
    });
    assert.equal(d1.shouldEscalate, true);
    assert.equal(d1.nextTier, "standard");

    const d2 = decideTierEscalation({
      currentTier: "standard",
      score: 60,
      budgetSnapshot: { runCostUsd: 0.1, dailyCostUsd: 1.0, stepsUsed: 3 },
      policy: DEFAULT_POLICY,
    });
    assert.equal(d2.shouldEscalate, true);
    assert.equal(d2.nextTier, "deep");

    // Blocked when approval threshold reached
    const dBlocked = decideTierEscalation({
      currentTier: "fast",
      score: 40,
      budgetSnapshot: { runCostUsd: 0.55, dailyCostUsd: 1.0, stepsUsed: 2 },
      policy: DEFAULT_POLICY,
    });
    assert.equal(dBlocked.shouldEscalate, false);
    assert.equal(dBlocked.blockedByBudget, true);
    assert.equal(dBlocked.reason, "approval_threshold_blocked");

    // End-to-end inside executeWithRoutingChain
    const prevGoogle = process.env.GOOGLE_API_KEY;
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    process.env.GOOGLE_API_KEY = "test-google-key-for-escalation";
    process.env.ANTHROPIC_API_KEY = "test-anthropic-key-for-escalation";
    try {
      const seenTiers: string[] = [];
      const result = await executeWithRoutingChain({
        role: "researcher",
        routing: getDefaultModelRouting(),
        policy: DEFAULT_POLICY,
        budgetSnapshot: { runCostUsd: 0.05, dailyCostUsd: 0.5, stepsUsed: 1 },
        startTier: "fast",
        evaluateQuality: (val) => ({ score: val === "weak" ? 40 : 92 }),
        sleep: async () => {},
        execute: async ({ tier }) => {
          seenTiers.push(tier);
          return tier === "fast" ? "weak" : "strong";
        },
      });
      assert.equal(result.value, "strong");
      assert.ok(result.tier === "standard" || result.tier === "deep");
      assert.ok(seenTiers.includes("fast"));
      assert.ok(seenTiers.some((t) => t === "standard" || t === "deep"));
    } finally {
      if (prevGoogle === undefined) delete process.env.GOOGLE_API_KEY;
      else process.env.GOOGLE_API_KEY = prevGoogle;
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;
    }
  });

  // 8. Fail-closed budget approval gate & citation integrity cannot be bypassed
  await test("Fail-closed budget approval threshold and citation integrity gate", () => {
    const decision = evaluateBudgetGate(
      { runCostUsd: 0.5, dailyCostUsd: 1.0, stepsUsed: 1 },
      DEFAULT_POLICY.budget,
    );
    assert.equal(decision.allowed, false);
    assert.equal(decision.violatedRule, "require_approval_above_usd");

    // Even if a caller forces maxHallucinatedCitations: 99, evaluateReport locks it to 0.
    const reportResult = evaluateReport(
      {
        title: "Test Report",
        executiveSummary: "Claim citing hallucinated source [C99] with enough text.",
        sections: [{ heading: "S1", bodyMarkdown: "Valid [C1]." }],
        keyTakeaways: ["K1 [C1]"],
        limitations: ["L1 [C1]"],
        citations: [
          {
            id: "C1",
            title: "Real",
            url: "https://example.com/real",
            snippet: "Real snippet.",
          },
        ],
      },
      { maxHallucinatedCitations: 99 as unknown as 0 },
    );
    assert.equal(reportResult.verdict, "fail");
    assert.deepEqual(reportResult.hallucinatedIds, ["C99"]);
  });

  // 9. Zero plaintext secret bytes in policy file & audit logs
  await test("Zero plaintext secret bytes persisted in policy.config.json", () => {
    const content = fs.readFileSync(tempPolicyPath, "utf8");
    assert.ok(!/sk-[a-z0-9_-]{8,}/i.test(content));
    assert.ok(!/AIza[a-z0-9_-]{12,}/i.test(content));
    assert.ok(!/apiKey|secretKey|masterKey/i.test(content));
  });

  // 10. Deterministic Fuzz Suite (200 cases)
  await test("200 deterministic fuzz cases for Zod bounds & escalation decisions", () => {
    const rng = createRng(20261223);
    for (let i = 0; i < 200; i++) {
      const perRun = Number((rng() * 120 - 10).toFixed(2));
      const perDay = Number((rng() * 1200 - 10).toFixed(2));
      const approval = Number((rng() * 120 - 5).toFixed(2));
      const steps = Math.floor(rng() * 250) - 10;
      const candidate = structuredClone(DEFAULT_POLICY);
      candidate.budget = {
        maxCostUsdPerRun: perRun,
        maxCostUsdPerDay: perDay,
        maxSteps: steps,
        requireApprovalAboveUsd: approval,
      };
      const expectedValid =
        perRun >= POLICY_HARD_BOUNDS.budget.maxCostUsdPerRun.min &&
        perRun <= POLICY_HARD_BOUNDS.budget.maxCostUsdPerRun.max &&
        perDay >= POLICY_HARD_BOUNDS.budget.maxCostUsdPerDay.min &&
        perDay <= POLICY_HARD_BOUNDS.budget.maxCostUsdPerDay.max &&
        steps >= POLICY_HARD_BOUNDS.budget.maxSteps.min &&
        steps <= POLICY_HARD_BOUNDS.budget.maxSteps.max &&
        approval >= POLICY_HARD_BOUNDS.budget.requireApprovalAboveUsd.min &&
        approval <= POLICY_HARD_BOUNDS.budget.requireApprovalAboveUsd.max &&
        approval <= perRun &&
        perRun <= perDay;
      assert.equal(policyConfigSchema.safeParse(candidate).success, expectedValid);

      const score = Math.floor(rng() * 101);
      const esc = decideTierEscalation({
        currentTier: "fast",
        score,
        budgetSnapshot: { runCostUsd: 0.1, dailyCostUsd: 1.0, stepsUsed: 1 },
        policy: DEFAULT_POLICY,
      });
      assert.equal(
        esc.shouldEscalate,
        score < DEFAULT_POLICY.escalation.escalationScoreThreshold,
      );
    }
  });

  console.log(`\nALL ${passed}/${passed} policy control plane contract tests passed.\n`);
}

runTests()
  .catch((err) => {
    console.error("POLICY TEST FAILED:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp handle release timing
    }
  });
