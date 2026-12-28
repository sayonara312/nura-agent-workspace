/**
 * Telegram Bot API Channel Adapter (long-polling `getUpdates` + `sendMessage`).
 *
 * Implements the platform-agnostic `ChannelAdapter` contract with zero public
 * webhook requirement and zero external SDK dependencies. Registers cleanly via
 * `registerChannelAdapterFactory("telegram", ...)` without touching
 * `ChannelSupervisor` or `ChannelDispatcher`.
 */
import { matchesAnyToken } from "@/mastra/auth/api-guard";
import {
  computeReconnectDelayMs,
  hasBotMention,
  scrubMattermostText,
} from "@/mastra/channels/adapters/mattermost-shared";
import { validateProviderBaseUrl } from "@/mastra/models/ssrf-guard";
import { sanitizeUntrustedContent } from "@/mastra/security/prompt-guard";
import type {
  ChannelAdapter,
  ChannelAdapterHandlers,
  ChannelConnectionConfig,
  ChannelConnectionStatus,
  ChannelHealth,
  ChannelReplyTarget,
  EditMessage,
} from "../types";

export const DEFAULT_TELEGRAM_API_BASE_URL = "https://api.telegram.org";
const DEFAULT_POLL_TIMEOUT_SEC = 25;
const DEFAULT_REQUEST_TIMEOUT_MS = 35_000;

export interface TelegramConfig {
  baseUrl: string;
  token: string;
  pollTimeoutSec: number;
}

export class TelegramConfigError extends Error {
  readonly missingVars: string[];

  constructor(message: string, missingVars: string[] = []) {
    super(message);
    this.name = "TelegramConfigError";
    this.missingVars = missingVars;
  }
}

class TelegramApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel" | string;
  title?: string;
  username?: string;
}

export interface TelegramMessageEntity {
  type: string;
  offset: number;
  length: number;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  reply_to_message?: { message_id: number };
  entities?: TelegramMessageEntity[];
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export interface TelegramAdapterDeps {
  connectionId: string;
  config?: ChannelConnectionConfig;
  tgConfig?: TelegramConfig;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  pollTimeoutSec?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  random?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  /** Disabled automatically on `start()` when `pollLoopEnabled` is false (useful in tests). */
  pollLoopEnabled?: boolean;
  logger?: {
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
  };
}

function scrubTelegramText(raw: string, token: string): string {
  const withoutToken = token.trim().length >= 4 ? raw.split(token).join("[REDACTED_TELEGRAM_TOKEN]") : raw;
  return scrubMattermostText(withoutToken);
}

/**
 * Validates and resolves Telegram Bot API config with SSRF protection.
 * Fails closed when the bot token env var is missing or baseUrl is unsafe.
 */
export function resolveTelegramConfig(
  conn?: ChannelConnectionConfig,
  env: Record<string, string | undefined> = process.env,
): TelegramConfig {
  const tokenEnvName = conn?.tokenEnv ?? "TELEGRAM_BOT_TOKEN";
  const urlEnvName = conn?.urlEnv;
  const rawToken = (env[tokenEnvName] ?? "").trim();

  if (!rawToken) {
    throw new TelegramConfigError(
      `Connection "${conn?.id ?? "telegram"}" missing required env var(s): ${tokenEnvName}`,
      [tokenEnvName],
    );
  }

  const rawBaseUrl = (
    (urlEnvName ? env[urlEnvName] : undefined) ??
    conn?.baseUrl ??
    DEFAULT_TELEGRAM_API_BASE_URL
  ).trim();

  const urlCheck = validateProviderBaseUrl(rawBaseUrl, { allowLocal: false });
  if (!urlCheck.ok) {
    throw new TelegramConfigError(
      `Invalid Telegram API base URL (${urlCheck.reason}): ${urlCheck.error}`,
    );
  }

  return {
    baseUrl: urlCheck.normalized,
    token: rawToken,
    pollTimeoutSec: DEFAULT_POLL_TIMEOUT_SEC,
  };
}

/**
 * Determines whether the bot should respond to an incoming Telegram message:
 * - Ignores empty text, self messages, and messages authored by bots.
 * - Responds to private DMs (`chat.type === "private"`).
 * - Responds to group/supergroup messages mentioning `@<botUsername>`.
 */
export function shouldRespondToTelegramMessage(input: {
  message: TelegramMessage | undefined;
  botId: number;
  botUsername: string;
}): boolean {
  const { message, botId, botUsername } = input;
  if (!message || typeof message.text !== "string" || !message.text.trim()) {
    return false;
  }
  if (message.from?.is_bot) return false;
  if (botId > 0 && message.from?.id === botId) return false;
  if (message.chat.type === "private") return true;
  if (hasBotMention(message.text, botUsername)) return true;

  const cleanUser = botUsername.trim().replace(/^@/, "").toLowerCase();
  if (!cleanUser || !Array.isArray(message.entities)) return false;

  return message.entities.some((entity) => {
    if (entity.type !== "mention" && entity.type !== "bot_command") return false;
    const token = message.text!
      .slice(entity.offset, entity.offset + entity.length)
      .toLowerCase();
    return token === `@${cleanUser}` || token.endsWith(`@${cleanUser}`);
  });
}

export class TelegramChannelAdapter implements ChannelAdapter {
  readonly connectionId: string;
  readonly platform = "telegram" as const;
  readonly config?: ChannelConnectionConfig;

  private readonly tgConfig: TelegramConfig;
  private readonly webhookTokens: string[];
  private readonly fetchImpl: typeof fetch;
  private readonly pollTimeoutSec: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly random: () => number;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private readonly pollLoopEnabled: boolean;
  private readonly logger: NonNullable<TelegramAdapterDeps["logger"]>;

  private botId = 0;
  private botUsername = "";
  private nextOffset = 0;
  private stopped = false;
  private activeAbort: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private status: ChannelConnectionStatus = "idle";
  private lastError: string | null = null;
  private lastEventAt: string | null = null;
  private handlers: ChannelAdapterHandlers | null = null;

  constructor(deps: TelegramAdapterDeps) {
    this.connectionId = deps.connectionId;
    this.config = deps.config;
    const env = deps.env ?? process.env;
    this.tgConfig = deps.tgConfig ?? resolveTelegramConfig(deps.config, env);

    if (deps.tgConfig) {
      const check = validateProviderBaseUrl(deps.tgConfig.baseUrl, { allowLocal: false });
      if (!check.ok) {
        throw new TelegramConfigError(
          `Invalid Telegram API base URL (${check.reason}): ${check.error}`,
        );
      }
    }

    const webhookEnvName = deps.config?.webhookTokenEnv ?? "TELEGRAM_WEBHOOK_SECRET";
    this.webhookTokens = (env[webhookEnvName] ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.pollTimeoutSec = deps.pollTimeoutSec ?? this.tgConfig.pollTimeoutSec;
    this.backoffBaseMs = deps.backoffBaseMs ?? 1_000;
    this.backoffMaxMs = deps.backoffMaxMs ?? 30_000;
    this.random = deps.random ?? Math.random;
    this.setTimeoutFn = deps.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = deps.clearTimeoutFn ?? clearTimeout;
    this.pollLoopEnabled = deps.pollLoopEnabled ?? true;
    this.logger = deps.logger ?? {
      info: (msg) => process.stdout.write(`${msg}\n`),
      warn: (msg) => process.stderr.write(`${msg}\n`),
      error: (msg) => process.stderr.write(`${msg}\n`),
    };
  }

  private endpoint(method: string): string {
    const cleanBase = this.tgConfig.baseUrl.replace(/\/+$/, "");
    return `${cleanBase}/bot${this.tgConfig.token}/${method}`;
  }

  private async callApi<T>(
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = this.setTimeoutFn(
      () => controller.abort(),
      Math.max(DEFAULT_REQUEST_TIMEOUT_MS, (this.pollTimeoutSec + 10) * 1_000),
    );
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      const res = await this.fetchImpl(this.endpoint(method), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body !== undefined ? JSON.stringify(body) : "{}",
        signal: controller.signal,
      });

      const rawText = await res.text();
      if (!res.ok) {
        throw new TelegramApiError(
          `Telegram API ${method} HTTP ${res.status}: ${scrubTelegramText(rawText, this.tgConfig.token)}`,
          res.status,
        );
      }

      const parsed = (rawText ? JSON.parse(rawText) : {}) as TelegramApiResponse<T>;
      if (!parsed.ok) {
        throw new TelegramApiError(
          `Telegram API ${method} error ${parsed.error_code ?? "unknown"}: ${scrubTelegramText(parsed.description ?? "request failed", this.tgConfig.token)}`,
          parsed.error_code,
        );
      }
      return parsed.result as T;
    } finally {
      this.clearTimeoutFn(timer);
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  async start(handlers: ChannelAdapterHandlers): Promise<void> {
    this.stopped = false;
    this.status = "starting";
    this.handlers = handlers;

    const me = await this.callApi<TelegramUser>("getMe");
    const id = typeof me?.id === "number" ? me.id : 0;
    const username = typeof me?.username === "string" ? me.username.trim() : "";

    if (!id || !username) {
      this.status = "error";
      this.lastError = "Telegram getMe did not return valid bot identity.";
      throw new Error(this.lastError);
    }

    this.botId = id;
    this.botUsername = username;
    this.status = "healthy";
    this.lastError = null;
    this.reconnectAttempts = 0;

    if (this.pollLoopEnabled) {
      this.scheduleNextPoll(0);
    }
  }

  stop(): void {
    this.stopped = true;
    this.status = "stopped";
    if (this.reconnectTimer !== null) {
      this.clearTimeoutFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
  }

  async replyInThread(target: ChannelReplyTarget): Promise<void> {
    await this.sendMessage(target);
  }

  async replyEditable(target: ChannelReplyTarget): Promise<EditMessage> {
    const sent = await this.sendMessage(target);
    return async (message) => {
      if (!sent?.message_id) return;
      await this.callApi("editMessageText", {
        chat_id: target.channelId,
        message_id: sent.message_id,
        text: sanitizeUntrustedContent(message).sanitized,
      });
    };
  }

  private async sendMessage(target: ChannelReplyTarget): Promise<{ message_id?: number }> {
    const safeMessage = sanitizeUntrustedContent(target.message).sanitized;
    const payload: Record<string, unknown> = {
      chat_id: target.channelId,
      text: safeMessage,
    };
    const numericReplyId = Number(target.threadId);
    if (Number.isInteger(numericReplyId) && numericReplyId > 0) {
      payload.reply_to_message_id = numericReplyId;
    }
    return this.callApi<{ message_id?: number }>("sendMessage", payload);
  }

  verifyInbound(input: {
    headers: Headers;
    body: Record<string, unknown>;
  }): boolean {
    if (this.webhookTokens.length === 0) return false;
    const secret = (input.headers.get("x-telegram-bot-api-secret-token") ?? "").trim();
    return matchesAnyToken(secret, this.webhookTokens);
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

  /**
   * Executes one long-polling cycle (`getUpdates`) and dispatches matching updates.
   * Exposed for deterministic unit/contract tests without running an infinite loop.
   */
  async pollOnce(signal?: AbortSignal): Promise<number> {
    const updates = await this.callApi<TelegramUpdate[]>(
      "getUpdates",
      {
        offset: this.nextOffset,
        timeout: this.pollTimeoutSec,
        allowed_updates: ["message"],
      },
      signal,
    );

    if (!Array.isArray(updates) || updates.length === 0) {
      return 0;
    }

    let dispatched = 0;
    for (const update of updates) {
      // Acknowledge only after handling: a throw keeps the offset here, so
      // Telegram redelivers this update and the ones after it.
      const didDispatch = await this.handleUpdate(update);
      if (didDispatch) dispatched += 1;
      if (typeof update.update_id === "number" && update.update_id >= this.nextOffset) {
        this.nextOffset = update.update_id + 1;
      }
    }

    return dispatched;
  }

  async handleUpdate(update: TelegramUpdate): Promise<boolean> {
    const message = update.message;
    if (
      !shouldRespondToTelegramMessage({
        message,
        botId: this.botId,
        botUsername: this.botUsername,
      })
    ) {
      return false;
    }

    const validMessage = message as TelegramMessage;
    const isDm = validMessage.chat.type === "private";
    const externalEventId = String(update.update_id);
    const threadId = String(
      validMessage.message_thread_id ??
        validMessage.reply_to_message?.message_id ??
        validMessage.message_id,
    );
    const userName = (
      validMessage.from?.username ||
      validMessage.from?.first_name ||
      "telegram-user"
    ).replace(/^@/, "");
    const teamDomain = (
      validMessage.chat.username ||
      validMessage.chat.title ||
      validMessage.chat.type ||
      ""
    ).trim();

    this.lastEventAt = new Date().toISOString();
    this.logger.info(
      `[telegram-adapter:${this.connectionId}] Dispatching update_id=${externalEventId}`,
    );

    await this.handlers?.onEvent({
      connectionId: this.connectionId,
      platform: "telegram",
      externalEventId,
      channelId: String(validMessage.chat.id),
      threadId,
      userId: String(validMessage.from?.id ?? "unknown"),
      userName,
      teamDomain,
      roleScopeKey: String(validMessage.chat.id),
      channelName: (validMessage.chat.title || validMessage.chat.username || "").trim() || undefined,
      text: validMessage.text ?? "",
      isDirectMessage: isDm,
      isMention: !isDm,
      botUsername: this.botUsername,
      receivedAt: this.lastEventAt,
    });

    return true;
  }

  private scheduleNextPoll(delayMs: number): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    this.reconnectTimer = this.setTimeoutFn(() => {
      this.reconnectTimer = null;
      void this.runPollCycle();
    }, delayMs);
  }

  private async runPollCycle(): Promise<void> {
    if (this.stopped) return;
    const controller = new AbortController();
    this.activeAbort = controller;

    try {
      await this.pollOnce(controller.signal);
      if (!this.stopped) {
        this.reconnectAttempts = 0;
        this.status = "healthy";
        this.lastError = null;
        this.scheduleNextPoll(0);
      }
    } catch (err) {
      if (this.stopped || controller.signal.aborted) return;
      const msg = scrubTelegramText(
        err instanceof Error ? err.message : String(err),
        this.tgConfig.token,
      );
      const status = err instanceof TelegramApiError ? err.status : undefined;
      this.status = status === 401 || status === 403 ? "error" : "degraded";
      this.lastError = msg;
      this.handlers?.onError?.(this.connectionId, new Error(msg));

      const delayMs = computeReconnectDelayMs(this.reconnectAttempts, {
        baseMs: this.backoffBaseMs,
        maxMs: this.backoffMaxMs,
        random: this.random,
      });
      this.reconnectAttempts += 1;
      this.scheduleNextPoll(delayMs);
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }
}
