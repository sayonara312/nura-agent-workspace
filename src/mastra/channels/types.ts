/**
 * Multi-platform, multi-connection Channel Connector contracts.
 *
 * Designed so adding a new connection is config-only and adding a new platform
 * requires only implementing `ChannelAdapter` + registering a factory —
 * zero edits to `ChannelSupervisor`, `ChannelDispatcher`, queue, or RBAC.
 */
import { z } from "zod";
import type { AgentRole } from "@/mastra/auth/scopes";

export const CHANNEL_PLATFORMS = [
  "mattermost",
  "slack",
  "telegram",
  "discord",
  "teams",
  "custom",
] as const;

export type ChannelPlatform = (typeof CHANNEL_PLATFORMS)[number];

/**
 * External channel connections may NEVER self-assign `admin` privileges.
 * Role assignment is bounded to least-privilege tiers (zero escalation).
 */
export const EXTERNAL_CHANNEL_ROLES = ["viewer", "product", "infra"] as const;
export type ExternalChannelRole = (typeof EXTERNAL_CHANNEL_ROLES)[number];

export const ChannelConnectionConfigSchema = z
  .object({
    id: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, "connectionId must be a safe slug"),
    platform: z.enum(CHANNEL_PLATFORMS),
    enabled: z.boolean().default(true),
    mode: z.enum(["websocket", "webhook", "hybrid"]).default("websocket"),
    /** Optional env var name holding the server base URL (e.g. MATTERMOST_URL_1). */
    urlEnv: z.string().trim().min(1).max(120).optional(),
    /** Optional env var name holding the bot token (never raw secrets!). */
    tokenEnv: z.string().trim().min(1).max(120).optional(),
    /** Optional env var name holding webhook verification token(s). */
    webhookTokenEnv: z.string().trim().min(1).max(120).optional(),
    /** Explicit non-secret fallback base URL (still SSRF-validated). */
    baseUrl: z.string().trim().url().optional(),
    /** Least-privilege default role when no team mapping matches. */
    defaultRole: z.enum(EXTERNAL_CHANNEL_ROLES).default("viewer"),
    /** Optional Agent profile ID bound to handle inbound messages directly. */
    agentId: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/, "agentId must be a safe slug")
      .optional(),
    /** Inbound reply strategy: fast direct agent reply or full Deep Research queue. */
    replyMode: z.enum(["direct_agent", "deep_research"]).optional(),
    /** Per-connection team/workspace -> role mapping (no `admin` allowed). */
    teamRoleMap: z
      .record(z.string().trim().min(1).max(80), z.enum(EXTERNAL_CHANNEL_ROLES))
      .optional(),
    rateLimit: z
      .object({
        maxRequests: z.number().int().min(1).max(1_000).default(10),
        windowMs: z.number().int().min(1_000).max(3_600_000).default(60_000),
      })
      .optional(),
    dedup: z
      .object({
        ttlMs: z.number().int().min(1_000).max(86_400_000).default(15 * 60 * 1000),
        maxEntries: z.number().int().min(10).max(100_000).default(10_000),
      })
      .optional(),
    metadata: z.record(z.string().max(64), z.string().max(256)).optional(),
  })
  .strict();

export type ChannelConnectionConfig = z.infer<typeof ChannelConnectionConfigSchema>;

export const ChannelRegistryFileSchema = z
  .object({
    connections: z.array(ChannelConnectionConfigSchema).default([]),
  })
  .strict();

export interface NormalizedInboundEvent {
  connectionId: string;
  platform: ChannelPlatform;
  /** Platform-local unique event/message ID (paired with connectionId for dedup). */
  externalEventId: string;
  channelId: string;
  /** Existing thread root ID or the message's own ID for top-level replies. */
  threadId: string;
  userId: string;
  userName: string;
  teamDomain: string;
  /**
   * Platform-issued scope ID used for `teamRoleMap` lookups when `teamDomain`
   * is a user-editable display name (e.g. a Telegram chat ID).
   */
  roleScopeKey?: string;
  channelName?: string;
  text: string;
  isDirectMessage: boolean;
  isMention: boolean;
  botUsername?: string;
  receivedAt?: string;
}

export interface ChannelReplyTarget {
  channelId: string;
  threadId?: string;
  message: string;
}

export type ChannelConnectionStatus =
  | "idle"
  | "starting"
  | "healthy"
  | "degraded"
  | "stopped"
  | "error";

export interface ChannelHealth {
  connectionId: string;
  platform: ChannelPlatform;
  status: ChannelConnectionStatus;
  reconnectAttempts: number;
  lastEventAt: string | null;
  lastError: string | null;
  processedCount: number;
  duplicateCount: number;
  rateLimitedCount: number;
}

/**
 * The event could not be queued and its dedup key was released. Adapters with
 * redelivery must not acknowledge it, so the platform sends it again.
 */
export class ChannelSubmitError extends Error {
  readonly connectionId: string;
  readonly externalEventId: string;

  constructor(connectionId: string, externalEventId: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "ChannelSubmitError";
    this.connectionId = connectionId;
    this.externalEventId = externalEventId;
  }
}

export interface ChannelAdapterHandlers {
  /** Rejects with `ChannelSubmitError` when the event should be redelivered. */
  onEvent: (event: NormalizedInboundEvent) => Promise<void>;
  onError?: (connectionId: string, err: unknown) => void;
}

export type EditMessage = (message: string) => Promise<void>;

/**
 * Platform-agnostic contract implemented by every channel adapter
 * (Mattermost, Slack, Telegram, Discord, Teams, or test mock adapters).
 */
export interface ChannelAdapter {
  readonly connectionId: string;
  readonly platform: ChannelPlatform;
  readonly config?: ChannelConnectionConfig;
  start(handlers: ChannelAdapterHandlers): Promise<void>;
  stop(): Promise<void> | void;
  replyInThread(target: ChannelReplyTarget): Promise<void>;
  /** Replies with a message that can be rewritten later (live progress). Optional per platform. */
  replyEditable?(target: ChannelReplyTarget): Promise<EditMessage>;
  verifyInbound?(input: {
    headers: Headers;
    body: Record<string, unknown>;
  }): boolean;
  health(): ChannelHealth;
}

export interface ChannelRolePolicy {
  defaultRole: AgentRole;
  teamRoleMap?: Record<string, ExternalChannelRole>;
}

/**
 * Abstraction for idempotent `(connectionId, externalEventId)` deduplication.
 * Default implementation is bounded in-memory TTL; can be swapped with SQLite/LibSQL.
 */
export interface ChannelEventStore {
  tryAcquire(connectionId: string, externalEventId: string): boolean;
  has(connectionId: string, externalEventId: string): boolean;
  /** Forgets an acquired key so a redelivery of a failed event is accepted. */
  release(connectionId: string, externalEventId: string): void;
}

export class InMemoryChannelEventStore implements ChannelEventStore {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options?: {
    ttlMs?: number;
    maxEntries?: number;
    now?: () => number;
  }) {
    this.ttlMs = options?.ttlMs ?? 15 * 60 * 1000;
    this.maxEntries = options?.maxEntries ?? 10_000;
    this.now = options?.now ?? (() => Date.now());
  }

  private key(connectionId: string, externalEventId: string): string {
    return `${connectionId.trim()}::${externalEventId.trim()}`;
  }

  private prune(currentTime: number): void {
    for (const [k, expiresAt] of this.seen) {
      if (expiresAt <= currentTime) {
        this.seen.delete(k);
      } else {
        break;
      }
    }
    while (this.seen.size >= this.maxEntries) {
      const oldest = this.seen.keys().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
  }

  tryAcquire(connectionId: string, externalEventId: string): boolean {
    if (!connectionId.trim() || !externalEventId.trim()) return false;
    const compositeKey = this.key(connectionId, externalEventId);
    const currentTime = this.now();
    const expiry = this.seen.get(compositeKey);
    if (expiry !== undefined && expiry > currentTime) {
      return false;
    }
    if (expiry !== undefined) {
      this.seen.delete(compositeKey);
    }
    this.prune(currentTime);
    this.seen.set(compositeKey, currentTime + this.ttlMs);
    return true;
  }

  has(connectionId: string, externalEventId: string): boolean {
    if (!connectionId.trim() || !externalEventId.trim()) return false;
    const expiry = this.seen.get(this.key(connectionId, externalEventId));
    if (expiry === undefined) return false;
    if (expiry <= this.now()) {
      this.seen.delete(this.key(connectionId, externalEventId));
      return false;
    }
    return true;
  }

  release(connectionId: string, externalEventId: string): void {
    this.seen.delete(this.key(connectionId, externalEventId));
  }

  get size(): number {
    return this.seen.size;
  }
}
