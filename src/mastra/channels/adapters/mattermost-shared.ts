/**
 * Shared Mattermost configuration, SSRF guard, RBAC dispatch context,
 * idempotent post deduplication, rate limiting, and REST API v4 helpers.
 *
 * Reused by:
 * - `src/app/api/integrations/mattermost/webhook/route.ts` (limits, rate limiter)
 * - `src/worker/mattermost-ws-worker.ts` (dedup, rate limiter)
 */
import {
  resolveAllowedMcpServers,
  resolveRoleFromMattermost,
  type AgentRole,
} from "@/mastra/auth/scopes";
import { redactSecrets } from "@/mastra/models/registry";
import { validateProviderBaseUrl } from "@/mastra/models/ssrf-guard";
import {
  sanitizeInlineLabel,
  sanitizeUntrustedContent,
} from "@/mastra/security/prompt-guard";

export const MATTERMOST_REQUEST_TIMEOUT_MS = 12_000;
export const DEFAULT_DEDUP_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_DEDUP_MAX_ENTRIES = 10_000;
export const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 10;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_MAX_QUERY_CHARS = 1_000;

export interface MattermostConfig {
  baseUrl: string;
  wsUrl: string;
  token: string;
}

export class MattermostConfigError extends Error {
  readonly missingVars: string[];

  constructor(message: string, missingVars: string[] = []) {
    super(message);
    this.name = "MattermostConfigError";
    this.missingVars = missingVars;
  }
}

/**
 * Validates and resolves Mattermost connection config with SSRF protection.
 * Fails closed and lists all missing required env vars.
 */
export function resolveMattermostConfig(
  env: Record<string, string | undefined> = process.env,
): MattermostConfig {
  const rawUrl = (env.MATTERMOST_URL ?? "").trim().replace(/\/+$/, "");
  const token = (
    env.MATTERMOST_BOT_TOKEN ??
    env.MATTERMOST_TOKEN ??
    ""
  ).trim();

  const missing: string[] = [];
  if (!rawUrl) missing.push("MATTERMOST_URL");
  if (!token) missing.push("MATTERMOST_BOT_TOKEN");
  if (missing.length > 0) {
    throw new MattermostConfigError(
      `Missing required Mattermost environment variable(s): ${missing.join(", ")}`,
      missing,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new MattermostConfigError(
      `Invalid MATTERMOST_URL: must be a valid http:// or https:// URL`,
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new MattermostConfigError(
      `Unsupported MATTERMOST_URL protocol: ${parsed.protocol}`,
    );
  }

  const checked = validateProviderBaseUrl(rawUrl, { allowLocal: true });
  if (!checked.ok) {
    throw new MattermostConfigError(
      checked.reason === "ssrf_blocked"
        ? `Blocked MATTERMOST_URL host: ${parsed.hostname.toLowerCase()}`
        : `Invalid MATTERMOST_URL: ${checked.error}`,
    );
  }

  const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  const basePath = parsed.pathname.replace(/\/+$/, "");
  const wsUrl = `${wsProtocol}//${parsed.host}${basePath}/api/v4/websocket`;

  return { baseUrl: rawUrl, wsUrl, token };
}

/**
 * Redacts known secrets and Mattermost bot token from log/error strings.
 */
export function scrubMattermostText(raw: string, extraSecrets: string[] = []): string {
  let out = raw;
  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      out = out.split(trimmed).join("[REDACTED_MATTERMOST_TOKEN]");
    }
  }
  return redactSecrets(sanitizeUntrustedContent(out).sanitized).slice(0, 500);
}

/**
 * Bounded TTL deduplicator for idempotent `post.id` handling.
 */
export class PostDeduplicator {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options?: {
    ttlMs?: number;
    maxEntries?: number;
    now?: () => number;
  }) {
    this.ttlMs = options?.ttlMs ?? DEFAULT_DEDUP_TTL_MS;
    this.maxEntries = options?.maxEntries ?? DEFAULT_DEDUP_MAX_ENTRIES;
    this.now = options?.now ?? (() => Date.now());
  }

  private prune(currentTime: number): void {
    for (const [id, expiresAt] of this.seen) {
      if (expiresAt <= currentTime) {
        this.seen.delete(id);
      } else {
        break;
      }
    }
    while (this.seen.size >= this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      if (oldestKey === undefined) break;
      this.seen.delete(oldestKey);
    }
  }

  /**
   * Returns `true` if `postId` has NOT been seen within TTL and records it.
   * Returns `false` if `postId` is empty or already processed/in-flight.
   */
  tryAcquire(postId: string): boolean {
    const key = postId.trim();
    if (!key) return false;

    const currentTime = this.now();
    const existingExpiry = this.seen.get(key);
    if (existingExpiry !== undefined && existingExpiry > currentTime) {
      return false;
    }
    if (existingExpiry !== undefined) {
      this.seen.delete(key);
    }

    this.prune(currentTime);
    this.seen.set(key, currentTime + this.ttlMs);
    return true;
  }

  has(postId: string): boolean {
    const key = postId.trim();
    if (!key) return false;
    const existingExpiry = this.seen.get(key);
    if (existingExpiry === undefined) return false;
    if (existingExpiry <= this.now()) {
      this.seen.delete(key);
      return false;
    }
    return true;
  }

  release(postId: string): void {
    this.seen.delete(postId.trim());
  }

  get size(): number {
    return this.seen.size;
  }
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
  remaining: number;
}

/**
 * Sliding-window in-memory rate limiter keyed by user/team identifier.
 */
export class MattermostRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options?: {
    maxRequests?: number;
    windowMs?: number;
    maxKeys?: number;
    now?: () => number;
  }) {
    this.maxRequests = options?.maxRequests ?? DEFAULT_RATE_LIMIT_MAX_REQUESTS;
    this.windowMs = options?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
    this.maxKeys = options?.maxKeys ?? 5_000;
    this.now = options?.now ?? (() => Date.now());
  }

  check(key: string): RateLimitResult {
    const bucketKey = key.trim() || "anonymous";
    const currentTime = this.now();
    const cutoff = currentTime - this.windowMs;

    const existing = this.buckets.get(bucketKey) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= this.maxRequests) {
      this.buckets.set(bucketKey, recent);
      const oldest = recent[0] ?? currentTime;
      return {
        allowed: false,
        retryAfterMs: Math.max(0, oldest + this.windowMs - currentTime),
        remaining: 0,
      };
    }

    if (!this.buckets.has(bucketKey) && this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) {
        this.buckets.delete(oldestKey);
      }
    }

    recent.push(currentTime);
    this.buckets.set(bucketKey, recent);
    return {
      allowed: true,
      retryAfterMs: 0,
      remaining: Math.max(0, this.maxRequests - recent.length),
    };
  }
}

export interface MattermostPost {
  id: string;
  user_id?: string;
  channel_id: string;
  root_id?: string;
  message: string;
  type?: string;
  create_at?: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks whether a message mentions `@<username>` with word boundaries
 * so `@nurabot` does not falsely trigger `@nura`.
 */
export function hasBotMention(message: string, botUsername: string): boolean {
  const cleanUser = botUsername.trim().replace(/^@/, "");
  if (!cleanUser) return false;
  const regex = new RegExp(`(?:^|\\s)@${escapeRegExp(cleanUser)}(?:\\b|(?=[\\s:,.!?]))`, "i");
  return regex.test(message);
}

/**
 * Removes leading/inline bot mentions (`@<botUsername>` or fallback `@nura`).
 */
export function stripBotMention(message: string, botUsername?: string): string {
  let text = message;
  const cleanUser = botUsername?.trim().replace(/^@/, "");
  if (cleanUser) {
    const regex = new RegExp(`@${escapeRegExp(cleanUser)}\\b[:,]?\\s*`, "gi");
    text = text.replace(regex, "");
  } else {
    text = text.replace(/^@nura\b[:,]?\s*/i, "");
  }
  return text.trim();
}

/**
 * Determines whether the bot should respond to a Mattermost `posted` event.
 * - Ignores empty posts, self-messages, and system messages.
 * - Responds to DMs (`channelType === "D"`) or explicit `@botUsername` mentions.
 */
export function shouldRespondToMattermostPost(input: {
  post: Partial<MattermostPost> | null | undefined;
  channelType?: string;
  botUserId: string;
  botUsername: string;
}): boolean {
  const { post, channelType, botUserId, botUsername } = input;
  if (!post || !post.id || !post.channel_id) return false;
  if (typeof post.message !== "string" || !post.message.trim()) return false;
  if (botUserId && post.user_id === botUserId) return false;
  if (typeof post.type === "string" && post.type.startsWith("system_")) return false;

  const isDm = (channelType ?? "").trim().toUpperCase() === "D";
  if (isDm) return true;

  return hasBotMention(post.message, botUsername);
}

export interface MattermostDispatchContext {
  role: AgentRole;
  allowedMcpServers: string[] | undefined;
  cleanedQuery: string;
  sanitizedQuery: string;
  enrichedQuery: string;
  redactedCount: number;
  injectionHits: string[];
}

/**
 * RBAC + prompt sanitization helper the legacy WS worker used before it moved
 * to `ChannelDispatcher`; kept for its contract tests.
 * Always maps teamDomain through `resolveRoleFromMattermost` (zero escalation)
 * and runs `sanitizeUntrustedContent()` before passing text to the agent queue.
 */
export function resolveMattermostDispatchContext(input: {
  text: string;
  teamDomain: string;
  channelName?: string;
  userName?: string;
  botUsername?: string;
}): MattermostDispatchContext {
  const boundedText = input.text.slice(0, DEFAULT_MAX_QUERY_CHARS);
  const stripped = stripBotMention(boundedText, input.botUsername);
  const sanitized = sanitizeUntrustedContent(stripped);
  const role = resolveRoleFromMattermost(input.teamDomain);
  const allowedMcpServers = resolveAllowedMcpServers(role);

  const user = sanitizeInlineLabel(
    (input.userName ?? "mattermost-user").replace(/^@/, ""),
  );
  const team = sanitizeInlineLabel(input.teamDomain);
  const channel = sanitizeInlineLabel(input.channelName ?? "");
  const labels = [user, team, channel];
  const sourceTag = [team.sanitized, channel.sanitized].filter(Boolean).join("/");

  const enrichedQuery = sourceTag
    ? `[Mattermost:${sourceTag} · @${user.sanitized} · role:${role}] ${sanitized.sanitized}`
    : sanitized.sanitized;

  return {
    role,
    allowedMcpServers,
    cleanedQuery: stripped,
    sanitizedQuery: sanitized.sanitized,
    enrichedQuery,
    redactedCount: labels.reduce((n, l) => n + l.redactedCount, sanitized.redactedCount),
    injectionHits: [...sanitized.injectionHits, ...labels.flatMap((l) => l.injectionHits)],
  };
}

/**
 * Computes reconnect delay using exponential backoff with jitter.
 */
export function computeReconnectDelayMs(
  attempt: number,
  options?: {
    baseMs?: number;
    maxMs?: number;
    random?: () => number;
  },
): number {
  const baseMs = options?.baseMs ?? 1_000;
  const maxMs = options?.maxMs ?? 30_000;
  const random = options?.random ?? Math.random;
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const exp = Math.min(maxMs, baseMs * Math.pow(2, safeAttempt));
  // Full jitter bounded between 50% and 100% of the backoff window.
  const factor = 0.5 + 0.5 * Math.min(1, Math.max(0, random()));
  return Math.round(exp * factor);
}

export async function mmRestFetch(
  config: MattermostConfig,
  apiPath: string,
  init?: {
    method?: string;
    body?: unknown;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<unknown> {
  const fetchFn = init?.fetchImpl ?? fetch;
  const timeoutMs = init?.timeoutMs ?? MATTERMOST_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(`${config.baseUrl}/api/v4${apiPath}`, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(
        `Mattermost API ${res.status} ${res.statusText}: ${scrubMattermostText(rawText, [config.token])}`,
      );
    }

    return rawText ? JSON.parse(rawText) : {};
  } finally {
    clearTimeout(timer);
  }
}

export async function postMattermostReply(
  config: MattermostConfig,
  input: {
    channelId: string;
    message: string;
    rootId?: string;
  },
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<{ id?: string; channel_id?: string; root_id?: string }> {
  const safeMessage = sanitizeUntrustedContent(input.message).sanitized;
  const body: Record<string, string> = {
    channel_id: input.channelId,
    message: safeMessage,
  };
  if (input.rootId?.trim()) {
    body.root_id = input.rootId.trim();
  }
  return (await mmRestFetch(config, "/posts", {
    method: "POST",
    body,
    fetchImpl: options?.fetchImpl,
    timeoutMs: options?.timeoutMs,
  })) as { id?: string; channel_id?: string; root_id?: string };
}

export async function editMattermostPost(
  config: MattermostConfig,
  input: { postId: string; message: string },
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<void> {
  await mmRestFetch(config, `/posts/${encodeURIComponent(input.postId)}/patch`, {
    method: "PUT",
    body: { message: sanitizeUntrustedContent(input.message).sanitized },
    fetchImpl: options?.fetchImpl,
    timeoutMs: options?.timeoutMs,
  });
}
