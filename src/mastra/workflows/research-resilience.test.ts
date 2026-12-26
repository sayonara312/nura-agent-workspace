import assert from "node:assert/strict";
import { BudgetExceededError } from "../governance/budget";
import { getDefaultModelRouting, type ModelRoutingConfig } from "../models/config";
import { getCircuitBreakerState, resetCircuitBreakers } from "../models/registry";
import {
  InvalidStructuredOutputError,
  executeStructuredWithRoutingChain,
} from "../models/runner";
import type { ResearcherOutput, SubQuery } from "../schemas/research";
import {
  RunCancelledError,
  runResearchersFaultTolerant,
} from "./deep-research";

const mkSubQuery = (id: string, question = `Question for ${id}`): SubQuery => ({
  id,
  question,
  searchQueries: [question],
  rationale: "test",
});

const mkOutput = (subQueryId: string): ResearcherOutput => ({
  subQueryId,
  summary: `Summary for ${subQueryId}`,
  findings: [
    {
      subQueryId,
      claim: `Claim from ${subQueryId}`,
      evidence: `Evidence from ${subQueryId}`,
      citationIds: ["C1"],
      confidence: "high",
    },
  ],
  citations: [
    {
      id: "C1",
      url: `https://example.com/${subQueryId}`,
      title: `Title ${subQueryId}`,
      snippet: `Snippet ${subQueryId}`,
    },
  ],
});

async function testEmptyStructuredOutputFallsBackWithoutTrippingBreaker() {
  resetCircuitBreakers();
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;
  process.env.OPENAI_API_KEY = "sk-test-openai-dummy";
  process.env.ANTHROPIC_API_KEY = "sk-ant-test-dummy";

  const base = getDefaultModelRouting();
  const routing: ModelRoutingConfig = {
    ...base,
    researcher: {
      defaultTier: "fast",
      tiers: {
        fast: {
          model: "openai/gpt-4o-mini",
          maxRetries: 2,
          fallback: ["anthropic/claude-3-5-haiku-20241022"],
        },
        standard: {
          model: "openai/gpt-4o-mini",
          maxRetries: 2,
          fallback: ["anthropic/claude-3-5-haiku-20241022"],
        },
        deep: {
          model: "anthropic/claude-3-5-haiku-20241022",
          maxRetries: 1,
          fallback: [],
        },
      },
    },
  };

  try {
    const calls: string[] = [];
    const exec = await executeStructuredWithRoutingChain<{
      object?: { ok: boolean } | null;
    }>({
      role: "researcher",
      label: "Researcher sub_econ_vn",
      routing,
      enforceBudget: false,
      baseDelayMs: 0,
      execute: async () => {
        calls.push(`attempt-${calls.length + 1}`);
        if (calls.length === 1) {
          // Simulate flash-lite returning successfully but with empty structured output
          return { object: undefined };
        }
        return { object: { ok: true } };
      },
    });

    assert.equal(exec.value.object.ok, true);
    assert.equal(calls.length, 2, "must fail fast from empty output to next candidate");
    assert.equal(exec.fallbacksUsed, 1);
    assert.equal(exec.history[0]?.errorClass, "invalid_output");
    assert.equal(
      getCircuitBreakerState("openai").consecutiveFailures,
      0,
      "empty structured output must not trip provider circuit breaker",
    );

    // Custom validate throwing InvalidStructuredOutputError also triggers fallback
    let validateCalls = 0;
    const validatedExec = await executeStructuredWithRoutingChain<{
      object?: { ok: boolean } | null;
    }>({
      role: "researcher",
      label: "Researcher validate_test",
      routing,
      enforceBudget: false,
      baseDelayMs: 0,
      validate: (obj) => {
        validateCalls += 1;
        if (validateCalls === 1) {
          throw new InvalidStructuredOutputError("Invalid schema shape");
        }
        return obj;
      },
      execute: async () => ({ object: { ok: true } }),
    });
    assert.equal(validatedExec.fallbacksUsed, 1);
    assert.equal(validatedExec.history[0]?.errorClass, "invalid_output");

    // When only 1 candidate exists, InvalidStructuredOutputError retries once instead of failing straight
    const singleCandidateRouting: ModelRoutingConfig = {
      ...routing,
      researcher: {
        defaultTier: "standard",
        tiers: {
          fast: { model: "openai/gpt-6.2-sol", maxRetries: 1, fallback: [] },
          standard: { model: "openai/gpt-6.2-sol", maxRetries: 1, fallback: [] },
          deep: { model: "openai/gpt-6.2-sol", maxRetries: 1, fallback: [] },
        },
      },
    };
    let singleCalls = 0;
    const retriedSingle = await executeStructuredWithRoutingChain<{
      object?: { ok: boolean } | null;
    }>({
      role: "researcher",
      label: "Researcher single_candidate",
      routing: singleCandidateRouting,
      startTier: "standard",
      escalate: false,
      enforceBudget: false,
      baseDelayMs: 0,
      sleep: async () => {},
      execute: async () => {
        singleCalls += 1;
        if (singleCalls === 1) return { object: undefined };
        return { object: { ok: true } };
      },
    });
    assert.equal(singleCalls, 2);
    assert.equal(retriedSingle.value.object.ok, true);
    assert.equal(retriedSingle.fallbacksUsed, 0);
  } finally {
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevAnthropic;
    resetCircuitBreakers();
  }
}

async function testOneOfThreeBranchesFailsStillReturnsPartialResults() {
  const subQueries = [
    mkSubQuery("sub_macro", "Macro news"),
    mkSubQuery("sub_econ_vn", "VN economy"),
    mkSubQuery("sub_tech", "Tech news"),
  ];
  const failedEvents: Array<{ id: string; error: string }> = [];

  const result = await runResearchersFaultTolerant(
    subQueries,
    async (sq) => {
      if (sq.id === "sub_econ_vn") {
        throw new Error("Researcher sub_econ_vn returned empty structured output");
      }
      return mkOutput(sq.id);
    },
    {
      onFailure: (sq, error) => {
        failedEvents.push({ id: sq.id, error });
      },
    },
  );

  assert.equal(result.succeeded.length, 2);
  assert.deepEqual(
    result.succeeded.map((r) => r.subQueryId),
    ["sub_macro", "sub_tech"],
  );
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0]?.subQueryId, "sub_econ_vn");
  assert.match(result.failed[0]?.error ?? "", /empty structured output/);
  assert.equal(failedEvents.length, 1);
  assert.equal(failedEvents[0]?.id, "sub_econ_vn");
}

async function testAllBranchesFailThrowsAggregatedError() {
  const subQueries = [mkSubQuery("sub_a"), mkSubQuery("sub_b")];
  await assert.rejects(
    () =>
      runResearchersFaultTolerant(subQueries, async (sq) => {
        throw new Error(`${sq.id} exploded`);
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /All 2 researcher branch\(es\) failed/);
      assert.match(err.message, /sub_a: sub_a exploded/);
      assert.match(err.message, /sub_b: sub_b exploded/);
      return true;
    },
  );

  // allowAllFailed: true (used for round-2 follow-ups) preserves empty succeeded list
  const round2 = await runResearchersFaultTolerant(
    subQueries,
    async (sq) => {
      throw new Error(`${sq.id} failed`);
    },
    { allowAllFailed: true },
  );
  assert.equal(round2.succeeded.length, 0);
  assert.equal(round2.failed.length, 2);
}

async function testControlErrorsAreNeverSwallowed() {
  const subQueries = [mkSubQuery("sub_ok"), mkSubQuery("sub_cancel")];

  await assert.rejects(
    () =>
      runResearchersFaultTolerant(subQueries, async (sq) => {
        if (sq.id === "sub_cancel") throw new RunCancelledError("run_1");
        return mkOutput(sq.id);
      }),
    (err: unknown) => err instanceof RunCancelledError,
  );

  await assert.rejects(
    () =>
      runResearchersFaultTolerant(subQueries, async (sq) => {
        if (sq.id === "sub_cancel") {
          throw new BudgetExceededError({
            rule: "max_cost_per_run",
            currentValue: 1.5,
            limitValue: 1,
            reason: "Test budget exceeded",
          });
        }
        return mkOutput(sq.id);
      }),
    (err: unknown) => err instanceof BudgetExceededError,
  );
}

async function main() {
  await testEmptyStructuredOutputFallsBackWithoutTrippingBreaker();
  await testOneOfThreeBranchesFailsStillReturnsPartialResults();
  await testAllBranchesFailThrowsAggregatedError();
  await testControlErrorsAreNeverSwallowed();
  console.log("research-resilience tests passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
