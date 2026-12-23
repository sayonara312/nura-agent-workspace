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
  postMattermostReply,
  resolveMattermostConfig,
  scrubMattermostText,
  shouldRespondToMattermostPost,
  type MattermostConfig,
  type MattermostPost,
} from "@/mastra/integrations/mattermost-shared";
import type { WebSocketLike } from "@/worker/mattermost-ws-worker";
import type {
  ChannelAdapter,
  ChannelAdapterHandlers,
  ChannelConnectionConfig,
  ChannelConnectionStatus,
  ChannelHealth,
  ChannelReplyTarget,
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
    this.connect();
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
    await postMattermostReply(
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
    } catch {
      return "";
    }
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
      const msg = scrubMattermostText(
        ev instanceof Error ? ev.message : String(ev ?? "socket error"),
        [this.mmConfig.token],
      );
      this.status = "degraded";
      this.lastError = msg;
      this.handlers?.onError?.(this.connectionId, new Error(msg));
    });

    ws.addEventListener("close", () => {
      if (this.socket === ws) {
        this.socket = null;
      }
      if (this.stopped) return;
      this.status = "degraded";
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delayMs = computeReconnectDelayMs(this.reconnectAttempts, {
      baseMs: this.backoffBaseMs,
      maxMs: this.backoffMaxMs,
      random: this.random,
    });
    this.reconnectAttempts += 1;
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.connect();
    }, delayMs);
  }

  async handleRawFrame(rawData: unknown): Promise<void> {
    const rawText = typeof rawData === "string" ? rawData : String(rawData ?? "");
    if (!rawText.trim()) return;

    let envelope: MattermostWsEnvelope;
    try {
      envelope = JSON.parse(rawText) as MattermostWsEnvelope;
    } catch {
      return;
    }

    if (envelope.seq_reply !== undefined && envelope.status === "OK") {
      this.reconnectAttempts = 0;
      this.status = "healthy";
      this.lastError = null;
      return;
    }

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

    await this.handlers?.onEvent({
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
    });
  }
}
