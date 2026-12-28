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
import { ChannelDispatcher, resolveChannelRole } from "@/mastra/channels/dispatcher";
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
  ChannelSubmitError,
  InMemoryChannelEventStore,
  type ChannelAdapter,
  type ChannelAdapterHandlers,
  type ChannelConnectionConfig,
  type ChannelHealth,
  type ChannelReplyTarget,
  type NormalizedInboundEvent,
} from "@/mastra/channels/types";
import { MattermostRateLimiter } from "@/mastra/channels/adapters/mattermost-shared";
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

  // --- Phase 2 (F13, F14, F15a) -------------------------------------------

  const ready = () => ({
    ready: true,
    hasLlm: true,
    hasSearch: true,
    missing: [],
    configuredLlmIds: ["openai"],
    message: "ok",
  });
  const silent = { info: () => {}, warn: () => {}, error: () => {} };
  const okEnqueue = async () => ({ provider: "local", enqueuedAt: new Date().toISOString() });
  const connection = (
    id: string,
    extra: Partial<ChannelConnectionConfig> = {},
  ): ChannelConnectionConfig => ({
    id,
    platform: "mattermost",
    enabled: true,
    mode: "websocket",
    defaultRole: "viewer",
    ...extra,
  });
  const inbound = (
    connectionId: string,
    externalEventId: string,
    extra: Partial<NormalizedInboundEvent> = {},
  ): NormalizedInboundEvent => ({
    connectionId,
    platform: "mattermost",
    externalEventId,
    channelId: "c1",
    threadId: "",
    userId: "u1",
    userName: "linh",
    teamDomain: "",
    text: "check the gateway",
    isDirectMessage: true,
    isMention: false,
    ...extra,
  });

  await check("F13 rateLimit applies per connection; others keep the injected limiter", async () => {
    let runs = 0;
    const connectionLimiters = new Map();
    const make = () =>
      new ChannelDispatcher({
        connectionLimiters,
        rateLimiter: new MattermostRateLimiter({ maxRequests: 2, windowMs: 60_000 }),
        checkReadiness: ready,
        createRun: async () => `run-${++runs}`,
        enqueueJob: okEnqueue,
        auditLog: async () => {},
      });
    const tight = new MockSlackAdapter(
      "tight",
      connection("tight", { rateLimit: { maxRequests: 1, windowMs: 60_000 } }),
    );
    const loose = new MockSlackAdapter("loose", connection("loose"));
    assert.equal((await make().dispatch(inbound("tight", "1"), tight)).status, "accepted");
    // A new dispatcher sharing the map (webhook route) keeps counting.
    assert.equal((await make().dispatch(inbound("tight", "2"), tight)).status, "rate_limited");
    const dispatcher = make();
    assert.equal((await dispatcher.dispatch(inbound("loose", "1"), loose)).status, "accepted");
    assert.equal((await dispatcher.dispatch(inbound("loose", "2"), loose)).status, "accepted");
    assert.equal((await dispatcher.dispatch(inbound("loose", "3"), loose)).status, "rate_limited");
  });

  await check("F13 role order: teamRoleMap, env team lists (no map), defaultRole; never admin", () => {
    const role = (
      teamDomain: string,
      extra: Partial<ChannelConnectionConfig>,
      platform: "mattermost" | "slack" = "mattermost",
    ) =>
      resolveChannelRole(inbound("c", "e", { teamDomain }), {
        platform,
        config: connection("c", extra),
      });
    assert.equal(role("ops", { teamRoleMap: { ops: "product" } }), "product");
    assert.equal(role("ops", { defaultRole: "product" }), "infra", "env list wins without a map");
    assert.equal(role("guests", { defaultRole: "product" }), "product", "no env match");
    assert.equal(role("", { defaultRole: "infra" }), "infra");
    assert.equal(role("ops", { teamRoleMap: { x: "infra" }, defaultRole: "product" }), "product");
    assert.equal(role("ops", { defaultRole: "product" }, "slack"), "product");
    assert.equal(role("x", { defaultRole: "admin" as never }), "viewer");
    assert.equal(resolveChannelRole(inbound("c", "e"), { platform: "mattermost" }), "viewer");
  });

  await check("F15a failed submit releases the dedup key, asks to resend and surfaces", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nura-release-"));
    const sqlite = new SqliteChannelEventStore({ dbPath: path.join(tmp, "events.db") });
    try {
      for (const store of [new InMemoryChannelEventStore(), sqlite]) {
        let down = true;
        const failedRuns: string[] = [];
        const enqueued: ResearchJobPayload[] = [];
        const dispatcher = new ChannelDispatcher({
          eventStore: store,
          rateLimiter: new MattermostRateLimiter({ maxRequests: 1, windowMs: 60_000 }),
          checkReadiness: ready,
          createRun: async () => "run-x",
          markRunFailed: async (runId) => void failedRuns.push(runId),
          enqueueJob: async (payload) => {
            if (down) throw new Error("queue offline");
            enqueued.push(payload);
            return okEnqueue();
          },
          auditLog: async () => {},
        });
        const adapter = new MockSlackAdapter("mm_q", connection("mm_q"));
        const event = inbound("mm_q", "post-1");

        await assert.rejects(() => dispatcher.dispatch(event, adapter), ChannelSubmitError);
        await assert.rejects(() => dispatcher.dispatch(event, adapter), ChannelSubmitError);
        assert.equal(store.has("mm_q", "post-1"), false, "key must be released");
        assert.deepEqual(failedRuns, ["run-x", "run-x"]);
        assert.equal(adapter.replies.length, 1, "one reply per failed event, not per redelivery");
        assert.ok(adapter.replies[0].message.includes("gửi lại"));

        down = false;
        // Redelivery of the failed event is not charged to the rate limit again.
        assert.equal((await dispatcher.dispatch(event, adapter)).status, "accepted");
        assert.equal((await dispatcher.dispatch(event, adapter)).status, "duplicate");
        assert.equal(enqueued.length, 1);
      }
    } finally {
      sqlite.close();
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        // Windows may briefly retain SQLite handles after close().
      }
    }
  });

  await check("F15a Telegram keeps the offset at a failed update despite the supervisor", async () => {
    let down = true;
    const offsets: number[] = [];
    const enqueued: ResearchJobPayload[] = [];
    const update = (id: number): TelegramUpdate => ({
      update_id: id,
      message: {
        message_id: id,
        from: { id: 5, is_bot: false, username: "linh" },
        chat: { id: 77, type: "private" },
        text: `question number ${id}`,
      },
    });
    const tg = new TelegramChannelAdapter({
      connectionId: "tg_q",
      env: { TELEGRAM_BOT_TOKEN: "1:test" },
      pollLoopEnabled: false,
      logger: silent,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/getMe")) {
          return Response.json({ ok: true, result: { id: 9, username: "nura_bot" } });
        }
        if (url.endsWith("/getUpdates")) {
          const { offset } = JSON.parse(String(init?.body)) as { offset: number };
          offsets.push(offset);
          return Response.json({
            ok: true,
            result: [update(10), update(11)].filter((u) => u.update_id >= offset),
          });
        }
        return Response.json({ ok: true, result: {} });
      }) as typeof fetch,
    });
    const supervisor = new ChannelSupervisor({
      dispatcher: new ChannelDispatcher({
        checkReadiness: ready,
        createRun: async () => "run-tg",
        markRunFailed: async () => {},
        enqueueJob: async (payload) => {
          if (down && payload.query.includes("number 11")) throw new Error("queue offline");
          enqueued.push(payload);
          return okEnqueue();
        },
        auditLog: async () => {},
      }),
      adapters: [tg],
      logger: silent,
    });
    await supervisor.startAll();

    await assert.rejects(() => tg.pollOnce(), ChannelSubmitError);
    await assert.rejects(() => tg.pollOnce(), ChannelSubmitError);
    down = false;
    await tg.pollOnce();
    await tg.pollOnce();
    assert.deepEqual(offsets, [0, 11, 11, 12]);
    assert.equal(enqueued.length, 2);
    await supervisor.stopAll();
  });

  await check("F15a Mattermost socket replies to a failed post without an unhandled error", async () => {
    const replies: Array<{ channel_id: string; root_id?: string; message: string }> = [];
    const mm = new MattermostChannelAdapter({
      connectionId: "mm_drop",
      mmConfig: { baseUrl: "https://mm.example.internal", wsUrl: "wss://mm", token: "tok-drop" },
      config: connection("mm_drop"),
      fetchImpl: createFakeMmFetch(replies),
      createWebSocket: (url) => new FakeWebSocket(url),
      logger: silent,
    });
    const supervisor = new ChannelSupervisor({
      dispatcher: new ChannelDispatcher({
        checkReadiness: ready,
        createRun: async () => "run-mm",
        markRunFailed: async () => {},
        enqueueJob: async () => {
          throw new Error("queue offline");
        },
        auditLog: async () => {},
      }),
      adapters: [mm],
      logger: silent,
    });
    await supervisor.startAll();
    await mm.handleRawFrame(
      JSON.stringify({
        event: "posted",
        data: {
          channel_type: "D",
          post: JSON.stringify({ id: "p1", user_id: "u", channel_id: "dm", message: "status check" }),
        },
      }),
    );
    assert.equal(replies.length, 1);
    assert.ok(replies[0].message.includes("gửi lại"));
    assert.ok(supervisor.getHealthSummary()[0].lastError);
    await supervisor.stopAll();
  });

  await check("F14 Mattermost health follows auth failure, recovery and socket drops", async () => {
    const sockets: FakeWebSocket[] = [];
    const scheduled: Array<{ delay: number; fn: () => void }> = [];
    const errors: string[] = [];
    const mm = new MattermostChannelAdapter({
      connectionId: "mm_health",
      mmConfig: { baseUrl: "https://mm.example.internal", wsUrl: "wss://mm", token: "tok-health-1" },
      fetchImpl: createFakeMmFetch([]),
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      backoffBaseMs: 100,
      random: () => 1,
      setTimeoutFn: ((fn: () => void, delay: number) => {
        scheduled.push({ delay, fn });
        return scheduled.length as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeoutFn: (() => {}) as typeof clearTimeout,
      logger: silent,
    });
    const supervisor = new ChannelSupervisor({
      dispatcher: new ChannelDispatcher(),
      adapters: [mm],
      logger: { ...silent, warn: (msg) => void errors.push(msg) },
    });
    const health = () => supervisor.getHealthSummary()[0];
    await supervisor.startAll();
    assert.equal(health().status, "healthy");

    const fail = JSON.stringify({ seq_reply: 1, status: "FAIL", error: { message: "bad tok-health-1" } });
    await mm.handleRawFrame(fail);
    assert.equal(health().status, "error");
    assert.ok(health().lastError?.includes("auth"));
    assert.equal(health().lastError?.includes("tok-health-1"), false);
    assert.equal(errors.length, 1, "onError reaches the supervisor");
    assert.equal(sockets[0].readyState, 3, "failed socket is closed");
    assert.equal(scheduled.length, 1);

    scheduled[0].fn();
    assert.equal(health().status, "error", "still failing until auth is confirmed");
    await mm.handleRawFrame(fail);
    assert.equal(scheduled[1].delay, 200, "backoff grows while auth keeps failing");
    scheduled[1].fn();

    await mm.handleRawFrame(JSON.stringify({ seq_reply: 2, status: "OK" }));
    assert.equal(health().status, "healthy");
    assert.equal(health().lastError, null);

    sockets[2].close();
    assert.equal(health().status, "degraded");
    scheduled[2].fn();
    await mm.handleRawFrame(JSON.stringify({ seq_reply: 3, status: "OK" }));
    assert.equal(health().status, "healthy");
    assert.equal(health().lastError, null);
    await supervisor.stopAll();
    assert.equal(health().status, "stopped");
  });

  await check("F14 Telegram health is degraded/error while polling fails, then recovers", async () => {
    let mode: "ok" | "down" | "auth" = "down";
    const timers: Array<() => void> = [];
    const tg = new TelegramChannelAdapter({
      connectionId: "tg_health",
      env: { TELEGRAM_BOT_TOKEN: "1:test" },
      logger: silent,
      setTimeoutFn: ((fn: () => void, delay: number) => {
        // Request abort timers are long; only poll scheduling is captured.
        if (delay <= 30_000) timers.push(fn);
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeoutFn: (() => {}) as typeof clearTimeout,
      fetchImpl: (async (input: string | URL | Request) => {
        if (String(input).endsWith("/getMe")) {
          return Response.json({ ok: true, result: { id: 9, username: "nura_bot" } });
        }
        if (mode === "down") throw new Error("network unreachable");
        if (mode === "auth") return new Response("Unauthorized", { status: 401 });
        return Response.json({ ok: true, result: [] });
      }) as typeof fetch,
    });
    const supervisor = new ChannelSupervisor({
      dispatcher: new ChannelDispatcher(),
      adapters: [tg],
      logger: silent,
    });
    const poll = async () => {
      timers.shift()!();
      for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
      return supervisor.getHealthSummary()[0];
    };
    await supervisor.startAll();
    assert.equal((await poll()).status, "degraded");
    mode = "auth";
    assert.equal((await poll()).status, "error");
    mode = "ok";
    const recovered = await poll();
    assert.equal(recovered.status, "healthy");
    assert.equal(recovered.lastError, null);
    assert.equal(timers.length, 1, "polling continues");
    await supervisor.stopAll();
  });

  await check("F15 intent router keeps greetings/acks/vague pings out of Deep Research queue", async () => {
    let createdRuns = 0;
    let enqueuedJobs = 0;
    const replies: Array<{ text: string }> = [];
    const adapter = new MockSlackAdapter("slack_intent");
    const dispatcher = new ChannelDispatcher({
      checkReadiness: () => ({
        ready: true,
        hasLlm: true,
        hasSearch: true,
        configuredLlmIds: ["test"],
        missing: [],
        message: "",
      }),
      createRun: async () => {
        createdRuns += 1;
        return `run-${createdRuns}`;
      },
      enqueueJob: async () => {
        enqueuedJobs += 1;
        return { provider: "inline", enqueuedAt: new Date().toISOString() };
      },
      auditLog: async () => {},
    });
    const makeEvt = (id: string, text: string): NormalizedInboundEvent => ({
      platform: "slack",
      connectionId: "slack_intent",
      externalEventId: id,
      channelId: "C1",
      threadId: id,
      teamDomain: "product",
      userId: "u1",
      userName: "alice",
      text,
      isDirectMessage: false,
      isMention: true,
      receivedAt: new Date().toISOString(),
    });
    const origReply = adapter.replyInThread.bind(adapter);
    adapter.replyInThread = async (target) => {
      replies.push({ text: target.message });
      return origReply(target);
    };

    const r1 = await dispatcher.dispatch(makeEvt("e1", "hi"), adapter);
    assert.equal(r1.status, "direct_reply");
    const r2 = await dispatcher.dispatch(makeEvt("e2", "ok"), adapter);
    assert.equal(r2.status, "direct_reply");
    const r3 = await dispatcher.dispatch(makeEvt("e3", "giúp tôi"), adapter);
    assert.equal(r3.status, "clarify");
    assert.equal(createdRuns, 0);
    assert.equal(enqueuedJobs, 0);
    assert.equal(replies.length, 3);

    const r4 = await dispatcher.dispatch(
      makeEvt("e4", "phân tích kiến trúc auth của repo này"),
      adapter,
    );
    assert.equal(r4.status, "accepted");
    assert.equal(createdRuns, 1);
    assert.equal(enqueuedJobs, 1);
  });

  await check("direct_agent replyMode calls bound agentId and replies in root_id without queueing Deep Research", async () => {
    const calls: Array<{ agentId: string; message: string; role: string }> = [];
    const audits: string[] = [];
    let enqueuedJobs = 0;

    const adapter = new MockSlackAdapter(
      "mm_direct",
      connection("mm_direct", {
        platform: "mattermost",
        agentId: "mattermost-assistant",
        replyMode: "direct_agent",
        defaultRole: "viewer",
      }),
    );

    const dispatcher = new ChannelDispatcher({
      createRun: async () => {
        enqueuedJobs += 1;
        return "should-not-happen";
      },
      enqueueJob: async () => {
        enqueuedJobs += 1;
        return okEnqueue();
      },
      auditLog: async (entry) => {
        audits.push(entry.action);
      },
      executeUnified: async (input) => {
        calls.push({
          agentId: input.agentId,
          message: input.message,
          role: input.actor.role,
        });
        return {
          mode: "tool_agent",
          agentId: input.agentId,
          agentName: "Mattermost Assistant",
          runId: "rt-mock-1",
          reply: "Chào bạn, tôi đã nhận câu hỏi từ thread này.",
          modelUsed: "mock-fast",
          providerId: "mock",
          latencyMs: 12,
          attempts: 1,
          fallbacksUsed: 0,
          estimatedInputTokens: 20,
          estimatedOutputTokens: 12,
          estimatedCostUsd: 0,
          allowedMcpServers: [],
          toolCalls: [],
          pendingApprovals: [],
          activity: {
            kind: "tool_agent",
            status: "completed",
            summaryLine: "Đã trả lời qua Mattermost Assistant",
            durationMs: 12,
            costUsd: 0,
            fallbacksUsed: 0,
            modelUsed: "mock-fast",
            providerId: "mock",
            steps: [{ label: "Mock step", status: "done" }],
          },
        };
      },
    });

    const outcome = await dispatcher.dispatch(
      inbound("mm_direct", "post-99", {
        channelId: "chan-1",
        threadId: "root-42",
        text: "@nurabot tóm tắt nhanh trạng thái hôm nay",
        botUsername: "nurabot",
        isDirectMessage: false,
        isMention: true,
      }),
      adapter,
    );

    assert.equal(outcome.status, "agent_replied");
    assert.equal(outcome.agentId, "mattermost-assistant");
    assert.equal(enqueuedJobs, 0, "must bypass Deep Research queue");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].agentId, "mattermost-assistant");
    assert.equal(calls[0].message, "tóm tắt nhanh trạng thái hôm nay");
    assert.equal(calls[0].role, "viewer");
    assert.equal(adapter.replies.length, 1);
    assert.equal(adapter.replies[0].channelId, "chan-1");
    assert.equal(adapter.replies[0].threadId, "root-42");
    assert.ok(audits.includes("channel.inbound_agent_replied"));

    // Duplicate event ID is still suppressed
    const dup = await dispatcher.dispatch(
      inbound("mm_direct", "post-99", { threadId: "root-42" }),
      adapter,
    );
    assert.equal(dup.status, "duplicate");
    assert.equal(calls.length, 1);
  });

  await check("unified threads store persists multi-turn history per root_id and feeds turn 1 into turn 2", async () => {
    const {
      addThreadMessage,
      findOrCreateExternalThread,
      getThreadWithMessages,
      listThreads,
      deleteThread,
    } = await import("@/db/platform-repository");

    const seenHistories: Array<Array<{ sender: string; content: string }>> = [];
    const extRoot = `test-root-${Date.now()}`;
    const connId = "mm_history_test";
    const uniqueKeyword = `uniqtoken${Date.now()}`;
    let createdThreadId = "";

    const adapter = new MockSlackAdapter(
      connId,
      connection(connId, {
        platform: "mattermost",
        agentId: "mattermost-assistant",
        replyMode: "direct_agent",
        defaultRole: "viewer",
      }),
    );

    const dispatcher = new ChannelDispatcher({
      auditLog: async () => {},
      threadStore: {
        upsertThread: async (input) => {
          const row = await findOrCreateExternalThread(input);
          createdThreadId = row.id;
          return { id: row.id };
        },
        getHistory: async (threadId, limit) => {
          const data = await getThreadWithMessages(threadId);
          return (data?.messages ?? []).slice(-limit).map((m) => ({
            sender: m.sender,
            content: m.content,
          }));
        },
        appendMessage: async (input) => {
          await addThreadMessage(input);
        },
      },
      executeUnified: async (input) => {
        seenHistories.push(input.history ?? []);
        return {
          mode: "tool_agent",
          agentId: input.agentId,
          agentName: "Mattermost Assistant",
          runId: "rt-hist-1",
          reply: `Đã ghi nhận: ${input.message}`,
          modelUsed: "mock-fast",
          providerId: "mock",
          latencyMs: 10,
          attempts: 1,
          fallbacksUsed: 0,
          estimatedInputTokens: 20,
          estimatedOutputTokens: 10,
          estimatedCostUsd: 0,
          allowedMcpServers: [],
          toolCalls: [],
          pendingApprovals: [],
          activity: {
            kind: "tool_agent",
            status: "completed",
            summaryLine: "Đã trả lời qua Mattermost Assistant",
            durationMs: 10,
            costUsd: 0,
            fallbacksUsed: 0,
            modelUsed: "mock-fast",
            providerId: "mock",
            steps: [{ label: "History turn", status: "done" }],
          },
        };
      },
    });

    try {
      await dispatcher.dispatch(
        inbound(connId, "msg-turn-1", {
          channelId: "chan-hist",
          threadId: extRoot,
          text: `tôi đang kiểm tra dịch vụ ${uniqueKeyword}`,
        }),
        adapter,
      );
      await dispatcher.dispatch(
        inbound(connId, "msg-turn-2", {
          channelId: "chan-hist",
          threadId: extRoot,
          text: "tóm tắt lại giúp tôi",
        }),
        adapter,
      );

      assert.ok(createdThreadId, "external thread must be created");
      assert.equal(seenHistories.length, 2);
      assert.equal(seenHistories[0].length, 0, "turn 1 starts empty");
      assert.equal(seenHistories[1].length, 2, "turn 2 must see turn 1 user+assistant");
      assert.ok(seenHistories[1][0].content.includes(uniqueKeyword));

      const data = await getThreadWithMessages(createdThreadId);
      assert.equal(data?.thread.platform, "mattermost");
      assert.equal(data?.thread.connectionId, connId);
      assert.equal(data?.thread.externalThreadId, extRoot);
      assert.equal(data?.messages.length, 4);

      const found = await listThreads({ platform: "mattermost", q: uniqueKeyword });
      assert.ok(
        found.some((t) => t.id === createdThreadId),
        "full-text message search must find the thread",
      );
      const lastAssistant = data?.messages.findLast((m) => m.sender === "assistant");
      const metaActivity = (lastAssistant?.meta as { activity?: { kind?: string } } | null)?.activity;
      assert.equal(metaActivity?.kind, "tool_agent", "must persist unified result.activity");
    } finally {
      if (createdThreadId) await deleteThread(createdThreadId);
    }
  });

  await check("useLlmRouter reaches the router in deep_research mode and is skipped for a direct agent", async () => {
    const seen: Array<boolean | undefined> = [];
    for (const replyMode of ["deep_research", "direct_agent"] as const) {
      const id = `slack_llm_router_${replyMode}`;
      const adapter = new MockSlackAdapter(id);
      Object.assign(adapter, {
        config: { id, platform: "slack", enabled: true, agentId: "mattermost-assistant", replyMode },
      });
      const outcome = await new ChannelDispatcher({
        auditLog: async () => {},
        useLlmRouter: true,
        createRun: async () => assert.fail("chitchat must not create a research run"),
        routeIntent: async (_input, deps) => {
          seen.push(deps?.useLlm);
          return { intent: "direct_reply", reason: "chitchat", directReply: "Chào!", clarifyingQuestions: [] };
        },
      }).dispatch(inbound(id, `ev-${replyMode}`, { text: "nay rảnh hông" }), adapter);
      assert.equal(outcome.status, "direct_reply");
    }
    assert.deepEqual(seen, [true, false]);
  });

  await check("a finished run is posted once to the asking thread, without pings or dead citations", async () => {
    const { deliverRunResult } = await import("./run-follow-up");
    const cite = (id: string, url: string) => ({ id, title: `Nguồn [${id}]`, url, snippet: "s" });
    const report = {
      title: "SQLite WAL",
      executiveSummary: "WAL cho đọc song song [C1]. Hỏi @all hoặc @linh.",
      sections: [{ heading: "h", bodyMarkdown: "b [C2]" }],
      keyTakeaways: ["Một writer mỗi lúc [C1]"],
      limitations: [],
      citations: [cite("C1", "https://sqlite.org/wal_(x).html"), cite("C2", "https://example.com/2")],
    };
    const states = ["queued", "researching", "completed"] as const;
    let polls = 0;
    let delivery: Promise<unknown> = Promise.resolve();
    const adapter = new MockSlackAdapter("slack_follow_up");
    const outcome = await new ChannelDispatcher({
      auditLog: async () => {},
      checkReadiness: () => ({ ready: true, missing: [], message: "ok" }) as never,
      createRun: async () => "run-follow-1",
      enqueueJob: async () => okEnqueue(),
      deliverResult: (runId, link, reply) => {
        const done = deliverRunResult(runId, link, reply, {
          sleep: async () => {},
          loadRun: async () => {
            const status = states[polls++];
            if (status === "researching") throw new Error("SQLITE_BUSY");
            return { status, report: status === "completed" ? report : null };
          },
        });
        delivery = done;
        return done;
      },
    }).dispatch(inbound("slack_follow_up", "ev-follow", { threadId: "root-1", text: "phân tích SQLite WAL" }), adapter);
    assert.equal(outcome.status, "accepted");
    await delivery;
    assert.equal(adapter.replies.length, 2, "one acknowledgement, one result");
    assert.ok(adapter.replies[0].message.includes("run-follow-1"));
    const result = adapter.replies[1];
    assert.equal(result.threadId, "root-1");
    assert.ok(result.message.includes("https://sqlite.org/wal_%28x%29.html"));
    assert.ok(!result.message.includes("example.com/2"), "uncited source is left out");
    assert.ok(!/@(all|linh)/.test(result.message), "must not ping anyone");
  });

  await check("the checklist follows the run, the thread remembers it, and edits hit the same post", async () => {
    const { deliverRunResult, formatProgress } = await import("./run-follow-up");
    const steps = [{ id: "1", stepName: "researcher" as const, subQueryId: "a", status: "done" as const, payload: null, createdAt: "" }];
    const plan = { objective: "o", scope: "s", subQueries: [{ id: "a" }, { id: "b" }] } as never;
    assert.ok(formatProgress({ status: "researching", report: null, plan, steps }, "L")?.includes("⏳ Tìm nguồn (1/2)"));
    assert.equal(formatProgress({ status: "failed", report: null }, "L"), null);

    const calls: Array<{ url: string; method?: string; body: { message: string; root_id?: string } }> = [];
    const adapter = new MattermostChannelAdapter({
      connectionId: "mm_live",
      mmConfig: { baseUrl: "https://mm.example.com", token: "tok" } as never,
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ id: "post-1" }));
      }) as never,
    });
    const saved: Array<{ sender: string; content: string }> = [];
    const statuses = ["queued", "queued", "synthesizing", "failed"] as const;
    let polls = 0;
    let delivery: Promise<unknown> = Promise.resolve();
    await new ChannelDispatcher({
      auditLog: async () => {},
      checkReadiness: () => ({ ready: true, missing: [], message: "ok" }) as never,
      createRun: async (run) => {
        assert.ok(run.query.endsWith("Chi phí SQLite so với Postgres"), "queues the resolved brief");
        return "run-live-1";
      },
      enqueueJob: async () => okEnqueue(),
      useLlmRouter: true,
      routeIntent: async (input) => {
        assert.equal(input.history?.[0]?.content, "báo cáo trước");
        return { intent: "deep_research", reason: "r", directReply: "Nhận việc.", researchBrief: "Chi phí SQLite so với Postgres", clarifyingQuestions: [] };
      },
      threadStore: {
        upsertThread: async () => ({ id: "t1" }),
        getHistory: async () => [{ sender: "assistant", content: "báo cáo trước" }],
        appendMessage: async (m) => void saved.push(m),
      },
      deliverResult: (id, link, reply, _deps, edit) =>
        (delivery = deliverRunResult(id, link, reply, {
          sleep: async () => {},
          loadRun: async () => ({ status: statuses[polls++], report: null }),
        }, edit)) as never,
    }).dispatch(inbound("mm_live", "ev-live", { threadId: "root-9", text: "vậy cái nào rẻ hơn" }), adapter);
    await delivery;
    assert.deepEqual(calls.map((c) => c.method), ["POST", "PUT", "PUT", "POST"], "unchanged progress is not re-sent");
    assert.ok(calls[1].url.endsWith("/posts/post-1/patch"));
    assert.ok(calls[2].body.message.startsWith("Nhận việc.") && calls[2].body.message.includes("⏳ Viết báo cáo"));
    assert.equal(calls[3].body.root_id, "root-9");
    assert.deepEqual(saved.map((m) => m.sender), ["user", "assistant"]);
  });

  await check("failed, oversized and never-ending runs are answered safely", async () => {
    const { deliverRunResult, formatRunResult } = await import("./run-follow-up");
    assert.ok(formatRunResult({ status: "failed", report: null }, "LINK").includes("LINK"));
    const ids = Array.from({ length: 40 }, (_, i) => `C${i + 1}`);
    const big = formatRunResult(
      {
        status: "completed",
        report: {
          title: "t".repeat(300),
          executiveSummary: ids.map((id) => `[${id}]`).join(" ") + "x".repeat(4000),
          sections: [{ heading: "h", bodyMarkdown: "b" }],
          keyTakeaways: Array.from({ length: 9 }, () => "k".repeat(1000)),
          limitations: [],
          citations: ids.map((id) => ({ id, title: id, url: `https://e.com/${"p".repeat(200)}`, snippet: "s" })),
        },
      },
      "LINK",
    );
    assert.ok(big.length <= 4096, `message is ${big.length} chars`);
    let clock = 0;
    const outcome = await deliverRunResult("r", "LINK", async () => assert.fail("no reply on timeout"), {
      now: () => clock,
      sleep: async () => void (clock += 60_000),
      loadRun: async () => ({ status: "researching", report: null }),
    });
    assert.equal(outcome, "timeout");
  });

  await check("intent === tool_agent routes through UnifiedAgentRuntime without queueing Deep Research", async () => {
    let enqueuedJobs = 0;
    let unifiedCalls = 0;
    const adapter = new MockSlackAdapter("slack_tool_agent");
    const dispatcher = new ChannelDispatcher({
      auditLog: async () => {},
      createRun: async () => {
        enqueuedJobs += 1;
        return "unexpected";
      },
      enqueueJob: async () => {
        enqueuedJobs += 1;
        return okEnqueue();
      },
      routeIntent: async () => ({
        intent: "tool_agent",
        reason: "quick_lookup",
        clarifyingQuestions: [],
      }),
      executeUnified: async (input) => {
        unifiedCalls += 1;
        assert.equal(input.mode, "tool_agent");
        assert.equal(input.actor.role, "viewer");
        return {
          mode: "tool_agent",
          agentId: input.agentId,
          agentName: "Deep Researcher",
          runId: "rt-intent-tool-1",
          reply: "Kết quả tra cứu nhanh qua tool_agent.",
          modelUsed: "mock-fast",
          providerId: "mock",
          latencyMs: 15,
          attempts: 1,
          fallbacksUsed: 0,
          estimatedInputTokens: 30,
          estimatedOutputTokens: 15,
          estimatedCostUsd: 0,
          allowedMcpServers: [],
          toolCalls: [],
          pendingApprovals: [],
          activity: {
            kind: "tool_agent",
            status: "completed",
            summaryLine: "Đã trả lời qua Deep Researcher",
            durationMs: 15,
            costUsd: 0,
            fallbacksUsed: 0,
            modelUsed: "mock-fast",
            providerId: "mock",
            steps: [{ label: "Tool agent run", status: "done" }],
          },
        };
      },
    });

    const outcome = await dispatcher.dispatch(
      inbound("slack_tool_agent", "ev-tool-1", {
        text: "kiểm tra nhanh trạng thái server",
      }),
      adapter,
    );
    assert.equal(outcome.status, "agent_replied");
    assert.equal(unifiedCalls, 1);
    assert.equal(enqueuedJobs, 0);
    assert.equal(adapter.replies.length, 1);
    assert.ok(adapter.replies[0].message.includes("tool_agent"));
  });

  process.stdout.write(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  process.stderr.write(`Fatal test error: ${String(err)}\n`);
  process.exit(1);
});
