/**
 * Mattermost Channel Adapter (WebSocket + REST v4 + Webhook verification).
 *
 * Implements the platform-agnostic `ChannelAdapter` contract so any number of
 * Mattermost servers can run side by side inside `ChannelSupervisor`, sharing
 * `ChannelDispatcher` with other platforms.
 */
import { matchesAnyToken } from "@/mastra/auth/api-guard";
import {
  computeReconnectDelayMs,
  MattermostConfigError,
  mmRestFetch,
  editMattermostPost,
  postMattermostReply,
  resolveMattermostConfig,
  scrubMattermostText,
  shouldRespondToMattermostPost,
  type MattermostConfig,
  type MattermostPost,
} from "@/mastra/channels/adapters/mattermost-shared";
import type { WebSocketLike } from "@/worker/mattermost-ws-worker";
import type {
  ChannelAdapter,
  ChannelAdapterHandlers,
  ChannelConnectionConfig,
  ChannelConnectionStatus,
  ChannelHealth,
  ChannelReplyTarget,
  EditMessage,
  NormalizedInboundEvent,
} from "../types";

export interface MattermostAdapterDeps {
  connectionId: string;
  config?: ChannelConnectionConfig;
  mmConfig?: MattermostConfig;
  env?: Record<string, string | undefined>;
  createWebSocket?: (url: string) => WebSocketLike;
  fetchImpl?: typeof fetch;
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
}

export interface MattermostWsEnvelope {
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

function resolveConnectionMattermostConfig(
  conn?: ChannelConnectionConfig,
  env: Record<string, string | undefined> = process.env,
): MattermostConfig {
  if (!conn) {
    return resolveMattermostConfig(env);
  }
  const urlEnvName = conn.urlEnv ?? "MATTERMOST_URL";
  const tokenEnvName = conn.tokenEnv ?? "MATTERMOST_BOT_TOKEN";
  const rawUrl = (env[urlEnvName] ?? conn.baseUrl ?? "").trim();
  const rawToken = (
    env[tokenEnvName] ??
    (tokenEnvName === "MATTERMOST_BOT_TOKEN" ? env.MATTERMOST_TOKEN : "") ??
    ""
  ).trim();

  if (!rawUrl || !rawToken) {
    const missing: string[] = [];
    if (!rawUrl) missing.push(urlEnvName);
    if (!rawToken) missing.push(tokenEnvName);
    throw new MattermostConfigError(
      `Connection "${conn.id}" missing required env var(s): ${missing.join(", ")}`,
      missing,
    );
  }

  return resolveMattermostConfig({
    MATTERMOST_URL: rawUrl,
    MATTERMOST_BOT_TOKEN: rawToken,
  });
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

export class MattermostChannelAdapter implements ChannelAdapter {
  readonly connectionId: string;
  readonly platform = "mattermost" as const;
  readonly config?: ChannelConnectionConfig;

  private readonly mmConfig: MattermostConfig;
  private readonly webhookTokens: string[];
  private readonly createWebSocket: (url: string) => WebSocketLike;
  private readonly fetchImpl: typeof fetch;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly random: () => number;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private readonly logger: NonNullable<MattermostAdapterDeps["logger"]>;

  private botUserId = "";
  private botUsername = "";
  private readonly teamDomainCache = new Map<string, string>();
  private socket: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private seq = 1;
  private stopped = false;
  private status: ChannelConnectionStatus = "idle";
  private lastError: string | null = null;
  private lastEventAt: string | null = null;
  private handlers: ChannelAdapterHandlers | null = null;

  constructor(deps: MattermostAdapterDeps) {
    this.connectionId = deps.connectionId;
    this.config = deps.config;
    const env = deps.env ?? process.env;
    this.mmConfig =
      deps.mmConfig ?? resolveConnectionMattermostConfig(deps.config, env);

    const webhookEnvName = deps.config?.webhookTokenEnv ?? "MATTERMOST_WEBHOOK_TOKENS";
    this.webhookTokens = (env[webhookEnvName] ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    this.createWebSocket =
      deps.createWebSocket ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.fetchImpl = deps.fetchImpl ?? fetch;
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
  }

  async start(handlers: ChannelAdapterHandlers): Promise<void> {
    this.stopped = false;
    this.status = "starting";
    this.handlers = handlers;

    const me = (await mmRestFetch(this.mmConfig, "/users/me", {
      fetchImpl: this.fetchImpl,
    })) as { id?: unknown; username?: unknown };

    const id = typeof me.id === "string" ? me.id.trim() : "";
    const username = typeof me.username === "string" ? me.username.trim() : "";
    if (!id || !username) {
      this.status = "error";
      this.lastError = "Mattermost /users/me did not return valid bot identity.";
      throw new Error(this.lastError);
    }

    this.botUserId = id;
    this.botUsername = username;
    this.status = "healthy";
    this.lastError = null;
    this.logger.info(
      `[mattermost-adapter:${this.connectionId}] Authenticated bot identity: @${username} (${id})`,
    );
    this.connect();
  }

  get botProfile(): { id: string; username: string } | null {
    return this.botUserId
      ? { id: this.botUserId, username: this.botUsername }
      : null;
  }

  stop(): void {
    this.stopped = true;
    this.status = "stopped";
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
        // Ignore socket already closed during shutdown.
      }
    }
  }

  async replyInThread(target: ChannelReplyTarget): Promise<void> {
    await this.post(target);
  }

  async replyEditable(target: ChannelReplyTarget): Promise<EditMessage> {
    const { id } = await this.post(target);
    return async (message) => {
      if (!id) return;
      await editMattermostPost(
        this.mmConfig,
        { postId: id, message },
        { fetchImpl: this.fetchImpl },
      );
    };
  }

  private post(target: ChannelReplyTarget) {
    return postMattermostReply(
      this.mmConfig,
      {
        channelId: target.channelId,
        rootId: target.threadId,
        message: target.message,
      },
      { fetchImpl: this.fetchImpl },
    );
  }

  verifyInbound(input: {
    headers: Headers;
    body: Record<string, unknown>;
  }): boolean {
    if (this.webhookTokens.length === 0) return false;
    const token = String(input.body.token ?? "").trim();
    return matchesAnyToken(token, this.webhookTokens);
  }

  health(): ChannelHealth {
    return {
      connectionId: this.connectionId,
      platform: this.platform,
      status: this.status,
      reconnectAttempts: this.reconnectAttempts,
      lastEventAt: this.lastEventAt,
      lastError: this.lastError,
      processedCount: 0,
      duplicateCount: 0,
      rateLimitedCount: 0,
    };
  }

  private async resolveTeamDomain(teamId: string): Promise<string> {
    const key = teamId.trim();
    if (!key) return "";
    const cached = this.teamDomainCache.get(key);
    if (cached !== undefined) return cached;
    try {
      const team = (await mmRestFetch(
        this.mmConfig,
        `/teams/${encodeURIComponent(key)}`,
        { fetchImpl: this.fetchImpl },
      )) as { name?: unknown };
      const name = typeof team.name === "string" ? team.name.trim() : "";
      if (name) this.teamDomainCache.set(key, name);
      return name;
    } catch (err) {
      this.logger.warn(
        `[mattermost-adapter:${this.connectionId}] Failed to resolve team domain for ${key}: ${this.scrub(err)}`,
      );
      return "";
    }
  }

  private scrub(value: unknown): string {
    return scrubMattermostText(
      value instanceof Error ? value.message : String(value),
      [this.mmConfig.token],
    );
  }

  private connect(): void {
    if (this.stopped) return;
    const ws = this.createWebSocket(this.mmConfig.wsUrl);
    this.socket = ws;

    ws.addEventListener("open", () => {
      if (this.stopped || this.socket !== ws) return;
      ws.send(
        JSON.stringify({
          seq: this.seq++,
          action: "authentication_challenge",
          data: { token: this.mmConfig.token },
        }),
      );
    });

    ws.addEventListener("message", (ev) => {
      if (this.stopped || this.socket !== ws) return;
      void this.handleRawFrame(ev.data);
    });

    ws.addEventListener("error", (ev) => {
      if (this.stopped || this.socket !== ws) return;
      const msg = this.scrub(ev ?? "socket error");
      this.markDegraded(msg);
      this.logger.warn(`[mattermost-adapter:${this.connectionId}] Socket error: ${msg}`);
      this.handlers?.onError?.(this.connectionId, new Error(msg));
    });

    ws.addEventListener("close", (ev) => {
      // A socket we already replaced or dropped must not schedule again.
      if (this.stopped || this.socket !== ws) return;
      this.socket = null;
      const msg = `Mattermost WebSocket closed (code ${ev?.code ?? 0}).`;
      this.markDegraded(msg);
      this.logger.warn(`[mattermost-adapter:${this.connectionId}] ${msg}`);
      this.scheduleReconnect();
    });
  }

  /** A rejected token stays `error` until a later challenge is accepted. */
  private markDegraded(message: string): void {
    if (this.status === "error") return;
    this.status = "degraded";
    this.lastError = message;
  }

  private failAuth(reason: string): void {
    const msg = `Mattermost WebSocket auth failed: ${this.scrub(reason)}`;
    this.status = "error";
    this.lastError = msg;
    this.logger.error(`[mattermost-adapter:${this.connectionId}] ${msg}`);
    this.handlers?.onError?.(this.connectionId, new Error(msg));

    const active = this.socket;
    this.socket = null;
    try {
      active?.close(4001, "auth failed");
    } catch {
      // Ignore a socket the server already closed.
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delayMs = computeReconnectDelayMs(this.reconnectAttempts, {
      baseMs: this.backoffBaseMs,
      maxMs: this.backoffMaxMs,
      random: this.random,
    });
    this.reconnectAttempts += 1;
    this.logger.info(
      `[mattermost-adapter:${this.connectionId}] Reconnecting in ${delayMs}ms (attempt ${this.reconnectAttempts})`,
    );
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.connect();
    }, delayMs);
  }

  async handleRawFrame(rawData: unknown): Promise<void> {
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
      this.logger.warn(
        `[mattermost-adapter:${this.connectionId}] Ignored malformed JSON WebSocket frame.`,
      );
      return;
    }

    if (envelope.seq_reply !== undefined && envelope.status === "OK") {
      this.reconnectAttempts = 0;
      this.status = "healthy";
      this.lastError = null;
      return;
    }

    if (envelope.seq_reply !== undefined && envelope.status === "FAIL") {
      this.failAuth(envelope.error?.message ?? "authentication failed");
      return;
    }

    await this.handlePostedEvent(envelope);
  }

  async handlePostedEvent(envelope: MattermostWsEnvelope): Promise<void> {
    if (envelope.event !== "posted") return;

    const post = parsePost(envelope.data?.post);
    const channelType = envelope.data?.channel_type ?? "";

    if (
      !shouldRespondToMattermostPost({
        post,
        channelType,
        botUserId: this.botUserId,
        botUsername: this.botUsername,
      })
    ) {
      return;
    }

    const validPost = post as MattermostPost;
    const isDm = channelType.trim().toUpperCase() === "D";
    let teamDomain = (envelope.data?.team_domain ?? "").trim();
    if (!teamDomain && envelope.data?.team_id) {
      teamDomain = await this.resolveTeamDomain(envelope.data.team_id);
    }

    this.lastEventAt = new Date().toISOString();
    this.logger.info(
      `[mattermost-adapter:${this.connectionId}] Dispatching post.id=${validPost.id}`,
    );

    const inbound: NormalizedInboundEvent = {
      connectionId: this.connectionId,
      platform: "mattermost",
      externalEventId: validPost.id,
      channelId: validPost.channel_id,
      threadId: validPost.root_id?.trim() || validPost.id,
      userId: validPost.user_id ?? "unknown",
      userName: (envelope.data?.sender_name ?? "mattermost-user").replace(/^@/, ""),
      teamDomain,
      channelName: (envelope.data?.channel_name ?? "").trim() || undefined,
      text: validPost.message,
      isDirectMessage: isDm,
      isMention: !isDm,
      botUsername: this.botUsername,
      receivedAt: this.lastEventAt,
    };
    try {
      await this.handlers?.onEvent(inbound);
    } catch (err) {
      // The socket has no redelivery: the dispatcher's reply is all there is.
      this.logger.error(
        `[mattermost-adapter:${this.connectionId}] Dispatch failed for post.id=${validPost.id}: ${this.scrub(err)}`,
      );
    }
  }
}
