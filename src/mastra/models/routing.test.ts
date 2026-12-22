import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getRolePolicy } from "../auth/scopes";
import {
  getDefaultModelRouting,
  listProviderStatuses,
  loadModelRoutingConfig,
  migrateLegacyRouting,
  resolveExecutionChain,
  type ModelRoutingConfig,
} from "./config";
import { estimateCostDetails } from "./pricing";

const ENV_KEYS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "OLLAMA_BASE_URL",
  "MODEL_CONFIG_PATH",
] as const;

function withEnv(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => void,
) {
  const snapshot = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    snapshot.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, val] of Object.entries(overrides)) {
    if (val !== undefined) process.env[key] = val;
  }
  try {
    fn();
  } finally {
    for (const key of ENV_KEYS) {
      const prev = snapshot.get(key);
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  }
}

let passed = 0;

function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS | ${name}`);
}

console.log("\n=== Model Routing 3-Tier Shift-Left Contract Tests ===");

// 1. Legacy 2-field config migrates safely into 3-tier schema
test("migrates legacy primary/fallback config to 3-tier fast/standard/deep", () => {
  const legacy = {
    orchestrator: {
      primary: "openai/gpt-6.2-sol",
      fallback: "anthropic/claude-sonnet-5-5",
    },
    researcher: {
      primary: "google/gemini-3.8-flash",
      fallback: "",
    },
    critic: {
      primary: "anthropic/claude-sonnet-5-5",
    },
    synthesizer: {
      primary: "anthropic/claude-sonnet-5-5",
      fallback: "openai/gpt-6.2-sol",
    },
  };
  const migrated = migrateLegacyRouting(legacy);
  assert.equal(migrated.orchestrator.defaultTier, "standard");
  assert.equal(migrated.orchestrator.tiers.standard.model, "openai/gpt-6.2-sol");
  assert.deepEqual(migrated.orchestrator.tiers.standard.fallback, [
    "anthropic/claude-sonnet-5-5",
  ]);
  assert.deepEqual(migrated.researcher.tiers.standard.fallback, []);
  assert.ok(migrated.critic.tiers.fast.model.includes("/"));
  assert.ok(migrated.critic.tiers.deep.model.includes("/"));

  // Verify loadModelRoutingConfig reads a legacy file on disk seamlessly
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-models-"));
  const cfgPath = path.join(tmpDir, "models.config.json");
  fs.writeFileSync(cfgPath, JSON.stringify(legacy), "utf8");
  try {
    withEnv({ MODEL_CONFIG_PATH: cfgPath }, () => {
      const loaded = loadModelRoutingConfig();
      assert.equal(loaded.source, "file");
      assert.equal(
        loaded.routing.orchestrator.tiers.standard.model,
        "openai/gpt-6.2-sol",
      );
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 2. Only ANTHROPIC_API_KEY configured (matches user's real screenshot)
test("filters out unconfigured providers when only Anthropic key is set", () => {
  withEnv({ ANTHROPIC_API_KEY: "sk-ant-test-only" }, () => {
    const routing = getDefaultModelRouting();
    const resolved = resolveExecutionChain("orchestrator", routing);
    assert.ok(
      resolved.candidates.length > 0,
      "Expected at least one Anthropic candidate",
    );
    for (const c of resolved.candidates) {
      assert.ok(
        c.model.startsWith("anthropic/"),
        `Unexpected unconfigured model leaked: ${c.model}`,
      );
    }
    assert.ok(
      resolved.skipped.some((s) => s.model.startsWith("openai/")),
      "Expected openai/* model to be recorded in skippedReasons",
    );
  });
});

// 3. Zero providers configured => fail-closed empty candidates with clear reasons
test("fails closed with empty candidates when 0 providers are configured", () => {
  withEnv({}, () => {
    const routing = getDefaultModelRouting();
    const resolved = resolveExecutionChain("researcher", routing);
    assert.equal(resolved.candidates.length, 0);
    assert.ok(resolved.skipped.length > 0);
    assert.ok(
      resolved.skipped.some((s) => s.reason === "missing_provider_key"),
    );
    assert.ok(
      resolved.skipped.every(
        (s) => s.reason === "missing_provider_key" || s.reason === "duplicate",
      ),
    );
  });
});

// 4. Escalation fast -> standard -> deep respects tier order & maxRetries
test("escalates from fast to standard to deep preserving tier order and retries", () => {
  withEnv(
    {
      ANTHROPIC_API_KEY: "sk-ant-test",
      OPENAI_API_KEY: "sk-openai-test",
      GOOGLE_API_KEY: "google-test",
    },
    () => {
      const routing: ModelRoutingConfig = getDefaultModelRouting();
      const fromFast = resolveExecutionChain("synthesizer", routing, {
        startTier: "fast",
        escalate: true,
      });
      const tiers = fromFast.candidates.map((c) => c.tier);
      const firstFast = tiers.indexOf("fast");
      const firstStandard = tiers.indexOf("standard");
      const firstDeep = tiers.indexOf("deep");
      assert.ok(firstFast >= 0 && firstStandard > firstFast && firstDeep > firstStandard);
      assert.ok(fromFast.candidates[firstFast].maxRetries >= 1);
    },
  );
});

// 5. Pricing status distinguishes known / free_local / unknown
test("pricing distinguishes known, free_local, and unknown costs", () => {
  const paid = estimateCostDetails("anthropic/claude-sonnet-5-5", 1000, 1000);
  assert.equal(paid.status, "known");
  assert.ok(paid.costUsd > 0);

  const local = estimateCostDetails("ollama/qwen3:32b", 1000, 1000);
  assert.equal(local.status, "free_local");
  assert.equal(local.costUsd, 0);

  const unknown = estimateCostDetails("openrouter/auto", 1000, 1000);
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.costUsd, 0);
});

// 6. RBAC: only admin can manage models
test("RBAC enforces canManageModels strictly for admin", () => {
  assert.equal(getRolePolicy("viewer").canManageModels, false);
  assert.equal(getRolePolicy("product").canManageModels, false);
  assert.equal(getRolePolicy("infra").canManageModels, false);
  assert.equal(getRolePolicy("admin").canManageModels, true);
});

// 7. Secret hygiene: listProviderStatuses never leaks API key values
test("listProviderStatuses never leaks raw secret values", () => {
  const sentinel = "sk-ant-SUPER-SECRET-SENTINEL-987654";
  withEnv({ ANTHROPIC_API_KEY: sentinel, OPENAI_API_KEY: "sk-proj-OTHER-SECRET" }, () => {
    const json = JSON.stringify(listProviderStatuses());
    assert.ok(!json.includes(sentinel));
    assert.ok(!json.includes("sk-proj-OTHER-SECRET"));
  });
});

console.log(`\nAll ${passed} model routing contract tests passed.\n`);
