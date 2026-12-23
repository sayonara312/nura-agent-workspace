import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  buildMessageCatalog,
  getExtraPlaceholders,
  type LocaleMeta,
} from "./overrides";
import {
  addCustomLocale,
  bulkImportI18nLocale,
  I18nValidationError,
  I18nVersionConflictError,
  loadI18nOverrides,
} from "./store";
import {
  selectEntriesToTranslate,
  translateEntries,
  validateTranslationCandidate,
} from "./translate";

const jaLocale: LocaleMeta = {
  code: "ja",
  label: "JA",
  nativeName: "日本語",
  intlLocale: "ja-JP",
  fallbackLocale: "en",
  enabled: true,
  builtIn: false,
};

async function runTests() {
  const catalog = buildMessageCatalog();
  const templateEntry = catalog.find(
    (e) => e.key === "connections.probeSummary",
  );
  assert.ok(templateEntry, "Expected template entry connections.probeSummary");

  const stringEntry = catalog.find((e) => e.key === "nav.chat");
  assert.ok(stringEntry, "Expected string entry nav.chat");

  const arrayEntry = catalog.find((e) => e.kind === "array");

  // 1. Placeholder preservation validation (missing AND unexpected extra tokens)
  {
    const bad = validateTranslationCandidate(
      templateEntry,
      "プローブ: {active} 個が稼働中",
    );
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.match(bad.reason, /\{tools\}/);
    }

    const extra = validateTranslationCandidate(
      templateEntry,
      "プローブ: {active} · {tools} · {invented}",
    );
    assert.equal(extra.ok, false);
    if (!extra.ok) {
      assert.match(extra.reason, /\{invented\}/);
    }
    assert.deepEqual(
      getExtraPlaceholders(
        "connections.probeSummary",
        "Probe: {active} {tools} {bogus}",
      ),
      ["bogus"],
    );

    const good = validateTranslationCandidate(
      templateEntry,
      "プローブ: {active} 個が稼働中 · {tools} 個のツールを検出",
    );
    assert.equal(good.ok, true);
  }

  // 2. Empty, type mismatch, and max-length bounds
  {
    assert.equal(validateTranslationCandidate(stringEntry, "   ").ok, false);
    assert.equal(
      validateTranslationCandidate(stringEntry, ["Chat"]).ok,
      false,
    );
    assert.equal(
      validateTranslationCandidate(stringEntry, "x".repeat(2001)).ok,
      false,
    );
    const trimmed = validateTranslationCandidate(stringEntry, "  チャット  ");
    assert.equal(trimmed.ok, true);
    if (trimmed.ok) assert.equal(trimmed.value, "チャット");
  }

  // 3. Array validation (if catalog has an array entry)
  if (arrayEntry) {
    assert.equal(validateTranslationCandidate(arrayEntry, "not-array").ok, false);
    assert.equal(validateTranslationCandidate(arrayEntry, []).ok, false);
    const expectedLen =
      arrayEntry.defaults.en.length || arrayEntry.defaults.vi.length;
    if (expectedLen > 1) {
      assert.equal(
        validateTranslationCandidate(arrayEntry, ["only-one"]).ok,
        false,
      );
    }
    const validArr = Array.from({ length: expectedLen }, (_, i) => `item-${i}`);
    assert.equal(validateTranslationCandidate(arrayEntry, validArr).ok, true);
  }

  // 4. Selection never overwrites customized keys unless requested
  {
    const { selected } = selectEntriesToTranslate({
      entries: [stringEntry, templateEntry],
      targetLocale: jaLocale,
      overrides: {
        ja: {
          "nav.chat": "カスタムチャット",
          "connections.probeSummary": "missing placeholders",
        },
      },
      mode: "missing",
    });
    assert.deepEqual(
      selected.map((e) => e.key),
      ["connections.probeSummary"],
      "Should skip valid customized key and include template with missing placeholders",
    );

    const explicitSkip = selectEntriesToTranslate({
      entries: [stringEntry],
      targetLocale: jaLocale,
      overrides: { ja: { "nav.chat": "カスタムチャット" } },
      mode: "keys",
      keys: ["nav.chat"],
      overwriteCustomized: false,
    });
    assert.equal(explicitSkip.selected.length, 0);
    assert.equal(explicitSkip.skippedCustomizedCount, 1);

    const explicitOverwrite = selectEntriesToTranslate({
      entries: [stringEntry],
      targetLocale: jaLocale,
      overrides: { ja: { "nav.chat": "カスタムチャット" } },
      mode: "keys",
      keys: ["nav.chat"],
      overwriteCustomized: true,
    });
    assert.equal(explicitOverwrite.selected.length, 1);
  }

  // 5. Batching + retry-once recovery + persistent failure isolation
  {
    let calls = 0;
    const result = await translateEntries({
      targetLocale: jaLocale,
      sourceLocale: "both",
      entries: [stringEntry, templateEntry],
      batchSize: 25,
      concurrency: 1,
      executor: async ({ entries, retryHints }) => {
        calls += 1;
        if (calls === 1) {
          // Return good string, bad template missing {tools}
          const translations: Record<string, string | string[]> = {
            "nav.chat": "チャット",
            "connections.probeSummary": "プローブ: {active}",
          };
          return {
            model: "mock/fast-model",
            translations,
          };
        }
        // Second call must be retry for ONLY the invalid key with hint
        assert.equal(entries.length, 1);
        assert.equal(entries[0].key, "connections.probeSummary");
        assert.ok(retryHints?.["connections.probeSummary"]?.includes("{tools}"));
        const translations: Record<string, string | string[]> = {
          "connections.probeSummary": "プローブ: {active} · {tools}",
        };
        return {
          model: "mock/fast-model",
          translations,
        };
      },
    });
    assert.equal(calls, 2);
    assert.equal(result.retriedCount, 1);
    assert.equal(result.suggestions["nav.chat"], "チャット");
    assert.equal(
      result.suggestions["connections.probeSummary"],
      "プローブ: {active} · {tools}",
    );
    assert.equal(result.failedKeys.length, 0);
    assert.equal(result.model, "mock/fast-model");
  }

  // Out-of-batch hallucinated keys must never enter suggestions
  {
    const res = await translateEntries({
      targetLocale: jaLocale,
      sourceLocale: "en",
      entries: [stringEntry],
      executor: async () => ({
        model: "mock/fast-model",
        translations: {
          "nav.chat": "チャット",
          "rogue.extraKey": "should be dropped",
        },
      }),
    });
    assert.deepEqual(Object.keys(res.suggestions), ["nav.chat"]);
    assert.equal(res.retriedCount, 0);
    assert.equal(res.failedKeys.length, 0);
  }

  // Persistent failure stays in failedKeys and never enters suggestions
  {
    const result = await translateEntries({
      targetLocale: jaLocale,
      sourceLocale: "en",
      entries: [templateEntry],
      executor: async () => ({
        model: "mock/fast-model",
        translations: {
          "connections.probeSummary": "broken translation",
        },
      }),
    });
    assert.equal(Object.keys(result.suggestions).length, 0);
    assert.equal(result.failedKeys.length, 1);
    assert.equal(result.failedKeys[0].key, "connections.probeSummary");
  }

  // 6. Full-scale batching across entire catalog (300+ keys)
  {
    const start = Date.now();
    const res = await translateEntries({
      targetLocale: jaLocale,
      sourceLocale: "both",
      entries: catalog,
      executor: async ({ entries }) => {
        const translations: Record<string, string | string[]> = {};
        for (const e of entries) {
          translations[e.key] = e.defaults.en;
        }
        return { model: "mock/fast-model", translations };
      },
    });
    assert.equal(Object.keys(res.suggestions).length, catalog.length);
    assert.equal(res.failedKeys.length, 0);
    assert.ok(Date.now() - start < 5000, "Mock full catalog run should be fast");
  }

  // 7. API RBAC denial check (viewer role -> 403)
  {
    const { POST } = await import("../app/api/i18n/translate/route");
    const req = new NextRequest("http://localhost:3000/api/i18n/translate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-nura-role": "viewer",
      },
      body: JSON.stringify({
        targetLocale: "en",
        mode: "missing",
      }),
    });
    const res = await POST(req);
    assert.equal(res.status, 403, "viewer role must be forbidden from AI translate");
  }

  // 8. API 503 when no provider is configured + atomic bulk_import rollback + 409 expectedVersion conflict
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-i18n-test-"));
    const tmpPath = path.join(tmpDir, "i18n-overrides.json");
    const prevStorePath = process.env.NURA_I18N_OVERRIDES_PATH;
    const providerEnvKeys = [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "GOOGLE_GENERATIVE_AI_API_KEY",
      "GEMINI_API_KEY",
      "OPENROUTER_API_KEY",
      "AZURE_OPENAI_API_KEY",
      "DEEPSEEK_API_KEY",
      "GROQ_API_KEY",
      "MISTRAL_API_KEY",
      "XAI_API_KEY",
      "COHERE_API_KEY",
    ];
    const savedEnv = new Map<string, string | undefined>();
    for (const k of providerEnvKeys) {
      savedEnv.set(k, process.env[k]);
      delete process.env[k];
    }
    process.env.NURA_I18N_OVERRIDES_PATH = tmpPath;

    try {
      const added = addCustomLocale({
        code: "ja",
        label: "JA",
        nativeName: "日本語",
        intlLocale: "ja-JP",
        fallbackLocale: "en",
      });
      const versionBefore = added.version;

      // 8a. Atomic rollback: 1 valid + 1 invalid (extra placeholder) must NOT mutate store
      assert.throws(
        () =>
          bulkImportI18nLocale({
            locale: "ja",
            entries: {
              "nav.chat": "チャット",
              "connections.probeSummary": "プローブ: {active} {tools} {bogus}",
            },
            expectedVersion: versionBefore,
          }),
        I18nValidationError,
      );
      const afterRollback = loadI18nOverrides();
      assert.equal(afterRollback.version, versionBefore);
      assert.equal(afterRollback.overrides.ja, undefined);

      // 8b. Version conflict on stale expectedVersion
      const okImport = bulkImportI18nLocale({
        locale: "ja",
        entries: { "nav.chat": "チャット" },
        expectedVersion: versionBefore,
      });
      assert.equal(okImport.importedCount, 1);
      assert.throws(
        () =>
          bulkImportI18nLocale({
            locale: "ja",
            entries: { "nav.chat": "別の値" },
            expectedVersion: versionBefore,
          }),
        I18nVersionConflictError,
      );

      // API route 409 check on stale expectedVersion
      const { PUT } = await import("../app/api/i18n/route");
      const conflictReq = new NextRequest("http://localhost:3000/api/i18n", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "admin",
        },
        body: JSON.stringify({
          action: "bulk_import",
          locale: "ja",
          entries: { "nav.chat": "conflict" },
          expectedVersion: versionBefore,
        }),
      });
      const conflictRes = await PUT(conflictReq);
      assert.equal(conflictRes.status, 409);

      // 8c. API 503 when no provider is configured (only asserted if chain has 0 candidates)
      const { resolveExecutionChain } = await import("../mastra/models/config");
      const chain = resolveExecutionChain("synthesizer", undefined, {
        startTier: "fast",
        escalate: true,
      });
      if (chain.candidates.length === 0) {
        const { POST } = await import("../app/api/i18n/translate/route");
        const noProvReq = new NextRequest(
          "http://localhost:3000/api/i18n/translate",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-nura-role": "admin",
            },
            body: JSON.stringify({
              targetLocale: "ja",
              mode: "missing",
            }),
          },
        );
        const noProvRes = await POST(noProvReq);
        assert.equal(noProvRes.status, 503);
        const body = (await noProvRes.json()) as { code?: string };
        assert.equal(body.code, "no_provider_configured");
      }
    } finally {
      if (prevStorePath === undefined) {
        delete process.env.NURA_I18N_OVERRIDES_PATH;
      } else {
        process.env.NURA_I18N_OVERRIDES_PATH = prevStorePath;
      }
      for (const [k, v] of savedEnv.entries()) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log(
    `[i18n/translate.test] All checks passed (${catalog.length} catalog keys verified).`,
  );
}

runTests().catch((err) => {
  console.error("[i18n/translate.test] FAILED:", err);
  process.exit(1);
});
