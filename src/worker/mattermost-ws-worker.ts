/**
 * Standalone outbound Mattermost WebSocket Bot Worker (single instance, env config).
 *
 * A thin shell: the socket, auth, reconnect and replies live in
 * `MattermostChannelAdapter`; dedup, rate limit, RBAC, readiness and queueing in
 * `ChannelDispatcher`, the same path `npm run worker:channels` uses.
 *
 * Run via: `npm run worker:mattermost`
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendAuditLog } from "@/db/governance-repository";
import {
  MattermostChannelAdapter,
  type MattermostWsEnvelope,
} from "@/mastra/channels/adapters/mattermost-adapter";
import {
  ChannelDispatcher,
  type ChannelDispatcherDeps,
} from "@/mastra/channels/dispatcher";
import { deliverRunResult } from "@/mastra/channels/run-follow-up";
import { loadChannelRegistryConfig } from "@/mastra/channels/registry";
import { SqliteChannelEventStore } from "@/mastra/channels/sqlite-event-store";
import {
  MattermostConfigError,
  MattermostRateLimiter,
  PostDeduplicator,
  resolveMattermostConfig,
  scrubMattermostText,
  type MattermostConfig,
} from "@/mastra/channels/adapters/mattermost-shared";
import type { LiveResearchReadiness } from "@/mastra/models/credentials";
import type { ResearchJobPayload } from "@/worker/research-worker";

const CONNECTION_ID = "mattermost_default";

/** Audit action names this worker has always written. */
const AUDIT_ACTIONS: Record<string, string> = {
  "channel.inbound_blocked": "worker.mattermost_ws_blocked",
  "channel.inbound_accepted": "worker.mattermost_ws_accepted",
};

export interface PostDeduplicatorLike {
  tryAcquire(postId: string): boolean;
  release?(postId: string): void;
}

/**
 * Durable deduplicator for the legacy single-instance worker. Refuses to start
 * when a channel registry file exists, because that file (enabled flags, role
 * maps) is only honoured by `npm run worker:channels`.
 */
export function createLegacyWorkerDeduplicator(options?: {
  configPath?: string;
  env?: Record<string, string | undefined>;
}): PostDeduplicatorLike {
  const registry = loadChannelRegistryConfig(options);
  if (registry.source === "file" || registry.source === "malformed") {
    throw new MattermostConfigError(
      "A channel registry config is present. Run `npm run worker:channels` instead of the legacy Mattermost worker.",
    );
  }
  const store = new SqliteChannelEventStore({ env: options?.env });
  return {
    tryAcquire: (postId) => store.tryAcquire(CONNECTION_ID, postId),
    release: (postId) => store.release(CONNECTION_ID, postId),
  };
}

/** Minimal WebSocket-like interface compatible with Node 24 global WebSocket and test fakes. */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (ev?: { code?: number; reason?: string }) => void): void;
  addEventListener(type: "error", listener: (ev?: unknown) => void): void;
}

export interface MattermostBotProfile {
  id: string;
  username: string;
}

export interface MattermostWsWorkerDeps {
  config?: MattermostConfig;
  createWebSocket?: (url: string) => WebSocketLike;
  fetchImpl?: typeof fetch;
  checkReadiness?: () => LiveResearchReadiness;
  createRun?: ChannelDispatcherDeps["createRun"];
  enqueueJob?: (payload: ResearchJobPayload) => Promise<{
    provider: string;
    enqueuedAt: string;
    externalJobId?: string;
  }>;
  auditLog?: ChannelDispatcherDeps["auditLog"];
  deduplicator?: PostDeduplicatorLike;
  rateLimiter?: MattermostRateLimiter;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  random?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  logger?: {
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
  };
  appUrl?: string;
  useLlmRouter?: boolean;
  deliverResult?: ChannelDispatcherDeps["deliverResult"];
}

export class MattermostWsWorker {
  private readonly adapter: MattermostChannelAdapter;
  private readonly dispatcher: ChannelDispatcher;
  private readonly logger: NonNullable<MattermostWsWorkerDeps["logger"]>;
  private stopped = false;

  constructor(deps: MattermostWsWorkerDeps = {}) {
    this.logger = deps.logger ?? {
      info: (msg) => process.stdout.write(`${msg}\n`),
      warn: (msg) => process.stderr.write(`${msg}\n`),
      error: (msg) => process.stderr.write(`${msg}\n`),
    };
    this.adapter = new MattermostChannelAdapter({
      connectionId: CONNECTION_ID,
      mmConfig: deps.config ?? resolveMattermostConfig(),
      createWebSocket: deps.createWebSocket,
      fetchImpl: deps.fetchImpl,
      backoffBaseMs: deps.backoffBaseMs,
      backoffMaxMs: deps.backoffMaxMs,
      random: deps.random,
      setTimeoutFn: deps.setTimeoutFn,
      clearTimeoutFn: deps.clearTimeoutFn,
      logger: this.logger,
    });

    const dedup = deps.deduplicator ?? new PostDeduplicator();
    const auditLog = deps.auditLog ?? appendAuditLog;
    this.dispatcher = new ChannelDispatcher({
      // One connection, so the post ID alone is the dedup key.
      eventStore: {
        tryAcquire: (_connectionId, postId) => dedup.tryAcquire(postId),
        has: () => false,
        release: (_connectionId, postId) => dedup.release?.(postId),
      },
      rateLimiter: deps.rateLimiter ?? new MattermostRateLimiter(),
      checkReadiness: deps.checkReadiness,
      createRun: deps.createRun,
      enqueueJob: deps.enqueueJob,
      auditLog: (entry) =>
        auditLog({ ...entry, action: AUDIT_ACTIONS[entry.action] ?? entry.action }),
      appUrl: deps.appUrl,
      useLlmRouter: deps.useLlmRouter,
      deliverResult: deps.deliverResult,
    });
  }

  get profile(): MattermostBotProfile | null {
    return this.adapter.botProfile;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  get currentReconnectAttempt(): number {
    return this.adapter.health().reconnectAttempts;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.adapter.start({
      onEvent: async (event) => {
        await this.dispatcher.dispatch(event, this.adapter);
      },
    });
  }

  stop(): void {
    this.stopped = true;
    this.adapter.stop();
    this.logger.info("[mattermost-ws] Worker stopped cleanly.");
  }

  async handleRawMessage(rawData: unknown): Promise<void> {
    await this.adapter.handleRawFrame(rawData);
  }

  async handlePostedEvent(envelope: MattermostWsEnvelope): Promise<void> {
    await this.adapter.handlePostedEvent(envelope);
  }
}

async function main(): Promise<void> {
  // Fail-closed immediately if required env vars are missing or blocked.
  const config = resolveMattermostConfig();
  const deduplicator = createLegacyWorkerDeduplicator();
  const worker = new MattermostWsWorker({
    config,
    deduplicator,
    useLlmRouter: true,
    deliverResult: deliverRunResult,
  });

  const shutdown = (signal: string) => {
    process.stdout.write(`[mattermost-ws] Received ${signal}, shutting down...\n`);
    worker.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  await worker.start();
}

const isDirectEntry = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
})();

if (isDirectEntry) {
  main().catch((err) => {
    if (err instanceof MattermostConfigError) {
      process.stderr.write(`[mattermost-ws] Startup blocked: ${err.message}\n`);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(
        `[mattermost-ws] Fatal error: ${scrubMattermostText(msg, [process.env.MATTERMOST_BOT_TOKEN ?? ""])}\n`,
      );
    }
    process.exit(1);
  });
}
