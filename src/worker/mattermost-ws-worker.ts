/**
 * Standalone outbound Mattermost WebSocket Bot Worker.
 *
 * Connects to `wss://<MATTERMOST_URL>/api/v4/websocket` (or `ws://` for http),
 * authenticates using `authentication_challenge` with `MATTERMOST_BOT_TOKEN`,
 * listens for `posted` events (DMs or `@<bot_username>` mentions),
 * dispatches research jobs through the shared RBAC/dedup/rate-limit/queue layer,
 * and replies exactly once per unique `post.id` inside the original thread (`root_id`).
 *
 * Run via: `npm run worker:mattermost`
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendAuditLog } from "@/db/governance-repository";
import { createResearchRun } from "@/db/repository";
import { loadChannelRegistryConfig } from "@/mastra/channels/registry";
import { SqliteChannelEventStore } from "@/mastra/channels/sqlite-event-store";
import {
  computeReconnectDelayMs,
  MattermostConfigError,
  MattermostRateLimiter,
  mmRestFetch,
  PostDeduplicator,
  postMattermostReply,
  resolveMattermostConfig,
  resolveMattermostDispatchContext,
  scrubMattermostText,
  shouldRespondToMattermostPost,
  type MattermostConfig,
  type MattermostPost,
} from "@/mastra/integrations/mattermost-shared";
import {
  checkLiveResearchReadiness,
  type LiveResearchReadiness,
} from "@/mastra/models/credentials";
import { enqueueResearchJob } from "@/worker/queue";
import type { ResearchJobPayload } from "@/worker/research-worker";

export interface PostDeduplicatorLike {
  tryAcquire(postId: string): boolean;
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
    tryAcquire: (postId) => store.tryAcquire("mattermost_default", postId),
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
  createRun?: (input: {
    query: string;
    mode: "live";
    maxSubAgents: number;
  }) => Promise<string>;
  enqueueJob?: (payload: ResearchJobPayload) => Promise<{
    provider: string;
    enqueuedAt: string;
    externalJobId?: string;
  }>;
  auditLog?: (entry: {
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    detail?: Record<string, unknown>;
  }) => Promise<unknown>;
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
}

interface MattermostWsEnvelope {
  event?: string;
  status?: string;
  seq_reply?: number;
  error?: { message?: string };
  data?: {
    post?: string | MattermostPost;
    channel_type?: string;
    channel_name?: string;
    team_id?: string;
    team_domain?: string;
    sender_name?: string;
  };
}

function parsePost(raw: string | MattermostPost | undefined): MattermostPost | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as MattermostPost;
      }
      return null;
    } catch {
      return null;
    }
  }
  return raw;
}

export class MattermostWsWorker {
  private readonly config: MattermostConfig;
  private readonly createWebSocket: (url: string) => WebSocketLike;
  private readonly fetchImpl: typeof fetch;
  private readonly checkReadiness: () => LiveResearchReadiness;
  private readonly createRun: MattermostWsWorkerDeps["createRun"] & object;
  private readonly enqueueJob: MattermostWsWorkerDeps["enqueueJob"] & object;
  private readonly auditLog: MattermostWsWorkerDeps["auditLog"] & object;
  private readonly deduplicator: PostDeduplicatorLike;
  private readonly rateLimiter: MattermostRateLimiter;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly random: () => number;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private readonly logger: NonNullable<MattermostWsWorkerDeps["logger"]>;
  private readonly appUrl: string;

  private botProfile: MattermostBotProfile | null = null;
  private readonly teamDomainCache = new Map<string, string>();
  private socket: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private seq = 1;
  private stopped = false;

  constructor(deps: MattermostWsWorkerDeps = {}) {
    this.config = deps.config ?? resolveMattermostConfig();
    this.createWebSocket =
      deps.createWebSocket ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.checkReadiness = deps.checkReadiness ?? checkLiveResearchReadiness;
    this.createRun = deps.createRun ?? createResearchRun;
    this.enqueueJob = deps.enqueueJob ?? enqueueResearchJob;
    this.auditLog = deps.auditLog ?? appendAuditLog;
    this.deduplicator = deps.deduplicator ?? new PostDeduplicator();
    this.rateLimiter = deps.rateLimiter ?? new MattermostRateLimiter();
    this.backoffBaseMs = deps.backoffBaseMs ?? 1_000;
    this.backoffMaxMs = deps.backoffMaxMs ?? 30_000;
    this.random = deps.random ?? Math.random;
    this.setTimeoutFn = deps.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = deps.clearTimeoutFn ?? clearTimeout;
    this.logger = deps.logger ?? {
      info: (msg) => process.stdout.write(`${msg}\n`),
      warn: (msg) => process.stderr.write(`${msg}\n`),
      error: (msg) => process.stderr.write(`${msg}\n`),
    };
    this.appUrl = (deps.appUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? "")
      .trim()
      .replace(/\/+$/, "");
  }

  get profile(): MattermostBotProfile | null {
    return this.botProfile;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  get currentReconnectAttempt(): number {
    return this.reconnectAttempt;
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.botProfile = await this.fetchBotProfile();
    this.logger.info(
      `[mattermost-ws] Authenticated bot identity: @${this.botProfile.username} (${this.botProfile.id})`,
    );
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      this.clearTimeoutFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      const active = this.socket;
      this.socket = null;
      try {
        active.close(1000, "shutdown");
      } catch {
        // Socket may already be closing/closed during shutdown.
      }
    }
    this.logger.info("[mattermost-ws] Worker stopped cleanly.");
  }

  private async fetchBotProfile(): Promise<MattermostBotProfile> {
    const me = (await mmRestFetch(this.config, "/users/me", {
      fetchImpl: this.fetchImpl,
    })) as { id?: unknown; username?: unknown };

    const id = typeof me.id === "string" ? me.id.trim() : "";
    const username = typeof me.username === "string" ? me.username.trim() : "";
    if (!id || !username) {
      throw new Error(
        "Mattermost /users/me did not return valid bot id and username.",
      );
    }
    return { id, username };
  }

  private async resolveTeamDomain(teamId: string): Promise<string> {
    const key = teamId.trim();
    if (!key) return "";
    const cached = this.teamDomainCache.get(key);
    if (cached !== undefined) return cached;

    try {
      const team = (await mmRestFetch(
        this.config,
        `/teams/${encodeURIComponent(key)}`,
        { fetchImpl: this.fetchImpl },
      )) as { name?: unknown };
      const name = typeof team.name === "string" ? team.name.trim() : "";
      if (name) {
        this.teamDomainCache.set(key, name);
      }
      return name;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `[mattermost-ws] Failed to resolve team domain for ${key}: ${scrubMattermostText(msg, [this.config.token])}`,
      );
      return "";
    }
  }

  private connect(): void {
    if (this.stopped) return;

    this.logger.info(`[mattermost-ws] Connecting to ${this.config.wsUrl}`);
    const ws = this.createWebSocket(this.config.wsUrl);
    this.socket = ws;

    ws.addEventListener("open", () => {
      if (this.stopped || this.socket !== ws) return;
      const challengeSeq = this.seq++;
      ws.send(
        JSON.stringify({
          seq: challengeSeq,
          action: "authentication_challenge",
          data: { token: this.config.token },
        }),
      );
      this.logger.info("[mattermost-ws] Sent authentication_challenge.");
    });

    ws.addEventListener("message", (ev) => {
      if (this.stopped || this.socket !== ws) return;
      void this.handleRawMessage(ev.data);
    });

    ws.addEventListener("error", (ev) => {
      const detail = ev instanceof Error ? ev.message : String(ev ?? "unknown");
      this.logger.warn(
        `[mattermost-ws] Socket error: ${scrubMattermostText(detail, [this.config.token])}`,
      );
    });

    ws.addEventListener("close", (ev) => {
      if (this.socket === ws) {
        this.socket = null;
      }
      if (this.stopped) return;
      const code = ev?.code ?? 0;
      const reason = ev?.reason ? ` (${ev.reason})` : "";
      this.logger.warn(`[mattermost-ws] Socket closed with code ${code}${reason}.`);
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delayMs = computeReconnectDelayMs(this.reconnectAttempt, {
      baseMs: this.backoffBaseMs,
      maxMs: this.backoffMaxMs,
      random: this.random,
    });
    this.reconnectAttempt += 1;
    this.logger.info(
      `[mattermost-ws] Reconnecting in ${delayMs}ms (attempt ${this.reconnectAttempt})`,
    );
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        this.connect();
      }
    }, delayMs);
  }

  async handleRawMessage(rawData: unknown): Promise<void> {
    const rawText =
      typeof rawData === "string"
        ? rawData
        : rawData instanceof ArrayBuffer
          ? Buffer.from(rawData).toString("utf8")
          : String(rawData ?? "");

    if (!rawText.trim()) return;

    let envelope: MattermostWsEnvelope;
    try {
      envelope = JSON.parse(rawText) as MattermostWsEnvelope;
    } catch {
      this.logger.warn("[mattermost-ws] Ignored malformed JSON WebSocket frame.");
      return;
    }

    // Auth challenge acknowledgement resets backoff counter
    if (envelope.seq_reply !== undefined && envelope.status === "OK") {
      this.reconnectAttempt = 0;
      this.logger.info("[mattermost-ws] WebSocket authentication confirmed.");
      return;
    }

    if (envelope.seq_reply !== undefined && envelope.status === "FAIL") {
      const errMsg = scrubMattermostText(
        envelope.error?.message ?? "authentication failed",
        [this.config.token],
      );
      this.logger.error(`[mattermost-ws] WebSocket auth failed: ${errMsg}`);
      return;
    }

    if (envelope.event !== "posted") {
      return;
    }

    await this.handlePostedEvent(envelope);
  }

  async handlePostedEvent(envelope: MattermostWsEnvelope): Promise<void> {
    const profile = this.botProfile;
    if (!profile) return;

    const post = parsePost(envelope.data?.post);
    const channelType = envelope.data?.channel_type ?? "";

    if (
      !shouldRespondToMattermostPost({
        post,
        channelType,
        botUserId: profile.id,
        botUsername: profile.username,
      })
    ) {
      return;
    }

    // Type narrowing guaranteed by shouldRespondToMattermostPost
    const validPost = post as MattermostPost;

    // Idempotent deduplication by post.id
    if (!this.deduplicator.tryAcquire(validPost.id)) {
      this.logger.info(`[mattermost-ws] Skipped duplicate post.id=${validPost.id}`);
      return;
    }

    const rootId = validPost.root_id?.trim() || validPost.id;
    const senderName = (envelope.data?.sender_name ?? "mattermost-user")
      .trim()
      .replace(/^@/, "");
    const channelName = (envelope.data?.channel_name ?? "").trim();

    // Per-user rate limit
    const rateKey = validPost.user_id?.trim() || senderName;
    const rate = this.rateLimiter.check(rateKey);
    if (!rate.allowed) {
      await this.safeReply(
        validPost.channel_id,
        rootId,
        `Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ${Math.ceil(rate.retryAfterMs / 1000)}s.`,
      );
      return;
    }

    let teamDomain = (envelope.data?.team_domain ?? "").trim();
    if (!teamDomain && envelope.data?.team_id) {
      teamDomain = await this.resolveTeamDomain(envelope.data.team_id);
    }

    const dispatch = resolveMattermostDispatchContext({
      text: validPost.message,
      teamDomain,
      channelName,
      userName: senderName,
      botUsername: profile.username,
    });

    if (dispatch.cleanedQuery.length < 3) {
      await this.safeReply(
        validPost.channel_id,
        rootId,
        `Xin hãy nhập nội dung cần nghiên cứu (tối thiểu 3 ký tự). Ví dụ: \`@${profile.username} tóm tắt sự cố API hôm nay\``,
      );
      return;
    }

    const readiness = this.checkReadiness();
    if (!readiness.ready) {
      await this.auditLog({
        actorRole: dispatch.role,
        action: "worker.mattermost_ws_blocked",
        targetType: "mattermost_post",
        targetId: validPost.id,
        detail: {
          code: "LIVE_KEYS_MISSING",
          missing: readiness.missing,
          teamDomain,
        },
      });
      await this.safeReply(
        validPost.channel_id,
        rootId,
        `LIVE_KEYS_MISSING: ${readiness.message}`,
      );
      return;
    }

    const runId = await this.createRun({
      query: dispatch.enrichedQuery,
      mode: "live",
      maxSubAgents: 3,
    });

    await this.auditLog({
      actorRole: dispatch.role,
      action: "worker.mattermost_ws_accepted",
      targetType: "research_run",
      targetId: runId,
      detail: {
        postId: validPost.id,
        channelId: validPost.channel_id,
        teamDomain,
        redactedCount: dispatch.redactedCount,
        injectionHitCount: dispatch.injectionHits.length,
      },
    });

    await this.enqueueJob({
      runId,
      query: dispatch.enrichedQuery,
      maxSubAgents: 3,
      mode: "live",
      role: dispatch.role,
      allowedMcpServers: dispatch.allowedMcpServers,
    });

    const linkLine = this.appUrl
      ? `\nTheo dõi trực tiếp: ${this.appUrl}/?run=${runId}`
      : `\nRun ID: \`${runId}\` (mở \`/?run=${runId}\` trên workspace)`;

    await this.safeReply(
      validPost.channel_id,
      rootId,
      `Đã nhận yêu cầu từ @${senderName} (**LIVE** · scope: \`${dispatch.role}\`): *${dispatch.sanitizedQuery}*${linkLine}`,
    );
  }

  private async safeReply(
    channelId: string,
    rootId: string,
    message: string,
  ): Promise<void> {
    try {
      await postMattermostReply(
        this.config,
        { channelId, rootId, message },
        { fetchImpl: this.fetchImpl },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `[mattermost-ws] Failed to reply in channel=${channelId} root=${rootId}: ${scrubMattermostText(msg, [this.config.token])}`,
      );
    }
  }
}

async function main(): Promise<void> {
  // Fail-closed immediately if required env vars are missing or blocked.
  const config = resolveMattermostConfig();
  const deduplicator = createLegacyWorkerDeduplicator();
  const worker = new MattermostWsWorker({ config, deduplicator });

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
