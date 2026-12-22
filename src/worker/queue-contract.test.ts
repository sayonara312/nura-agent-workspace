import assert from "node:assert/strict";
import type { ResearchJobPayload } from "./research-worker";
import {
  enqueueResearchJob,
  QueueConfigurationError,
  resolveQueueProvider,
} from "./queue";

const TEST_PAYLOAD: ResearchJobPayload = {
  runId: "run_queue_contract_001",
  query: "Verify queue adapter contracts across local/inngest/trigger modes",
  maxSubAgents: 2,
  mode: "demo",
  role: "viewer",
};

const SECRET_ENV_KEYS = [
  "QUEUE_PROVIDER",
  "INNGEST_EVENT_KEY",
  "INNGEST_EVENT_URL",
  "TRIGGER_SECRET_KEY",
  "TRIGGER_API_URL",
  "TRIGGER_TASK_ID",
] as const;

const SENTINEL_SECRETS = [
  "sk-queue-sentinel-1234567890",
  "glpat-queue_sentinel_1234567890",
  "ghp_queuesentinel1234567890",
  "AIzaQueueSentinel1234567890",
  "raw-inngest-event-key-secret-xyz",
  "raw-trigger-secret-key-xyz",
] as const;

function withEnv(
  overrides: Partial<Record<(typeof SECRET_ENV_KEYS)[number], string | undefined>>,
  fn: () => Promise<void>,
): Promise<void> {
  const backup = new Map<string, string | undefined>();
  for (const key of SECRET_ENV_KEYS) {
    backup.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      process.env[key] = value;
    }
  }
  return fn().finally(() => {
    for (const [key, value] of backup.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
}

function assertNoSecretLeak(text: string, label: string) {
  for (const secret of SENTINEL_SECRETS) {
    assert.equal(
      text.includes(secret),
      false,
      `${label} leaked secret sentinel "${secret.slice(0, 8)}..."`,
    );
  }
  assert.equal(
    /Bearer\s+[A-Za-z0-9._-]{16,}/i.test(text),
    false,
    `${label} leaked raw Bearer token`,
  );
}

async function main() {
  let passed = 0;
  let failed = 0;

  async function check(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      passed += 1;
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(`FAIL | ${name} -> ${msg}\n`);
    }
  }

  process.stdout.write("\n=== Nura Queue Adapter Contract Tests (local / inngest / trigger) ===\n");

  await check("local mode (default) resolves and executes runner asynchronously via setImmediate", async () => {
    await withEnv({}, async () => {
      assert.equal(resolveQueueProvider(), "local");

      let ran = false;
      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      const result = await enqueueResearchJob(TEST_PAYLOAD, {
        localRunner: async (payload) => {
          assert.equal(payload.runId, TEST_PAYLOAD.runId);
          ran = true;
          resolveDone();
        },
      });

      assert.equal(result.provider, "local");
      assert.equal(Number.isNaN(Date.parse(result.enqueuedAt)), false);
      assert.equal(ran, false, "local runner must be scheduled asynchronously via setImmediate");
      await done;
      assert.equal(ran, true);
    });
  });

  await check("unknown QUEUE_PROVIDER fails closed without falling back to local", async () => {
    await withEnv({ QUEUE_PROVIDER: "redis" }, async () => {
      let fetchCalled = false;
      await assert.rejects(
        () =>
          enqueueResearchJob(TEST_PAYLOAD, {
            fetchImpl: async () => {
              fetchCalled = true;
              return new Response("{}", { status: 200 });
            },
          }),
        (err: unknown) =>
          err instanceof QueueConfigurationError && err.provider === "redis",
      );
      assert.equal(fetchCalled, false);
    });
  });

  await check("inngest mode fails closed when INNGEST_EVENT_KEY is missing or whitespace", async () => {
    await withEnv({ QUEUE_PROVIDER: "inngest", INNGEST_EVENT_KEY: "   " }, async () => {
      let fetchCalled = false;
      await assert.rejects(
        () =>
          enqueueResearchJob(TEST_PAYLOAD, {
            fetchImpl: async () => {
              fetchCalled = true;
              return new Response("{}", { status: 200 });
            },
          }),
        (err: unknown) =>
          err instanceof QueueConfigurationError &&
          err.provider === "inngest" &&
          err.missingEnv.includes("INNGEST_EVENT_KEY"),
      );
      assert.equal(fetchCalled, false);
    });
  });

  await check("inngest mode rejects non-http(s) INNGEST_EVENT_URL", async () => {
    await withEnv(
      {
        QUEUE_PROVIDER: "inngest",
        INNGEST_EVENT_KEY: "raw-inngest-event-key-secret-xyz",
        INNGEST_EVENT_URL: "ftp://evil.example/e",
      },
      async () => {
        await assert.rejects(
          () => enqueueResearchJob(TEST_PAYLOAD),
          (err: unknown) => {
            if (!(err instanceof QueueConfigurationError)) return false;
            assertNoSecretLeak(err.message, "inngest invalid URL error");
            return err.missingEnv.includes("INNGEST_EVENT_URL");
          },
        );
      },
    );
  });

  await check("inngest mode dispatches POST event payload and redacts leaked secrets on error", async () => {
    const key = "raw-inngest-event-key-secret-xyz";
    await withEnv(
      {
        QUEUE_PROVIDER: "inngest",
        INNGEST_EVENT_KEY: key,
        INNGEST_EVENT_URL: "https://inn.test/e/",
      },
      async () => {
        let capturedUrl = "";
        let capturedMethod = "";
        let capturedBody: Record<string, unknown> = {};

        const ok = await enqueueResearchJob(TEST_PAYLOAD, {
          fetchImpl: async (input, init) => {
            capturedUrl = String(input);
            capturedMethod = init?.method ?? "";
            capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            return new Response(JSON.stringify({ ids: ["evt_123"] }), { status: 200 });
          },
        });

        assert.equal(ok.provider, "inngest");
        assert.equal(ok.externalJobId, "evt_123");
        assert.equal(capturedMethod, "POST");
        assert.equal(capturedUrl, `https://inn.test/e/${encodeURIComponent(key)}`);
        assert.equal(capturedBody.name, "research/job.requested");
        assert.equal(capturedBody.id, TEST_PAYLOAD.runId);

        await assert.rejects(
          () =>
            enqueueResearchJob(TEST_PAYLOAD, {
              fetchImpl: async () =>
                new Response(
                  `bad key=${key} sk-queue-sentinel-1234567890 glpat-queue_sentinel_1234567890 ghp_queuesentinel1234567890 AIzaQueueSentinel1234567890 Bearer eyJhbGciOiJIUzI1NiJ9.abcdef`,
                  { status: 401 },
                ),
            }),
          (err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            assertNoSecretLeak(msg, "inngest HTTP 401 error");
            return msg.includes("HTTP 401");
          },
        );
      },
    );
  });

  await check("trigger mode fails closed when TRIGGER_SECRET_KEY is missing or whitespace", async () => {
    await withEnv({ QUEUE_PROVIDER: "trigger", TRIGGER_SECRET_KEY: "  " }, async () => {
      let fetchCalled = false;
      await assert.rejects(
        () =>
          enqueueResearchJob(TEST_PAYLOAD, {
            fetchImpl: async () => {
              fetchCalled = true;
              return new Response("{}", { status: 200 });
            },
          }),
        (err: unknown) =>
          err instanceof QueueConfigurationError &&
          err.provider === "trigger" &&
          err.missingEnv.includes("TRIGGER_SECRET_KEY"),
      );
      assert.equal(fetchCalled, false);
    });
  });

  await check("trigger mode rejects non-http(s) TRIGGER_API_URL", async () => {
    await withEnv(
      {
        QUEUE_PROVIDER: "trigger",
        TRIGGER_SECRET_KEY: "raw-trigger-secret-key-xyz",
        TRIGGER_API_URL: "file:///etc/passwd",
      },
      async () => {
        await assert.rejects(
          () => enqueueResearchJob(TEST_PAYLOAD),
          (err: unknown) => {
            if (!(err instanceof QueueConfigurationError)) return false;
            assertNoSecretLeak(err.message, "trigger invalid URL error");
            return err.missingEnv.includes("TRIGGER_API_URL");
          },
        );
      },
    );
  });

  await check("trigger mode dispatches Bearer POST task payload and redacts leaked secrets on error", async () => {
    const key = "raw-trigger-secret-key-xyz";
    await withEnv(
      {
        QUEUE_PROVIDER: "trigger",
        TRIGGER_SECRET_KEY: key,
        TRIGGER_API_URL: "https://trigger.test/",
        TRIGGER_TASK_ID: "deep-research",
      },
      async () => {
        let capturedUrl = "";
        let capturedAuth = "";
        let capturedBody: Record<string, unknown> = {};

        const ok = await enqueueResearchJob(TEST_PAYLOAD, {
          fetchImpl: async (input, init) => {
            capturedUrl = String(input);
            const headers = new Headers(init?.headers);
            capturedAuth = headers.get("authorization") ?? "";
            capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            return new Response(JSON.stringify({ id: "run_trig_456" }), { status: 200 });
          },
        });

        assert.equal(ok.provider, "trigger");
        assert.equal(ok.externalJobId, "run_trig_456");
        assert.equal(capturedUrl, "https://trigger.test/api/v1/tasks/deep-research/trigger");
        assert.equal(capturedAuth, `Bearer ${key}`);
        assert.equal(capturedBody.idempotencyKey, TEST_PAYLOAD.runId);

        await assert.rejects(
          () =>
            enqueueResearchJob(TEST_PAYLOAD, {
              fetchImpl: async () => {
                throw new Error(
                  `network fail auth=Bearer ${key} token=${key} sk-queue-sentinel-1234567890`,
                );
              },
            }),
          (err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            assertNoSecretLeak(msg, "trigger network error");
            return msg.includes("dispatch failed");
          },
        );
      },
    );
  });

  process.stdout.write(`\nSummary: ${passed}/${passed + failed} queue contract checks passed.\n`);
  process.stdout.write("Note: Live Inngest/Trigger.dev cloud dispatch remains ENVIRONMENT_BLOCKED / LOCAL_ONLY.\n\n");
  process.exit(failed > 0 ? 1 : 0);
}

void main();
