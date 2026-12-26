import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { getRolePolicy } from "../auth/scopes";
import {
  getAgentModel,
  getDefaultModelRouting,
  listProviderStatuses,
  loadModelRoutingConfig,
  migrateLegacyRouting,
  resolveExecutionChain,
  validateRoutingPreFlight,
  type ModelRoutingConfig,
} from "./config";
import { checkLiveResearchReadiness } from "./credentials";
import { resetAllKeyPools } from "./key-pool";
import { estimateCostDetails } from "./pricing";
import {
  clearProbeCache,
  getCircuitBreakerState,
  probeProvider,
  recordProviderFailure,
  redactSecrets,
  resetCircuitBreakers,
} from "./registry";
import { upsertProviderEnvVars } from "./env-store";
import {
  RoutingExhaustedError,
  clearExecutionTelemetry,
  executeWithRoutingChain,
  listExecutionTelemetry,
} from "./runner";

const ENV_KEYS = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "GOOGLE_API_KEY",
  "GOOGLE_BASE_URL",
  "OPENROUTER_API_KEY",
  "OLLAMA_BASE_URL",
  "CUSTOM_LLM_BASE_URL",
  "CUSTOM_LLM_API_KEY",
  "TAVILY_API_KEY",
  "MODEL_CONFIG_PATH",
] as const;

async function withEnvAsync<T>(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const snapshot = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    snapshot.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, val] of Object.entries(overrides)) {
    if (val !== undefined) process.env[key] = val;
  }
  resetCircuitBreakers();
  resetAllKeyPools();
  clearProbeCache();
  clearExecutionTelemetry();
  try {
    return await fn();
  } finally {
    for (const key of ENV_KEYS) {
      const prev = snapshot.get(key);
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
    resetCircuitBreakers();
    resetAllKeyPools();
    clearProbeCache();
    clearExecutionTelemetry();
  }
}

async function runTests() {
  let passed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed += 1;
    console.log(`PASS | ${name}`);
  }

  console.log("\n=== Model Routing & Provider Control Plane Tests ===");

  // 1. Legacy 2-field config migrates safely into 3-tier schema
  await test("migrates legacy primary/fallback config to 3-tier fast/standard/deep", async () => {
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

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-models-"));
    const cfgPath = path.join(tmpDir, "models.config.json");
    fs.writeFileSync(cfgPath, JSON.stringify(legacy), "utf8");
    try {
      await withEnvAsync({ MODEL_CONFIG_PATH: cfgPath }, () => {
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

  // 2. Only ANTHROPIC_API_KEY configured
  await test("filters out unconfigured providers when only Anthropic key is set", async () => {
    await withEnvAsync({ ANTHROPIC_API_KEY: "sk-ant-test-only" }, () => {
      const routing = getDefaultModelRouting();
      const resolved = resolveExecutionChain("orchestrator", routing);
      assert.ok(resolved.candidates.length > 0);
      for (const c of resolved.candidates) {
        assert.ok(c.model.startsWith("anthropic/"));
      }
      assert.ok(resolved.skipped.some((s) => s.model.startsWith("openai/")));
    });
  });

  // 3. Zero providers configured => fail-closed empty candidates & RoutingExhaustedError
  await test("fails closed with empty candidates and RoutingExhaustedError when 0 providers configured", async () => {
    await withEnvAsync({}, async () => {
      const routing = getDefaultModelRouting();
      const resolved = resolveExecutionChain("researcher", routing);
      assert.equal(resolved.candidates.length, 0);
      assert.ok(resolved.skipped.some((s) => s.reason === "missing_provider_key"));

      await assert.rejects(
        () =>
          executeWithRoutingChain({
            role: "researcher",
            routing,
            execute: async () => "should-not-run",
          }),
        (err: unknown) =>
          err instanceof RoutingExhaustedError && err.reason === "no_candidates",
      );
      const tel = listExecutionTelemetry(5);
      assert.equal(tel[0]?.outcome, "no_candidates");
    });
  });

  // 4. Escalation fast -> standard -> deep
  await test("escalates from fast to standard to deep preserving tier order and retries", async () => {
    await withEnvAsync(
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

  // 5. Pricing distinguishes known / free_local / unknown + cached/reasoning tokens
  await test("pricing distinguishes known, free_local, unknown, and cached/reasoning tokens", () => {
    const paid = estimateCostDetails("anthropic/claude-sonnet-5-5", 1000, 1000);
    assert.equal(paid.status, "known");
    assert.ok(paid.costUsd > 0);

    const cached = estimateCostDetails("anthropic/claude-sonnet-5-5", 1000, 1000, {
      cachedInputTokens: 800,
      reasoningTokens: 200,
    });
    assert.equal(cached.status, "known");
    assert.ok(cached.costUsd > 0);

    const local = estimateCostDetails("ollama/qwen3:32b", 1000, 1000);
    assert.equal(local.status, "free_local");
    assert.equal(local.costUsd, 0);

    const unknown = estimateCostDetails("openrouter/auto", 1000, 1000);
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.costUsd, 0);
  });

  // 6. RBAC: only admin can manage models
  await test("RBAC enforces canManageModels strictly for admin", () => {
    assert.equal(getRolePolicy("viewer").canManageModels, false);
    assert.equal(getRolePolicy("product").canManageModels, false);
    assert.equal(getRolePolicy("infra").canManageModels, false);
    assert.equal(getRolePolicy("admin").canManageModels, true);
  });

  // 7. Secret hygiene
  await test("listProviderStatuses and redactSecrets never leak raw secret values", async () => {
    const sentinel = "sk-ant-SUPER-SECRET-SENTINEL-987654";
    const googleSentinel = "AIzaSySENTINELGOOGLEKEY1234567890";
    await withEnvAsync(
      {
        ANTHROPIC_API_KEY: sentinel,
        OPENAI_API_KEY: "sk-proj-OTHER-SECRET",
        GOOGLE_API_KEY: googleSentinel,
      },
      () => {
        const json = JSON.stringify(listProviderStatuses());
        assert.ok(!json.includes(sentinel));
        assert.ok(!json.includes("sk-proj-OTHER-SECRET"));
        assert.ok(!json.includes(googleSentinel));

        const scrubbed = redactSecrets(
          `Request failed for https://example.com?key=${googleSentinel} with ${sentinel}`,
        );
        assert.ok(!scrubbed.includes(sentinel));
        assert.ok(!scrubbed.includes(googleSentinel));
      },
    );
  });

  // 8. Fault injection: 401 auth skips immediately (0 retries), opens circuit breaker, falls back
  await test("runner skips immediately on 401 auth error, opens circuit breaker, and falls back", async () => {
    await withEnvAsync(
      {
        OPENAI_API_KEY: "sk-openai-bad-key-sentinel",
        ANTHROPIC_API_KEY: "sk-ant-good-key-sentinel",
      },
      async () => {
        const routing = getDefaultModelRouting();
        const called: string[] = [];

        const result = await executeWithRoutingChain({
          role: "orchestrator",
          routing,
          baseDelayMs: 0,
          sleep: async () => {},
          execute: async ({ model }) => {
            called.push(model);
            if (model.startsWith("openai/")) {
              const err = new Error("401 Unauthorized: sk-openai-bad-key-sentinel");
              (err as { statusCode?: number }).statusCode = 401;
              throw err;
            }
            return `ok:${model}`;
          },
        });

        assert.equal(called.filter((m) => m.startsWith("openai/")).length, 1);
        assert.ok(result.model.startsWith("anthropic/"));
        assert.equal(result.fallbacksUsed, 1);
        assert.equal(getCircuitBreakerState("openai").state, "open");
        assert.equal(getCircuitBreakerState("anthropic").state, "closed");
        assert.ok(!JSON.stringify(result.history).includes("sk-openai-bad-key-sentinel"));

        // Subsequent chain resolution must skip OpenAI while circuit is open.
        const nextChain = resolveExecutionChain("orchestrator", routing);
        assert.ok(
          nextChain.skipped.some(
            (s) => s.model.startsWith("openai/") && s.reason === "circuit_open",
          ),
        );
      },
    );
  });

  // 9. Fault injection: 429/503 retries exact maxRetries with backoff, then falls back
  await test("runner retries exact maxRetries on 503/429 with backoff before falling back", async () => {
    await withEnvAsync(
      {
        OPENAI_API_KEY: "sk-openai-flaky",
        ANTHROPIC_API_KEY: "sk-ant-backup",
      },
      async () => {
        const routing = getDefaultModelRouting();
        routing.orchestrator.tiers.standard.maxRetries = 2;
        const backoffDelays: number[] = [];
        let primaryAttempts = 0;

        const result = await executeWithRoutingChain({
          role: "orchestrator",
          routing,
          baseDelayMs: 10,
          sleep: async (ms) => {
            backoffDelays.push(ms);
          },
          execute: async ({ model }) => {
            if (model.startsWith("openai/")) {
              primaryAttempts += 1;
              const err = new Error("503 Service Unavailable");
              (err as { statusCode?: number }).statusCode = 503;
              throw err;
            }
            return "recovered";
          },
        });

        assert.equal(primaryAttempts, 3); // 1 initial + 2 retries
        assert.deepEqual(backoffDelays, [10, 20]);
        assert.equal(result.value, "recovered");
        assert.ok(result.model.startsWith("anthropic/"));
        assert.equal(result.attempts, 4);
        assert.equal(getCircuitBreakerState("openai").state, "open");
      },
    );
  });

  // 10. Circuit breaker transitions open -> half_open after cooldown
  await test("circuit breaker transitions from open to half_open after cooldown", async () => {
    await withEnvAsync({ OPENAI_API_KEY: "sk-test" }, () => {
      recordProviderFailure("openai", "server", { nowMs: 1_000, failureThreshold: 2 });
      assert.equal(getCircuitBreakerState("openai", 1_000, 30_000).state, "closed");
      recordProviderFailure("openai", "server", { nowMs: 1_500, failureThreshold: 2 });
      assert.equal(getCircuitBreakerState("openai", 2_000, 30_000).state, "open");
      assert.equal(getCircuitBreakerState("openai", 32_000, 30_000).state, "half_open");
    });
  });

  // 11. AsyncLocalStorage isolates parallel model overrides
  await test("AsyncLocalStorage isolates concurrent getAgentModel overrides", async () => {
    await withEnvAsync(
      {
        OPENAI_API_KEY: "sk-openai-ok",
        ANTHROPIC_API_KEY: "sk-ant-ok",
      },
      async () => {
        const routing = getDefaultModelRouting();
        const [a, b] = await Promise.all([
          executeWithRoutingChain({
            role: "orchestrator",
            routing,
            startTier: "standard",
            execute: async () => {
              await new Promise((r) => setTimeout(r, 10));
              return getAgentModel("orchestrator");
            },
          }),
          executeWithRoutingChain({
            role: "synthesizer",
            routing,
            startTier: "deep",
            execute: async () => {
              await new Promise((r) => setTimeout(r, 5));
              return getAgentModel("synthesizer");
            },
          }),
        ]);
        assert.equal(a.value, "openai/gpt-6.2-sol");
        assert.equal(b.value, "anthropic/claude-opus-5-5");
      },
    );
  });

  // 12. Live probe & model discovery (mock fetch) + custom OpenAI-compatible provider
  await test("probeProvider discovers models, caches TTL, redacts errors, and supports custom provider", async () => {
    const sentinel = "sk-custom-probe-secret-999";
    await withEnvAsync(
      {
        OLLAMA_BASE_URL: "http://127.0.0.1:11434",
        CUSTOM_LLM_BASE_URL: "http://127.0.0.1:8000/v1",
        CUSTOM_LLM_API_KEY: sentinel,
      },
      async () => {
        let fetchCalls = 0;
        const ollamaProbe = await probeProvider("ollama", {
          force: true,
          fetchImpl: async () => {
            fetchCalls += 1;
            return new Response(
              JSON.stringify({ models: [{ name: "qwen3:32b" }, { name: "llama3.3:70b" }] }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          },
        });
        assert.equal(ollamaProbe.status, "healthy");
        assert.equal(ollamaProbe.discoverySource, "live");
        assert.deepEqual(ollamaProbe.discoveredModels, [
          "ollama/qwen3:32b",
          "ollama/llama3.3:70b",
        ]);
        assert.equal(fetchCalls, 1);

        // Second call within TTL hits cache without refetching.
        const cachedProbe = await probeProvider("ollama", {
          fetchImpl: async () => {
            fetchCalls += 1;
            throw new Error("should not call fetch");
          },
        });
        assert.equal(cachedProbe.cached, true);
        assert.equal(fetchCalls, 1);

        const statuses = listProviderStatuses();
        const custom = statuses.find((s) => s.id === "custom");
        assert.ok(custom);
        assert.equal(custom.configured, true);
        assert.equal(custom.baseUrlSource, "env");
        assert.ok(!JSON.stringify(custom).includes(sentinel));
      },
    );
  });

  // 13. env-store saves/clears safely, masks keyHint, and rejects newline injection
  await test("env-store persists allowlisted keys, masks keyHint, and rejects injection", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-env-"));
    const envPath = path.join(tmpDir, ".env.local");
    fs.writeFileSync(envPath, "EXISTING_VAR=keep-me\n", "utf8");
    const prevEnvPath = process.env.NURA_ENV_LOCAL_PATH;
    process.env.NURA_ENV_LOCAL_PATH = envPath;
    try {
      await withEnvAsync({}, () => {
        const sentinel = "sk-ant-TESTKEY1234567890WXYZ";
        const saved = upsertProviderEnvVars("anthropic", { apiKey: sentinel });
        assert.deepEqual(saved.updatedFields, ["apiKey"]);
        assert.equal(process.env.ANTHROPIC_API_KEY, sentinel);

        const content = fs.readFileSync(envPath, "utf8");
        assert.ok(content.includes("EXISTING_VAR=keep-me"));
        assert.ok(content.includes(`ANTHROPIC_API_KEY=${sentinel}`));

        const statuses = listProviderStatuses();
        const ant = statuses.find((s) => s.id === "anthropic");
        assert.ok(ant);
        assert.equal(ant.keyHint, "sk-••••WXYZ");
        assert.ok(!JSON.stringify(ant).includes(sentinel));

        // Reject newline/env injection
        assert.throws(() =>
          upsertProviderEnvVars("openai", { apiKey: "sk-bad\nNODE_OPTIONS=--evil" }),
        );

        // Reject invalid base URL scheme
        assert.throws(() =>
          upsertProviderEnvVars("ollama", { baseUrl: "file:///etc/passwd" }),
        );

        // Clear key removes from both file and process.env
        const cleared = upsertProviderEnvVars("anthropic", { apiKey: null });
        assert.deepEqual(cleared.clearedFields, ["apiKey"]);
        assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
        assert.ok(!fs.readFileSync(envPath, "utf8").includes("ANTHROPIC_API_KEY"));
      });
    } finally {
      if (prevEnvPath === undefined) delete process.env.NURA_ENV_LOCAL_PATH;
      else process.env.NURA_ENV_LOCAL_PATH = prevEnvPath;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // 14. ASI08 local HTTP stub cross-provider failover drill (custom -> google)
  await test("ASI08 drill: local HTTP stub custom->google fails over on 503 and 401 with telemetry & zero secret leak", async () => {
    const customSentinel = "sk-custom-drill-secret-ALPHA";
    const googleSentinel = "AIza-google-drill-secret-BETA";

    const startStub = (
      handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
    ) =>
      new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
        const server = http.createServer(handler);
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          if (!addr || typeof addr === "string") {
            reject(new Error("Unexpected server address"));
            return;
          }
          resolve({
            url: `http://127.0.0.1:${addr.port}`,
            close: () =>
              new Promise<void>((resClose, rejClose) =>
                server.close((err) => (err ? rejClose(err) : resClose())),
              ),
          });
        });
      });

    let customHits = 0;
    let googleHits = 0;
    let customMode: "503" | "401" = "503";

    const customStub = await startStub((_req, res) => {
      customHits += 1;
      const code = customMode === "401" ? 401 : 503;
      const msg =
        customMode === "401"
          ? `Unauthorized token ${customSentinel}`
          : `Upstream overloaded for ${customSentinel}`;
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: msg } }));
    });

    const googleStub = await startStub((_req, res) => {
      googleHits += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, provider: "google", model: "google/gemini-3.8-flash" }));
    });

    try {
      await withEnvAsync(
        {
          CUSTOM_LLM_BASE_URL: `${customStub.url}/v1`,
          CUSTOM_LLM_API_KEY: customSentinel,
          GOOGLE_BASE_URL: `${googleStub.url}/v1beta`,
          GOOGLE_API_KEY: googleSentinel,
          TAVILY_API_KEY: "tvly-drill-ready",
        },
        async () => {
          const readiness = checkLiveResearchReadiness();
          assert.equal(readiness.ready, true);
          assert.ok(readiness.configuredLlmIds.includes("custom"));
          assert.ok(readiness.configuredLlmIds.includes("google"));

          const routing: ModelRoutingConfig = getDefaultModelRouting();
          for (const role of ["orchestrator", "researcher", "critic", "synthesizer"] as const) {
            routing[role].defaultTier = "standard";
            routing[role].tiers.standard = {
              model: "custom/default",
              maxRetries: 2,
              fallback: ["google/gemini-3.8-flash"],
            };
          }

          const callHttp = async (providerId: string | null) => {
            const base =
              providerId === "custom"
                ? `${customStub.url}/v1/chat/completions`
                : `${googleStub.url}/v1beta/models/gemini-3.8-flash:generateContent`;
            const res = await fetch(base, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ prompt: "ASI08 failover drill" }),
            });
            const body = await res.text();
            if (!res.ok) {
              const err = new Error(`HTTP ${res.status}: ${body}`);
              (err as { statusCode?: number }).statusCode = res.status;
              throw err;
            }
            return JSON.parse(body) as { ok: boolean; provider: string; model: string };
          };

          // Phase A: 503 transient failure -> retry maxRetries (2) -> open breaker -> fallback to google
          customMode = "503";
          customHits = 0;
          googleHits = 0;
          const res503 = await executeWithRoutingChain({
            role: "orchestrator",
            routing,
            startTier: "standard",
            escalate: false,
            baseDelayMs: 5,
            sleep: async () => {},
            execute: async ({ providerId }) => callHttp(providerId),
          });
          assert.equal(customHits, 3); // 1 initial + 2 retries
          assert.equal(googleHits, 1);
          assert.equal(res503.providerId, "google");
          assert.equal(res503.model, "google/gemini-3.8-flash");
          assert.equal(res503.fallbacksUsed, 1);
          assert.equal(getCircuitBreakerState("custom").state, "open");
          assert.equal(getCircuitBreakerState("google").state, "closed");
          assert.ok(!JSON.stringify(res503.history).includes(customSentinel));
          assert.ok(!JSON.stringify(res503.history).includes(googleSentinel));

          const tel503 = listExecutionTelemetry(1)[0];
          assert.equal(tel503?.outcome, "ok");
          assert.equal(tel503?.fallbacksUsed, 1);
          assert.equal(tel503?.providerId, "google");

          // Pre-flight must flag circuit_open warning for custom while remaining ok: true
          const preflight = validateRoutingPreFlight(routing);
          assert.equal(preflight.ok, true);
          assert.ok(
            preflight.warnings.some(
              (w) => w.code === "circuit_open" && w.model === "custom/default",
            ),
          );

          // Phase B: reset breaker & key pool -> 401 auth failure -> fail-fast (0 retries) -> fallback to google
          resetCircuitBreakers();
          resetAllKeyPools();
          customMode = "401";
          customHits = 0;
          googleHits = 0;
          const res401 = await executeWithRoutingChain({
            role: "orchestrator",
            routing,
            startTier: "standard",
            escalate: false,
            baseDelayMs: 5,
            sleep: async () => {},
            execute: async ({ providerId }) => callHttp(providerId),
          });
          assert.equal(customHits, 1); // Fail-fast: 0 retries
          assert.equal(googleHits, 1);
          assert.equal(res401.providerId, "google");
          assert.equal(res401.fallbacksUsed, 1);
          assert.equal(getCircuitBreakerState("custom").state, "open");
          assert.ok(!JSON.stringify(res401.history).includes(customSentinel));
          assert.ok(!JSON.stringify(res401.history).includes(googleSentinel));

          const nextChain = resolveExecutionChain("orchestrator", routing, {
            startTier: "standard",
            escalate: false,
          });
          assert.ok(
            nextChain.skipped.some(
              (s) => s.model === "custom/default" && s.reason === "circuit_open",
            ),
          );
        },
      );
    } finally {
      await Promise.all([customStub.close(), googleStub.close()]);
    }
  });

  // 15. rate_limit (429) honors Retry-After and uses longer default backoff
  await test("rate_limit (429) honors Retry-After and uses longer default backoff", async () => {
    await withEnvAsync(
      {
        OPENAI_API_KEY: "sk-openai-rate-limited",
      },
      async () => {
        const routing = getDefaultModelRouting();
        routing.synthesizer.defaultTier = "standard";
        routing.synthesizer.tiers.standard = {
          model: "openai/gpt-6.2-sol",
          maxRetries: 2,
          fallback: [],
        };

        // Case A: explicit Retry-After header takes precedence
        const headerDelays: number[] = [];
        let callsA = 0;
        const resA = await executeWithRoutingChain({
          role: "synthesizer",
          routing,
          startTier: "standard",
          escalate: false,
          sleep: async (ms) => {
            headerDelays.push(ms);
          },
          execute: async () => {
            callsA += 1;
            if (callsA === 1) {
              const err = new Error("429 Too Many Requests");
              (err as { statusCode?: number; responseHeaders?: Record<string, string> }).statusCode = 429;
              (err as { statusCode?: number; responseHeaders?: Record<string, string> }).responseHeaders = {
                "retry-after": "5",
              };
              throw err;
            }
            if (callsA === 2) {
              const err = new Error("Quota exceeded. Please retry in 2.5s.");
              (err as { statusCode?: number }).statusCode = 429;
              throw err;
            }
            return "ok-after-retry-after";
          },
        });
        assert.equal(resA.value, "ok-after-retry-after");
        assert.deepEqual(headerDelays, [5000, 2500]);

        // Case B: no Retry-After and no custom baseDelayMs => 2000ms, 4000ms
        resetCircuitBreakers();
        resetAllKeyPools();
        const defaultDelays: number[] = [];
        let callsB = 0;
        const resB = await executeWithRoutingChain({
          role: "synthesizer",
          routing,
          startTier: "standard",
          escalate: false,
          sleep: async (ms) => {
            defaultDelays.push(ms);
          },
          execute: async () => {
            callsB += 1;
            if (callsB <= 2) {
              const err = new Error("429 Too Many Requests");
              (err as { statusCode?: number }).statusCode = 429;
              throw err;
            }
            return "ok-after-default-backoff";
          },
        });
        assert.equal(resB.value, "ok-after-default-backoff");
        assert.deepEqual(defaultDelays, [2000, 4000]);
      },
    );
  });

  console.log(`\nAll ${passed} model routing & provider control plane tests passed.\n`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
