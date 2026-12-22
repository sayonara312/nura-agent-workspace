import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

// Isolate SQLite DB, env file, vault file, and config BEFORE importing route/db modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-cp-test-"));
const tempDbPath = path.join(tempDir, "cp.db");
const tempEnvPath = path.join(tempDir, ".env.local");
const tempVaultPath = path.join(tempDir, "secrets.vault.json");
const tempModelCfgPath = path.join(tempDir, "models.config.json");
const VALID_MASTER_KEY_HEX = crypto.randomBytes(32).toString("hex");
const VALID_MASTER_KEY_B64 = crypto.randomBytes(32).toString("base64");

process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;
process.env.NURA_ENV_LOCAL_PATH = tempEnvPath;
process.env.NURA_VAULT_PATH = tempVaultPath;
process.env.MODEL_CONFIG_PATH = tempModelCfgPath;
delete process.env.SECRET_STORE_MODE;
delete process.env.NURA_VAULT_MASTER_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GOOGLE_API_KEY;
delete process.env.OPENROUTER_API_KEY;
delete process.env.OLLAMA_BASE_URL;
delete process.env.CUSTOM_LLM_API_KEY;
delete process.env.CUSTOM_LLM_BASE_URL;
delete process.env.TAVILY_API_KEY;
delete process.env.FIRECRAWL_API_KEY;
delete process.env.INNGEST_EVENT_KEY;
delete process.env.INNGEST_EVENT_URL;
delete process.env.TRIGGER_SECRET_KEY;
delete process.env.TRIGGER_API_URL;

async function runTests() {
  const { listAuditLogs } = await import("@/db/governance-repository");
  const { ensureDbInitialized } = await import("@/db/index");
  const {
    getAllAllowedEnvVars,
    getCredentialDefinition,
    listCredentialDefinitions,
    listCredentialStatuses,
    probeCredentialWithOverrides,
    resolveCredentialOrigin,
  } = await import("./credentials");
  const {
    getDefaultModelRouting,
    modelRoutingSchema,
    validateRoutingPreFlight,
  } = await import("./config");
  const { upsertProviderEnvVars } = await import("./env-store");
  const {
    clearProbeCache,
    getCircuitBreakerState,
    probeWithOverrides,
    recordProviderFailure,
    redactSecrets,
    resetCircuitBreaker,
    resetCircuitBreakers,
  } = await import("./registry");
  const {
    SecretVaultError,
    decryptSecret,
    encryptSecret,
    hydrateVaultSecrets,
    resetVaultHydrationForTest,
    resolveSecretSource,
    resolveSecretStoreMode,
    upsertVaultSecrets,
  } = await import("./secret-vault");
  const { ensureTelemetryHydrated } = await import("@/db/telemetry-bootstrap");
  const { buildReadinessPayload } = await import("@/mastra/governance/readiness");
  const modelsRoute = await import("@/app/api/models/route");

  await ensureDbInitialized();

  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed += 1;
    console.log(`PASS | ${name}`);
  }

  console.log("\n=== Provider & Secret Control Plane Contract Tests ===");

  // 1. Unified Registry parity
  await test("Unified Credential Registry exposes 10 credentials (6 LLM + 2 tools + 2 queue)", () => {
    const defs = listCredentialDefinitions();
    assert.equal(defs.length, 10);
    assert.equal(defs.filter((d) => d.category === "llm").length, 6);
    assert.equal(defs.filter((d) => d.category === "tools").length, 2);
    assert.equal(defs.filter((d) => d.category === "queue").length, 2);

    const allowed = getAllAllowedEnvVars();
    for (const expected of [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "GOOGLE_API_KEY",
      "OPENROUTER_API_KEY",
      "OLLAMA_BASE_URL",
      "CUSTOM_LLM_API_KEY",
      "CUSTOM_LLM_BASE_URL",
      "TAVILY_API_KEY",
      "FIRECRAWL_API_KEY",
      "INNGEST_EVENT_KEY",
      "INNGEST_EVENT_URL",
      "TRIGGER_SECRET_KEY",
      "TRIGGER_API_URL",
    ]) {
      assert.ok(allowed.has(expected), `Missing ${expected} in allowlist`);
    }
    assert.ok(getCredentialDefinition("tavily"));
    assert.ok(getCredentialDefinition("firecrawl"));
    assert.ok(getCredentialDefinition("inngest"));
    assert.ok(getCredentialDefinition("trigger"));
  });

  // 2. Redaction covers non-LLM secrets + draft keys
  await test("redactSecrets scrubs non-LLM env secrets, prefixes, and draft keys", () => {
    process.env.TAVILY_API_KEY = "tvly-secret-test-999999";
    process.env.FIRECRAWL_API_KEY = "fc-secret-test-888888";
    process.env.INNGEST_EVENT_KEY = "inngest-evt-777777777";
    process.env.TRIGGER_SECRET_KEY = "tr_dev_6666666666666";
    const draftKey = "draft-super-secret-value-12345";
    try {
      const msg = [
        process.env.TAVILY_API_KEY,
        process.env.FIRECRAWL_API_KEY,
        process.env.INNGEST_EVENT_KEY,
        process.env.TRIGGER_SECRET_KEY,
        draftKey,
      ].join(" | ");
      const scrubbed = redactSecrets(msg, [draftKey]);
      assert.ok(!scrubbed.includes("tvly-secret-test-999999"));
      assert.ok(!scrubbed.includes("fc-secret-test-888888"));
      assert.ok(!scrubbed.includes("inngest-evt-777777777"));
      assert.ok(!scrubbed.includes("tr_dev_6666666666666"));
      assert.ok(!scrubbed.includes(draftKey));
      assert.ok(scrubbed.includes("[REDACTED_DRAFT]"));
    } finally {
      delete process.env.TAVILY_API_KEY;
      delete process.env.FIRECRAWL_API_KEY;
      delete process.env.INNGEST_EVENT_KEY;
      delete process.env.TRIGGER_SECRET_KEY;
    }
  });

  // 3. probeWithOverrides zero side-effect + raw-key redaction
  await test("probeWithOverrides has zero side effects and redacts raw draft key", async () => {
    resetCircuitBreakers();
    clearProbeCache();
    const draftKey = "sk-draft-never-leak-987654321";
    const envBefore = process.env.OPENAI_API_KEY;

    // 3a. Network error echoing raw draft key
    const errProbe = await probeWithOverrides({
      providerId: "openai",
      apiKey: draftKey,
      fetchImpl: async () => {
        throw new Error(`Upstream rejected token ${draftKey}`);
      },
    });
    assert.equal(errProbe.status, "unhealthy");
    assert.equal(errProbe.errorClass, "network");
    assert.equal(errProbe.cached, false);
    assert.ok(
      !errProbe.errorMessage?.includes(draftKey),
      `Draft key leaked: ${errProbe.errorMessage}`,
    );

    // 3b. HTTP 401 auth error must NOT open circuit breaker
    const authProbe = await probeWithOverrides({
      providerId: "openai",
      apiKey: draftKey,
      fetchImpl: async () => new Response("unauthorized", { status: 401 }),
    });
    assert.equal(authProbe.status, "unhealthy");
    assert.equal(authProbe.errorClass, "auth");
    assert.equal(authProbe.httpStatus, 401);

    // 3c. Invalid URL scheme rejected without fetch
    const badUrlProbe = await probeWithOverrides({
      providerId: "custom",
      baseUrl: "file:///etc/passwd",
      fetchImpl: async () => {
        throw new Error("should not call fetch");
      },
    });
    assert.equal(badUrlProbe.errorClass, "invalid_url");

    // 3d. Verify zero mutation to process.env, disk, and circuit breaker
    assert.equal(process.env.OPENAI_API_KEY, envBefore);
    assert.equal(fs.existsSync(tempEnvPath), false);
    assert.equal(fs.existsSync(tempVaultPath), false);
    const cb = getCircuitBreakerState("openai");
    assert.equal(cb.state, "closed");
    assert.equal(cb.consecutiveFailures, 0);
  });

  // 4. AES-256-GCM round-trip + tamper 1 bit fail-closed
  await test("AES-256-GCM encrypt/decrypt round-trips and fails closed on 1-bit tamper", () => {
    const key = Buffer.from(VALID_MASTER_KEY_HEX, "hex");
    const secret = "sk-vault-roundtrip-secret-abc123";
    const entry = encryptSecret(secret, key);
    assert.equal(decryptSecret(entry, key), secret);

    const rawBytes = Buffer.from(entry.ciphertext, "base64");
    rawBytes[0] ^= 0x01; // Flip 1 bit
    assert.throws(
      () =>
        decryptSecret({ ...entry, ciphertext: rawBytes.toString("base64") }, key),
      SecretVaultError,
    );

    const wrongKey = Buffer.from(VALID_MASTER_KEY_B64, "base64");
    assert.throws(() => decryptSecret(entry, wrongKey), SecretVaultError);
  });

  // 5. Missing/invalid master key & mode fail-closed
  await test("Vault fails closed on missing/invalid NURA_VAULT_MASTER_KEY or SECRET_STORE_MODE", () => {
    process.env.SECRET_STORE_MODE = "invalid_mode";
    assert.throws(() => resolveSecretStoreMode(), SecretVaultError);

    process.env.SECRET_STORE_MODE = "vault";
    delete process.env.NURA_VAULT_MASTER_KEY;
    assert.throws(
      () => upsertVaultSecrets(new Map([["TAVILY_API_KEY", "tvly-should-not-write"]])),
      SecretVaultError,
    );
    assert.equal(fs.existsSync(tempVaultPath), false);

    process.env.NURA_VAULT_MASTER_KEY = "too-short";
    assert.throws(
      () => upsertVaultSecrets(new Map([["TAVILY_API_KEY", "tvly-should-not-write"]])),
      SecretVaultError,
    );
    assert.equal(fs.existsSync(tempVaultPath), false);
    delete process.env.SECRET_STORE_MODE;
    delete process.env.NURA_VAULT_MASTER_KEY;
  });

  // 6. Vault mode writes 0 plaintext bytes on disk + reports source: "vault"
  await test("upsertProviderEnvVars in vault mode writes 0 plaintext bytes to disk", () => {
    process.env.SECRET_STORE_MODE = "vault";
    process.env.NURA_VAULT_MASTER_KEY = VALID_MASTER_KEY_HEX;
    const rawTavily = "tvly-vault-never-plaintext-424242";
    try {
      const res = upsertProviderEnvVars("tavily", { apiKey: rawTavily });
      assert.equal(res.storeMode, "vault");
      assert.deepEqual(res.updatedFields, ["apiKey"]);
      assert.equal(process.env.TAVILY_API_KEY, rawTavily);
      assert.equal(fs.existsSync(tempVaultPath), true);
      const diskContent = fs.readFileSync(tempVaultPath, "utf8");
      assert.ok(!diskContent.includes(rawTavily), "Plaintext secret found in vault file!");
      assert.equal(resolveSecretSource("TAVILY_API_KEY"), "vault");

      const statuses = listCredentialStatuses();
      const tavilyStatus = statuses.find((s) => s.id === "tavily");
      assert.ok(tavilyStatus);
      assert.equal(tavilyStatus.configured, true);
      assert.equal(tavilyStatus.source, "vault");
      assert.ok(tavilyStatus.keyHint && !tavilyStatus.keyHint.includes("never-plaintext"));
      assert.ok(!JSON.stringify(statuses).includes(rawTavily));

      // Clear removes from vault + process.env
      const clearRes = upsertProviderEnvVars("tavily", { apiKey: null });
      assert.deepEqual(clearRes.clearedFields, ["apiKey"]);
      assert.equal(process.env.TAVILY_API_KEY, undefined);
      assert.equal(resolveSecretSource("TAVILY_API_KEY"), "unset");
    } finally {
      delete process.env.SECRET_STORE_MODE;
      delete process.env.NURA_VAULT_MASTER_KEY;
      delete process.env.TAVILY_API_KEY;
    }
  });

  // 7. API Route RBAC + Audit Log + Zero Plaintext Leak
  await test("POST /api/models enforces admin RBAC for test_connection and configure_provider", async () => {
    const draftSecret = "tvly-rbac-secret-must-not-leak-000";

    // Viewer denied test_connection
    const reqTestDenied = new NextRequest("http://localhost/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nura-role": "viewer" },
      body: JSON.stringify({
        action: "test_connection",
        providerId: "openai",
        apiKey: draftSecret,
      }),
    });
    const resTestDenied = await modelsRoute.POST(reqTestDenied);
    assert.equal(resTestDenied.status, 403);
    assert.ok(!(await resTestDenied.text()).includes(draftSecret));

    // Viewer denied configure_provider (non-LLM tavily)
    const reqCfgDenied = new NextRequest("http://localhost/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nura-role": "viewer" },
      body: JSON.stringify({
        action: "configure_provider",
        providerId: "tavily",
        apiKey: draftSecret,
      }),
    });
    const resCfgDenied = await modelsRoute.POST(reqCfgDenied);
    assert.equal(resCfgDenied.status, 403);
    assert.ok(!(await resCfgDenied.text()).includes(draftSecret));

    // Admin configures tavily in env mode
    const reqCfgAdmin = new NextRequest("http://localhost/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nura-role": "admin" },
      body: JSON.stringify({
        action: "configure_provider",
        providerId: "tavily",
        apiKey: draftSecret,
        probeAfterSave: false,
      }),
    });
    const resCfgAdmin = await modelsRoute.POST(reqCfgAdmin);
    assert.equal(resCfgAdmin.status, 200);
    const adminBodyText = await resCfgAdmin.text();
    assert.ok(!adminBodyText.includes(draftSecret), "API response leaked plaintext secret!");
    const adminJson = JSON.parse(adminBodyText) as {
      secretStoreMode: string;
      credentials: Array<{ id: string; configured: boolean; source: string }>;
    };
    assert.equal(adminJson.secretStoreMode, "env");
    assert.equal(adminJson.credentials.length, 10);
    assert.equal(
      adminJson.credentials.find((c) => c.id === "tavily")?.configured,
      true,
    );

    const audits = await listAuditLogs(20);
    const serializedAudits = JSON.stringify(audits);
    assert.ok(!serializedAudits.includes(draftSecret), "audit_logs leaked plaintext secret!");
    assert.ok(audits.some((a) => a.action === "models.test_connection_denied"));
    assert.ok(audits.some((a) => a.action === "models.provider_config_denied"));
    assert.ok(audits.some((a) => a.action === "models.provider_configured"));
  });

  // 8. hydrateVaultSecrets no-op in env mode & fail-closed on missing/invalid master key
  await test("hydrateVaultSecrets is no-op in env mode and fails closed on missing/invalid master key", () => {
    delete process.env.SECRET_STORE_MODE;
    delete process.env.NURA_VAULT_MASTER_KEY;
    resetVaultHydrationForTest();
    assert.deepEqual(hydrateVaultSecrets(), {
      mode: "env",
      hydratedKeys: [],
      skippedKeys: [],
    });

    process.env.SECRET_STORE_MODE = "env";
    assert.deepEqual(hydrateVaultSecrets(), {
      mode: "env",
      hydratedKeys: [],
      skippedKeys: [],
    });

    process.env.SECRET_STORE_MODE = "vault";
    resetVaultHydrationForTest();
    assert.throws(() => hydrateVaultSecrets(), SecretVaultError);

    process.env.NURA_VAULT_MASTER_KEY = "invalid-key";
    resetVaultHydrationForTest();
    assert.throws(() => hydrateVaultSecrets(), SecretVaultError);

    delete process.env.SECRET_STORE_MODE;
    delete process.env.NURA_VAULT_MASTER_KEY;
  });

  // 9. Restart simulation + precedence (env wins over vault) + idempotency
  await test("hydrateVaultSecrets restores vault secrets after restart, respects env precedence, and is idempotent", () => {
    process.env.SECRET_STORE_MODE = "vault";
    process.env.NURA_VAULT_MASTER_KEY = VALID_MASTER_KEY_HEX;
    const rawTavily = "tvly-restart-hydrate-secret-111111";
    const rawOpenAiVault = "sk-restart-vault-openai-222222";
    const rawOpenAiEnv = "sk-explicit-env-override-333333";
    try {
      resetVaultHydrationForTest();
      upsertVaultSecrets(
        new Map([
          ["TAVILY_API_KEY", rawTavily],
          ["OPENAI_API_KEY", rawOpenAiVault],
        ]),
      );

      // Verify 0 plaintext on disk
      const diskContent = fs.readFileSync(tempVaultPath, "utf8");
      assert.ok(!diskContent.includes(rawTavily));
      assert.ok(!diskContent.includes(rawOpenAiVault));

      // Simulate process restart: clear secrets from process.env and reset guard
      delete process.env.TAVILY_API_KEY;
      process.env.OPENAI_API_KEY = rawOpenAiEnv; // Explicit env override must win
      resetVaultHydrationForTest();

      const first = hydrateVaultSecrets();
      assert.equal(first.mode, "vault");
      assert.deepEqual(first.hydratedKeys, ["TAVILY_API_KEY"]);
      assert.deepEqual(first.skippedKeys, ["OPENAI_API_KEY"]);
      assert.equal(process.env.TAVILY_API_KEY, rawTavily);
      assert.equal(process.env.OPENAI_API_KEY, rawOpenAiEnv);

      // Idempotent second call must not overwrite newly deleted env var
      delete process.env.TAVILY_API_KEY;
      const second = hydrateVaultSecrets();
      assert.deepEqual(second, first);
      assert.equal(process.env.TAVILY_API_KEY, undefined);
    } finally {
      resetVaultHydrationForTest();
      delete process.env.SECRET_STORE_MODE;
      delete process.env.NURA_VAULT_MASTER_KEY;
      delete process.env.TAVILY_API_KEY;
      delete process.env.OPENAI_API_KEY;
    }
  });

  // 10. Fail-closed on 1-bit tamper in secrets.vault.json before hydrate (atomic + via bootstrap)
  await test("hydrateVaultSecrets and ensureTelemetryHydrated fail closed atomically on 1-bit vault tamper", async () => {
    process.env.SECRET_STORE_MODE = "vault";
    process.env.NURA_VAULT_MASTER_KEY = VALID_MASTER_KEY_HEX;
    const rawFirst = "tvly-tamper-first-secret-444444";
    const rawSecond = "fc-tamper-second-secret-555555";
    try {
      upsertVaultSecrets(
        new Map([
          ["TAVILY_API_KEY", rawFirst],
          ["FIRECRAWL_API_KEY", rawSecond],
        ]),
      );

      // Tamper 1 bit in the second entry's ciphertext
      const vaultJson = JSON.parse(fs.readFileSync(tempVaultPath, "utf8")) as {
        version: 1;
        entries: Record<string, { iv: string; tag: string; ciphertext: string; updatedAt: string }>;
      };
      const ct = Buffer.from(vaultJson.entries.FIRECRAWL_API_KEY.ciphertext, "base64");
      ct[0] ^= 0x01;
      vaultJson.entries.FIRECRAWL_API_KEY.ciphertext = ct.toString("base64");
      fs.writeFileSync(tempVaultPath, JSON.stringify(vaultJson, null, 2) + "\n", "utf8");

      delete process.env.TAVILY_API_KEY;
      delete process.env.FIRECRAWL_API_KEY;
      resetVaultHydrationForTest();

      let caughtError: unknown = null;
      try {
        await ensureTelemetryHydrated();
      } catch (err) {
        caughtError = err;
      }
      assert.ok(caughtError instanceof SecretVaultError);
      assert.ok(!caughtError.message.includes(rawFirst));
      assert.ok(!caughtError.message.includes(rawSecond));
      assert.ok(!caughtError.message.includes(VALID_MASTER_KEY_HEX));
      // Atomic: first valid entry must NOT have been applied to process.env
      assert.equal(process.env.TAVILY_API_KEY, undefined);
      assert.equal(process.env.FIRECRAWL_API_KEY, undefined);
    } finally {
      resetVaultHydrationForTest();
      delete process.env.SECRET_STORE_MODE;
      delete process.env.NURA_VAULT_MASTER_KEY;
      delete process.env.TAVILY_API_KEY;
      delete process.env.FIRECRAWL_API_KEY;
      if (fs.existsSync(tempVaultPath)) {
        fs.unlinkSync(tempVaultPath);
      }
    }
  });

  // 11. GET /api/readiness reflects secretStoreMode + 10 credentials with zero plaintext leak
  await test("GET /api/readiness exposes secretStoreMode and 10 masked credentials without leaking secrets", async () => {
    process.env.SECRET_STORE_MODE = "vault";
    process.env.NURA_VAULT_MASTER_KEY = VALID_MASTER_KEY_HEX;
    const rawTavily = "tvly-readiness-never-leak-777777";
    const rawFirecrawl = "fc-readiness-never-leak-888888";
    try {
      upsertVaultSecrets(
        new Map([
          ["TAVILY_API_KEY", rawTavily],
          ["FIRECRAWL_API_KEY", rawFirecrawl],
        ]),
      );
      delete process.env.TAVILY_API_KEY;
      delete process.env.FIRECRAWL_API_KEY;
      resetVaultHydrationForTest();

      const payload = await buildReadinessPayload();
      const bodyText = JSON.stringify(payload);
      assert.ok(!bodyText.includes(rawTavily), "GET /api/readiness leaked TAVILY_API_KEY!");
      assert.ok(!bodyText.includes(rawFirecrawl), "GET /api/readiness leaked FIRECRAWL_API_KEY!");
      assert.ok(!bodyText.includes(VALID_MASTER_KEY_HEX), "GET /api/readiness leaked master key!");

      assert.equal(payload.secretStoreMode, "vault");
      assert.equal(payload.credentials.length, 10);
      const tavily = payload.credentials.find((c) => c.id === "tavily");
      assert.ok(tavily);
      assert.equal(tavily.configured, true);
      assert.equal(tavily.source, "vault");
      assert.ok(tavily.keyHint && !tavily.keyHint.includes("readiness-never-leak"));
    } finally {
      resetVaultHydrationForTest();
      delete process.env.SECRET_STORE_MODE;
      delete process.env.NURA_VAULT_MASTER_KEY;
      delete process.env.TAVILY_API_KEY;
      delete process.env.FIRECRAWL_API_KEY;
    }
  });

  // 12. Secret origin detection (vault | env_file | os_env | unset)
  await test("resolveCredentialOrigin distinguishes vault, env_file, os_env, and unset", () => {
    delete process.env.SECRET_STORE_MODE;
    delete process.env.NURA_VAULT_MASTER_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;

    // unset
    assert.equal(resolveCredentialOrigin("OPENAI_API_KEY"), "unset");

    // os_env (set in process.env only, not in .env.local)
    process.env.ANTHROPIC_API_KEY = "sk-ant-os-only-123456";
    assert.equal(resolveCredentialOrigin("ANTHROPIC_API_KEY"), "os_env");

    // env_file (written via upsertProviderEnvVars in env mode)
    upsertProviderEnvVars("openai", { apiKey: "sk-openai-file-654321" });
    assert.equal(resolveCredentialOrigin("OPENAI_API_KEY"), "env_file");

    // cleanup
    upsertProviderEnvVars("openai", { apiKey: null });
    delete process.env.ANTHROPIC_API_KEY;
    assert.equal(resolveCredentialOrigin("OPENAI_API_KEY"), "unset");
    assert.equal(resolveCredentialOrigin("ANTHROPIC_API_KEY"), "unset");
  });

  // 13. Breaker reset RBAC + auto-reset on configure_provider
  await test("reset_breaker enforces admin RBAC and configure_provider auto-resets open breaker", async () => {
    resetCircuitBreakers();
    recordProviderFailure("anthropic", "auth");
    assert.equal(getCircuitBreakerState("anthropic").state, "open");

    // Viewer denied reset_breaker
    const deniedReq = new NextRequest("http://localhost/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nura-role": "viewer" },
      body: JSON.stringify({ action: "reset_breaker", providerId: "anthropic" }),
    });
    const deniedRes = await modelsRoute.POST(deniedReq);
    assert.equal(deniedRes.status, 403);
    assert.equal(getCircuitBreakerState("anthropic").state, "open");

    // Admin allowed reset_breaker
    const okReq = new NextRequest("http://localhost/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nura-role": "admin" },
      body: JSON.stringify({ action: "reset_breaker", providerId: "anthropic" }),
    });
    const okRes = await modelsRoute.POST(okReq);
    assert.equal(okRes.status, 200);
    assert.equal(getCircuitBreakerState("anthropic").state, "closed");

    // Re-open breaker and verify unit resetCircuitBreaker helper clears it
    recordProviderFailure("anthropic", "auth");
    assert.equal(getCircuitBreakerState("anthropic").state, "open");
    const resetSnap = resetCircuitBreaker("anthropic");
    assert.equal(resetSnap.state, "closed");
    assert.equal(resetSnap.consecutiveFailures, 0);

    // Re-open breaker and verify configure_provider auto-resets it
    recordProviderFailure("anthropic", "auth");
    assert.equal(getCircuitBreakerState("anthropic").state, "open");
    const cfgReq = new NextRequest("http://localhost/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nura-role": "admin" },
      body: JSON.stringify({
        action: "configure_provider",
        providerId: "anthropic",
        apiKey: null,
        probeAfterSave: false,
      }),
    });
    const cfgRes = await modelsRoute.POST(cfgReq);
    assert.equal(cfgRes.status, 200);
    assert.equal(getCircuitBreakerState("anthropic").state, "closed");
  });

  // 14. 10/10 dry-run probe covers all 4 non-LLM credentials (zero side effect + redaction)
  await test("probeCredentialWithOverrides probes tools & queues cleanly with zero side effects", async () => {
    const draft = "secret-tool-queue-draft-999111";

    for (const id of ["tavily", "firecrawl", "inngest", "trigger"] as const) {
      // Healthy probe
      const okProbe = await probeCredentialWithOverrides({
        credentialId: id,
        apiKey: draft,
        fetchImpl: async () => new Response("{}", { status: id === "tavily" ? 422 : 200 }),
      });
      assert.equal(okProbe.status, "healthy", `Expected healthy probe for ${id}`);
      assert.equal(okProbe.cached, false);

      // Auth error redacts draft key
      const errProbe = await probeCredentialWithOverrides({
        credentialId: id,
        apiKey: draft,
        fetchImpl: async () => {
          throw new Error(`Rejected ${draft}`);
        },
      });
      assert.equal(errProbe.status, "unhealthy");
      assert.ok(!errProbe.errorMessage?.includes(draft), `Draft leaked for ${id}`);
    }

    // Invalid URL rejected for queue providers
    const badUrl = await probeCredentialWithOverrides({
      credentialId: "inngest",
      apiKey: draft,
      baseUrl: "ftp://evil.local",
      fetchImpl: async () => {
        throw new Error("should not call fetch");
      },
    });
    assert.equal(badUrl.errorClass, "invalid_url");

    // Control characters rejected
    const badCtrl = await probeCredentialWithOverrides({
      credentialId: "tavily",
      apiKey: "valid\ninjection",
      fetchImpl: async () => {
        throw new Error("should not call fetch");
      },
    });
    assert.equal(badCtrl.errorClass, "invalid_request");
  });

  // 15. 12/12 routing slots Zod bounds + pre-flight validation gate
  await test("tierModelConfigSchema bounds and validateRoutingPreFlight scan all 12/12 slots", () => {
    resetCircuitBreakers();
    const base = getDefaultModelRouting();

    // Valid runtime params accepted
    const valid = structuredClone(base);
    valid.orchestrator.tiers.standard.temperature = 0.3;
    valid.orchestrator.tiers.standard.maxTokens = 4096;
    valid.orchestrator.tiers.standard.timeoutMs = 30_000;
    assert.equal(modelRoutingSchema.safeParse(valid).success, true);

    // Out-of-bounds runtime params rejected
    const badTemp = structuredClone(base);
    badTemp.orchestrator.tiers.standard.temperature = 2.5;
    assert.equal(modelRoutingSchema.safeParse(badTemp).success, false);

    const badTokens = structuredClone(base);
    badTokens.researcher.tiers.fast.maxTokens = 10;
    assert.equal(modelRoutingSchema.safeParse(badTokens).success, false);

    const badTimeout = structuredClone(base);
    badTimeout.critic.tiers.deep.timeoutMs = 500;
    assert.equal(modelRoutingSchema.safeParse(badTimeout).success, false);

    // Pre-flight scans all 12 slots and flags dead chains when 0 keys set
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    const deadReport = validateRoutingPreFlight(base);
    assert.equal(deadReport.checkedSlots, 12);
    assert.equal(deadReport.ok, false);
    assert.equal(deadReport.errors.length, 4);

    // With Google configured and Google-only routing, pre-flight passes 0 errors
    process.env.GOOGLE_API_KEY = "AIza-preflight-test-key";
    try {
      const googleOnly = structuredClone(base);
      for (const role of ["orchestrator", "researcher", "critic", "synthesizer"] as const) {
        googleOnly[role].tiers.fast.model = "google/gemini-3.5-flash-lite";
        googleOnly[role].tiers.standard.model = "google/gemini-3.8-flash";
        googleOnly[role].tiers.deep.model = "google/gemini-3.8-flash";
      }
      const okReport = validateRoutingPreFlight(googleOnly);
      assert.equal(okReport.checkedSlots, 12);
      assert.equal(okReport.ok, true);
      assert.equal(okReport.errors.length, 0);
      assert.equal(okReport.warnings.length, 0);
    } finally {
      delete process.env.GOOGLE_API_KEY;
    }
  });

  console.log(`\nALL ${passed} CONTROL-PLANE CONTRACT TESTS PASSED.\n`);
}

runTests()
  .catch((err) => {
    console.error("Control-plane contract test failed:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows file-handle cleanup races on temp SQLite DB
    }
  });
