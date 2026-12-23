import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MattermostChannelAdapter } from "@/mastra/channels/adapters/mattermost-adapter";
import {
  TelegramChannelAdapter,
  TelegramConfigError,
  type TelegramUpdate,
} from "@/mastra/channels/adapters/telegram-adapter";
import { ChannelDispatcher } from "@/mastra/channels/dispatcher";
import {
  buildAdaptersFromRegistry,
  clearChannelAdapterFactories,
  loadChannelRegistryConfig,
  registerChannelAdapterFactory,
} from "@/mastra/channels/registry";
import { SqliteChannelEventStore } from "@/mastra/channels/sqlite-event-store";
import { ChannelSupervisor } from "@/mastra/channels/supervisor";
import {
  ChannelConnectionConfigSchema,
  type ChannelAdapter,
  type ChannelAdapterHandlers,
  type ChannelConnectionConfig,
  type ChannelHealth,
  type ChannelReplyTarget,
  type NormalizedInboundEvent,
} from "@/mastra/channels/types";
import type { WebSocketLike } from "@/worker/mattermost-ws-worker";
import type { ResearchJobPayload } from "@/worker/research-worker";

class FakeWebSocket implements WebSocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();

  constructor(readonly url: string) {}

  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (ev: { data: unknown }) => void): void;
  addEventListener(
    type: "close",
    listener: (ev?: { code?: number; reason?: string }) => void,
  ): void;
  addEventListener(type: "error", listener: (ev?: unknown) => void): void;
  addEventListener(type: string, listener: (...args: never[]) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener as (ev?: unknown) => void);
    this.listeners.set(type, arr);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    for (const fn of this.listeners.get("close") ?? []) fn({ code: 1000 });
  }
}

class MockSlackAdapter implements ChannelAdapter {
  readonly platform = "slack" as const;
  readonly replies: ChannelReplyTarget[] = [];
  stopped = false;
  private handlers: ChannelAdapterHandlers | null = null;

  constructor(
    readonly connectionId: string,
    readonly config?: ChannelConnectionConfig,
  ) {}

  async start(handlers: ChannelAdapterHandlers): Promise<void> {
    this.handlers = handlers;
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }

  async replyInThread(target: ChannelReplyTarget): Promise<void> {
    this.replies.push(target);
  }

  async simulateMessage(event: Omit<NormalizedInboundEvent, "connectionId" | "platform">): Promise<void> {
    await this.handlers?.onEvent({
      connectionId: this.connectionId,
      platform: this.platform,
      ...event,
    });
  }

  health(): ChannelHealth {
    return {
      connectionId: this.connectionId,
      platform: this.platform,
      status: this.stopped ? "stopped" : "healthy",
      reconnectAttempts: 0,
      lastEventAt: null,
      lastError: null,
      processedCount: 0,
      duplicateCount: 0,
      rateLimitedCount: 0,
    };
  }
}

class FailingAdapter implements ChannelAdapter {
  readonly platform = "mattermost" as const;
  stopped = false;

  constructor(readonly connectionId: string) {}

  async start(): Promise<void> {
    throw new Error("Connection refused (simulated server outage)");
  }

  stop(): void {
    this.stopped = true;
  }

  async replyInThread(): Promise<void> {}

  health(): ChannelHealth {
    return {
      connectionId: this.connectionId,
      platform: this.platform,
      status: "error",
      reconnectAttempts: 0,
      lastEventAt: null,
      lastError: null,
      processedCount: 0,
      duplicateCount: 0,
      rateLimitedCount: 0,
    };
  }
}

function createFakeMmFetch(replies: Array<{ channel_id: string; root_id?: string; message: string }>) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/api/v4/users/me")) {
      return new Response(JSON.stringify({ id: "bot-1", username: "nura" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/api/v4/posts") && (init?.method ?? "GET").toUpperCase() === "POST") {
      replies.push(JSON.parse(String(init?.body ?? "{}")) as { channel_id: string; root_id?: string; message: string });
      return new Response(JSON.stringify({ id: `r-${replies.length}` }), { status: 201 });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;
}

async function main() {
  let passed = 0;
  let failed = 0;

  async function check(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      passed += 1;
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      failed += 1;
      process.stdout.write(`FAIL | ${name} -> ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  process.stdout.write("\n=== Multi-Platform Channel Connector Contract Tests ===\n");

  await check("Zod schema blocks admin role escalation and invalid connectionId", () => {
    assert.equal(
      ChannelConnectionConfigSchema.safeParse({
        id: "mm_bad_admin",
        platform: "mattermost",
        defaultRole: "admin",
      }).success,
      false,
    );

    assert.equal(
      ChannelConnectionConfigSchema.safeParse({
        id: "mm_bad_map",
        platform: "slack",
        teamRoleMap: { ops: "admin" },
      }).success,
      false,
    );

    assert.equal(
      ChannelConnectionConfigSchema.safeParse({
        id: "INVALID SLUG!",
        platform: "mattermost",
      }).success,
      false,
    );
  });

  await check("registry warns on malformed config and falls back to legacy env only when absent", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-channels-"));
    try {
      const badFile = path.join(tmpDir, "bad.json");
      fs.writeFileSync(badFile, "{not json", "utf8");
      const bad = loadChannelRegistryConfig({ configPath: badFile, env: {} });
      assert.equal(bad.source, "malformed");
      assert.ok(bad.warnings.length >= 1);

      const missingFile = path.join(tmpDir, "missing.json");
      const legacy = loadChannelRegistryConfig({
        configPath: missingFile,
        env: {
          MATTERMOST_URL: "https://mm.example.internal",
          MATTERMOST_BOT_TOKEN: "tok-legacy",
        },
      });
      assert.equal(legacy.source, "legacy_env");
      assert.equal(legacy.connections.length, 1);
      assert.equal(legacy.connections[0].id, "mattermost_default");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await check("supervisor runs >=2 Mattermost + 1 mock Slack in parallel with fault isolation, composite dedup, and per-connection RBAC", async () => {
    const mm1Replies: Array<{ channel_id: string; root_id?: string; message: string }> = [];
    const mm2Replies: Array<{ channel_id: string; root_id?: string; message: string }> = [];
    const enqueued: ResearchJobPayload[] = [];
    let runSeq = 0;

    const mm1 = new MattermostChannelAdapter({
      connectionId: "mm_alpha",
      mmConfig: {
        baseUrl: "https://mm1.example.internal",
        wsUrl: "wss://mm1.example.internal/api/v4/websocket",
        token: "tok-mm1-secret",
      },
      config: {
        id: "mm_alpha",
        platform: "mattermost",
        enabled: true,
        mode: "websocket",
        defaultRole: "viewer",
        teamRoleMap: { ops: "infra" },
      },
      fetchImpl: createFakeMmFetch(mm1Replies),
      createWebSocket: (url) => new FakeWebSocket(url),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    });

    const mm2 = new MattermostChannelAdapter({
      connectionId: "mm_beta",
      mmConfig: {
        baseUrl: "https://mm2.example.internal",
        wsUrl: "wss://mm2.example.internal/api/v4/websocket",
        token: "tok-mm2-secret",
      },
      config: {
        id: "mm_beta",
        platform: "mattermost",
        enabled: true,
        mode: "websocket",
        defaultRole: "viewer",
        teamRoleMap: { product: "product" },
      },
      fetchImpl: createFakeMmFetch(mm2Replies),
      createWebSocket: (url) => new FakeWebSocket(url),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    });

    const slackMock = new MockSlackAdapter("slack_hq", {
      id: "slack_hq",
      platform: "slack",
      enabled: true,
      mode: "webhook",
      defaultRole: "viewer",
      teamRoleMap: { eng: "product" },
    });

    const broken = new FailingAdapter("mm_broken");

    const dispatcher = new ChannelDispatcher({
      checkReadiness: () => ({
        ready: true,
        hasLlm: true,
        hasSearch: true,
        missing: [],
        configuredLlmIds: ["openai"],
        message: "ok",
      }),
      createRun: async () => `run-${++runSeq}`,
      enqueueJob: async (payload) => {
        enqueued.push(payload);
        return { provider: "local", enqueuedAt: new Date().toISOString() };
      },
      auditLog: async () => {},
    });

    const supervisor = new ChannelSupervisor({
      dispatcher,
      adapters: [mm1, mm2, slackMock, broken],
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    });

    const startResult = await supervisor.startAll();
    assert.deepEqual(startResult.started.sort(), ["mm_alpha", "mm_beta", "slack_hq"]);
    assert.equal(startResult.failed.length, 1);
    assert.equal(startResult.failed[0].connectionId, "mm_broken");

    // Same externalEventId across DIFFERENT connections must BOTH process once
    const sharedEvent = (teamDomain: string) =>
      JSON.stringify({
        event: "posted",
        data: {
          channel_type: "D",
          team_domain: teamDomain,
          sender_name: "@alice",
          post: JSON.stringify({
            id: "evt-shared-1",
            user_id: "u1",
            channel_id: "dm-1",
            root_id: "",
            message: "check alert sk-MULTISECRET1234567890",
          }),
        },
      });

    await mm1.handleRawFrame(sharedEvent("ops"));
    await mm1.handleRawFrame(sharedEvent("ops")); // Duplicate on mm_alpha -> dropped!
    await mm2.handleRawFrame(sharedEvent("ops")); // Same ID on mm_beta -> processed!

    // Slack mock event with same ID processed independently
    await slackMock.simulateMessage({
      externalEventId: "evt-shared-1",
      channelId: "C01SLACK",
      threadId: "1700000.001",
      userId: "U_SLACK_1",
      userName: "bob",
      teamDomain: "eng",
      text: "@nura review roadmap sk-SLACKSECRET1234567890",
      isDirectMessage: false,
      isMention: true,
      botUsername: "nura",
    });

    assert.equal(mm1Replies.length, 1, "mm_alpha must reply exactly once");
    assert.equal(mm2Replies.length, 1, "mm_beta must reply exactly once");
    assert.equal(slackMock.replies.length, 1, "slack_hq must reply exactly once");
    assert.equal(enqueued.length, 3, "3 unique (connectionId, externalEventId) events");

    // Per-connection RBAC isolation: mm_alpha("ops") -> infra, mm_beta("ops") -> viewer, slack_hq("eng") -> product
    assert.equal(enqueued[0].role, "infra");
    assert.equal(enqueued[1].role, "viewer");
    assert.equal(enqueued[2].role, "product");

    // Secrets redacted on BOTH Mattermost and Slack
    for (const job of enqueued) {
      assert.equal(job.query.includes("sk-MULTISECRET1234567890"), false);
      assert.equal(job.query.includes("sk-SLACKSECRET1234567890"), false);
    }

    const health = supervisor.getHealthSummary();
    assert.equal(health.find((h) => h.connectionId === "mm_alpha")?.duplicateCount, 1);
    assert.equal(health.find((h) => h.connectionId === "mm_broken")?.status, "error");

    await supervisor.stopAll();
    assert.equal(slackMock.stopped, true);
  });

  await check("registerChannelAdapterFactory plugs in a new platform with 0 core edits", () => {
    clearChannelAdapterFactories();
    registerChannelAdapterFactory("slack", (config) => new MockSlackAdapter(config.id, config));
    registerChannelAdapterFactory(
      "telegram",
      (config, env) =>
        new TelegramChannelAdapter({
          connectionId: config.id,
          config,
          env,
          pollLoopEnabled: false,
        }),
    );
    const { adapters, errors } = buildAdaptersFromRegistry(
      [
        {
          id: "slack_team_2",
          platform: "slack",
          enabled: true,
          mode: "webhook",
          defaultRole: "viewer",
        },
        {
          id: "tg_ops",
          platform: "telegram",
          enabled: true,
          mode: "websocket",
          tokenEnv: "TG_OPS_TOKEN",
          defaultRole: "viewer",
        },
        {
          id: "discord_unregistered",
          platform: "discord",
          enabled: true,
          mode: "websocket",
          defaultRole: "viewer",
        },
      ],
      { env: { TG_OPS_TOKEN: "123456:FAKE_TELEGRAM_TOKEN_FOR_TEST" } },
    );
    assert.equal(adapters.length, 2);
    assert.equal(adapters[0].connectionId, "slack_team_2");
    assert.equal(adapters[1].connectionId, "tg_ops");
    assert.equal(adapters[1].platform, "telegram");
    assert.equal(errors.length, 1);
    assert.equal(errors[0].connectionId, "discord_unregistered");
    clearChannelAdapterFactories();
  });

  await check("SqliteChannelEventStore persists dedup across simulated worker restart and respects TTL", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-sqlite-dedup-"));
    const dbPath = path.join(tmpDir, "events.db");
    let clock = 1_700_000_000_000;

    try {
      const store1 = new SqliteChannelEventStore({
        dbPath,
        ttlMs: 10_000,
        now: () => clock,
      });

      assert.equal(store1.tryAcquire("", "evt-1"), false);
      assert.equal(store1.tryAcquire("mm_alpha", ""), false);
      assert.equal(store1.tryAcquire("mm_alpha", "evt-1"), true);
      assert.equal(store1.tryAcquire("mm_alpha", "evt-1"), false);
      // Same externalEventId on a different connection is distinct
      assert.equal(store1.tryAcquire("tg_ops", "evt-1"), true);
      assert.equal(store1.has("mm_alpha", "evt-1"), true);
      assert.equal(store1.size, 2);
      store1.close();

      // Simulate worker restart with a brand new store instance on the same file
      const store2 = new SqliteChannelEventStore({
        dbPath,
        ttlMs: 10_000,
        now: () => clock,
      });
      assert.equal(store2.has("mm_alpha", "evt-1"), true);
      assert.equal(store2.tryAcquire("mm_alpha", "evt-1"), false, "duplicate must stay blocked after restart");
      assert.equal(store2.tryAcquire("tg_ops", "evt-1"), false, "telegram duplicate must stay blocked after restart");

      // Advance clock past TTL -> expired events can be re-acquired
      clock += 10_001;
      assert.equal(store2.has("mm_alpha", "evt-1"), false);
      assert.equal(store2.tryAcquire("mm_alpha", "evt-1"), true);
      store2.close();

      // Remote libsql:// URL fails closed without local override
      assert.throws(
        () => new SqliteChannelEventStore({ env: { DATABASE_URL: "libsql://remote.example.com" } }),
        /Unsupported remote database URL/,
      );
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Windows may briefly retain SQLite handles after close().
      }
    }
  });

  await check("TelegramChannelAdapter fails closed on missing token / SSRF URL and runs beside Mattermost with durable dedup", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-tg-mm-"));
    const dbPath = path.join(tmpDir, "combined.db");
    const tgToken = "999999:SUPER_SECRET_TG_BOT_TOKEN_XYZ";

    try {
      assert.throws(
        () =>
          new TelegramChannelAdapter({
            connectionId: "tg_missing",
            config: {
              id: "tg_missing",
              platform: "telegram",
              enabled: true,
              mode: "websocket",
              tokenEnv: "MISSING_TG_TOKEN",
              defaultRole: "viewer",
            },
            env: {},
          }),
        TelegramConfigError,
      );

      assert.throws(
        () =>
          new TelegramChannelAdapter({
            connectionId: "tg_ssrf",
            config: {
              id: "tg_ssrf",
              platform: "telegram",
              enabled: true,
              mode: "websocket",
              tokenEnv: "TG_TOKEN",
              baseUrl: "http://169.254.169.254/latest/meta-data",
              defaultRole: "viewer",
            },
            env: { TG_TOKEN: tgToken },
          }),
        TelegramConfigError,
      );

      const tgSent: Array<{ chat_id: string; reply_to_message_id?: number; text: string }> = [];
      const mmReplies: Array<{ channel_id: string; root_id?: string; message: string }> = [];
      const enqueued: ResearchJobPayload[] = [];
      let runSeq = 0;

      const sampleUpdates: TelegramUpdate[] = [
        {
          update_id: 7001,
          message: {
            message_id: 42,
            from: { id: 111, is_bot: false, username: "linh" },
            chat: { id: -10012345, type: "supergroup", title: "ops", username: "ops" },
            text: "@nura_tg_bot check latency sk-TGSECRET1234567890",
            entities: [{ type: "mention", offset: 0, length: 12 }],
          },
        },
        {
          update_id: 7002,
          message: {
            message_id: 43,
            from: { id: 222, is_bot: true, username: "otherbot" },
            chat: { id: -10012345, type: "supergroup", title: "ops" },
            text: "@nura_tg_bot ignore bots",
          },
        },
        {
          update_id: 7003,
          message: {
            message_id: 44,
            from: { id: 111, is_bot: false, username: "linh" },
            chat: { id: -10012345, type: "supergroup", title: "ops" },
            text: "random chatter without mention",
          },
        },
      ];

      const tgFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/getMe")) {
          return new Response(
            JSON.stringify({ ok: true, result: { id: 999999, is_bot: true, username: "nura_tg_bot" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/getUpdates")) {
          return new Response(JSON.stringify({ ok: true, result: sampleUpdates }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/sendMessage")) {
          tgSent.push(
            JSON.parse(String(init?.body ?? "{}")) as {
              chat_id: string;
              reply_to_message_id?: number;
              text: string;
            },
          );
          return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const store = new SqliteChannelEventStore({ dbPath });
      const mm = new MattermostChannelAdapter({
        connectionId: "mm_primary",
        mmConfig: {
          baseUrl: "https://mm.example.internal",
          wsUrl: "wss://mm.example.internal/api/v4/websocket",
          token: "tok-mm-primary",
        },
        config: {
          id: "mm_primary",
          platform: "mattermost",
          enabled: true,
          mode: "websocket",
          defaultRole: "viewer",
          teamRoleMap: { ops: "infra" },
        },
        fetchImpl: createFakeMmFetch(mmReplies),
        createWebSocket: (url) => new FakeWebSocket(url),
        logger: { info: () => {}, warn: () => {}, error: () => {} },
      });

      const tg = new TelegramChannelAdapter({
        connectionId: "tg_primary",
        config: {
          id: "tg_primary",
          platform: "telegram",
          enabled: true,
          mode: "websocket",
          tokenEnv: "TG_TOKEN",
          webhookTokenEnv: "TG_WEBHOOK_SECRET",
          defaultRole: "viewer",
          teamRoleMap: { "-10012345": "product" },
        },
        env: { TG_TOKEN: tgToken, TG_WEBHOOK_SECRET: "hook-secret-1" },
        fetchImpl: tgFetch,
        pollLoopEnabled: false,
        logger: { info: () => {}, warn: () => {}, error: () => {} },
      });

      const dispatcher = new ChannelDispatcher({
        eventStore: store,
        checkReadiness: () => ({
          ready: true,
          hasLlm: true,
          hasSearch: true,
          missing: [],
          configuredLlmIds: ["openai"],
          message: "ok",
        }),
        createRun: async () => `run-${++runSeq}`,
        enqueueJob: async (payload) => {
          enqueued.push(payload);
          return { provider: "local", enqueuedAt: new Date().toISOString() };
        },
        auditLog: async () => {},
      });

      const supervisor = new ChannelSupervisor({
        dispatcher,
        adapters: [mm, tg],
        logger: { info: () => {}, warn: () => {}, error: () => {} },
      });

      const started = await supervisor.startAll();
      assert.deepEqual(started.started.sort(), ["mm_primary", "tg_primary"]);

      const dispatchedTg = await tg.pollOnce();
      assert.equal(dispatchedTg, 1, "only human @mention update should dispatch");
      // Re-delivering the exact same update must be blocked by durable dedup
      await tg.handleUpdate(sampleUpdates[0]);

      await mm.handleRawFrame(
        JSON.stringify({
          event: "posted",
          data: {
            channel_type: "D",
            team_domain: "ops",
            sender_name: "@alice",
            post: JSON.stringify({
              id: "7001", // same external ID as Telegram update_id 7001
              user_id: "u1",
              channel_id: "dm-1",
              root_id: "",
              message: "status check",
            }),
          },
        }),
      );

      assert.equal(tgSent.length, 1);
      assert.equal(tgSent[0].chat_id, "-10012345");
      assert.equal(tgSent[0].reply_to_message_id, 42);
      assert.equal(tgSent[0].text.includes("sk-TGSECRET1234567890"), false);
      assert.equal(mmReplies.length, 1);
      assert.equal(enqueued.length, 2);
      assert.equal(enqueued[0].role, "product");
      assert.equal(enqueued[1].role, "infra");
      assert.equal(enqueued[0].query.includes("sk-TGSECRET1234567890"), false);

      // Webhook secret verification works and fails closed on mismatch
      assert.equal(
        tg.verifyInbound({
          headers: new Headers({ "x-telegram-bot-api-secret-token": "hook-secret-1" }),
          body: {},
        }),
        true,
      );
      assert.equal(
        tg.verifyInbound({
          headers: new Headers({ "x-telegram-bot-api-secret-token": "wrong" }),
          body: {},
        }),
        false,
      );

      // Bot token is scrubbed from API error messages
      const failingTg = new TelegramChannelAdapter({
        connectionId: "tg_err",
        env: { TELEGRAM_BOT_TOKEN: tgToken },
        pollLoopEnabled: false,
        fetchImpl: (async () =>
          new Response(`Unauthorized for ${tgToken}`, { status: 401 })) as typeof fetch,
      });
      await assert.rejects(
        () => failingTg.start({ onEvent: async () => {} }),
        (err: Error) => {
          assert.equal(err.message.includes(tgToken), false, "error must scrub Telegram token");
          return true;
        },
      );

      await supervisor.stopAll();
      store.close();
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Windows may briefly retain SQLite handles after close().
      }
    }
  });

  process.stdout.write(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  process.stderr.write(`Fatal test error: ${String(err)}\n`);
  process.exit(1);
});
