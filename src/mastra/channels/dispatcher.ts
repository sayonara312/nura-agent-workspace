/**
 * Platform-agnostic inbound event dispatcher.
 *
 * Enforces the exact same guardrails across every connected platform & server:
 * 1. Idempotent dedup keyed by `(connectionId, externalEventId)`
 * 2. Per-connection + per-user sliding-window rate limit
 * 3. `sanitizeUntrustedContent()` before queueing or replying
 * 4. Per-connection RBAC role mapping (zero escalation — never grants `admin`)
 * 5. Fail-closed `checkLiveResearchReadiness()` check (`LIVE_KEYS_MISSING`)
 * 6. Audit logging with `connectionId` and `platform`
 */
import { appendAuditLog } from "@/db/governance-repository";
import { createResearchRun } from "@/db/repository";
import {
  resolveAllowedMcpServers,
  resolveRoleFromMattermost,
  type AgentRole,
} from "@/mastra/auth/scopes";
import {
  DEFAULT_MAX_QUERY_CHARS,
  MattermostRateLimiter,
  stripBotMention,
} from "@/mastra/integrations/mattermost-shared";
import {
  checkLiveResearchReadiness,
  type LiveResearchReadiness,
} from "@/mastra/models/credentials";
import {
  sanitizeInlineLabel,
  sanitizeUntrustedContent,
} from "@/mastra/security/prompt-guard";
import { enqueueResearchJob } from "@/worker/queue";
import type { ResearchJobPayload } from "@/worker/research-worker";
import {
  InMemoryChannelEventStore,
  type ChannelAdapter,
  type ChannelEventStore,
  type ExternalChannelRole,
  type NormalizedInboundEvent,
} from "./types";

export interface DispatchOutcome {
  status:
    | "accepted"
    | "duplicate"
    | "rate_limited"
    | "too_short"
    | "live_keys_missing";
  connectionId: string;
  externalEventId: string;
  role?: AgentRole;
  runId?: string;
  /** Missing env var names when `status` is `live_keys_missing`. */
  missing?: string[];
}

export interface ChannelDispatcherDeps {
  eventStore?: ChannelEventStore;
  rateLimiter?: MattermostRateLimiter;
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
  appUrl?: string;
}

/**
 * Resolves the role for an inbound event using the connection's explicit
 * `teamRoleMap` first, falling back to `resolveRoleFromMattermost` for
 * Mattermost connections without an explicit map, and finally `defaultRole`
 * (least privilege `"viewer"`). Never grants `"admin"`.
 */
export function resolveChannelRole(
  event: NormalizedInboundEvent,
  adapter: Pick<ChannelAdapter, "platform" | "config">,
): AgentRole {
  const scopeKey = event.roleScopeKey ?? event.teamDomain;
  const normalizedTeam = scopeKey.trim().toLowerCase();
  const teamMap = adapter.config?.teamRoleMap;
  if (teamMap && normalizedTeam) {
    const lowerMap = new Map<string, ExternalChannelRole>();
    for (const [k, v] of Object.entries(teamMap)) {
      lowerMap.set(k.trim().toLowerCase(), v);
    }
    const mapped = lowerMap.get(normalizedTeam);
    if (mapped === "infra" || mapped === "product" || mapped === "viewer") {
      return mapped;
    }
  }

  if (adapter.platform === "mattermost" && !teamMap) {
    const mmRole = resolveRoleFromMattermost(scopeKey);
    return mmRole === "admin" ? "viewer" : mmRole;
  }

  return adapter.config?.defaultRole ?? "viewer";
}

export class ChannelDispatcher {
  private readonly eventStore: ChannelEventStore;
  private readonly rateLimiter: MattermostRateLimiter;
  private readonly checkReadiness: () => LiveResearchReadiness;
  private readonly createRun: NonNullable<ChannelDispatcherDeps["createRun"]>;
  private readonly enqueueJob: NonNullable<ChannelDispatcherDeps["enqueueJob"]>;
  private readonly auditLog: NonNullable<ChannelDispatcherDeps["auditLog"]>;
  private readonly appUrl: string;

  constructor(deps: ChannelDispatcherDeps = {}) {
    this.eventStore = deps.eventStore ?? new InMemoryChannelEventStore();
    this.rateLimiter =
      deps.rateLimiter ??
      new MattermostRateLimiter({ maxRequests: 10, windowMs: 60_000 });
    this.checkReadiness = deps.checkReadiness ?? checkLiveResearchReadiness;
    this.createRun = deps.createRun ?? createResearchRun;
    this.enqueueJob = deps.enqueueJob ?? enqueueResearchJob;
    this.auditLog = deps.auditLog ?? appendAuditLog;
    this.appUrl = (deps.appUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? "")
      .trim()
      .replace(/\/+$/, "");
  }

  async dispatch(
    event: NormalizedInboundEvent,
    adapter: ChannelAdapter,
  ): Promise<DispatchOutcome> {
    // 1. Idempotent dedup scoped to (connectionId, externalEventId)
    if (!this.eventStore.tryAcquire(event.connectionId, event.externalEventId)) {
      return {
        status: "duplicate",
        connectionId: event.connectionId,
        externalEventId: event.externalEventId,
      };
    }

    const threadId = event.threadId.trim() || event.externalEventId;

    // 2. Rate-limit scoped to (connectionId, userId)
    const rateKey = `${event.connectionId}:${event.userId || event.userName}`;
    const rate = this.rateLimiter.check(rateKey);
    if (!rate.allowed) {
      await adapter.replyInThread({
        channelId: event.channelId,
        threadId,
        message: `Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ${Math.ceil(rate.retryAfterMs / 1000)}s.`,
      });
      return {
        status: "rate_limited",
        connectionId: event.connectionId,
        externalEventId: event.externalEventId,
      };
    }

    // 3. Strip mention + sanitize untrusted input
    const bounded = event.text.slice(0, DEFAULT_MAX_QUERY_CHARS);
    const stripped = stripBotMention(bounded, event.botUsername);
    const sanitized = sanitizeUntrustedContent(stripped);

    if (stripped.length < 3) {
      const hint = event.botUsername
        ? `\`@${event.botUsername} tóm tắt sự cố API hôm nay\``
        : "nội dung cụ thể";
      await adapter.replyInThread({
        channelId: event.channelId,
        threadId,
        message: `Xin hãy nhập nội dung cần nghiên cứu (tối thiểu 3 ký tự). Ví dụ: ${hint}`,
      });
      return {
        status: "too_short",
        connectionId: event.connectionId,
        externalEventId: event.externalEventId,
      };
    }

    // 4. Least-privilege RBAC role mapping (zero escalation)
    const role = resolveChannelRole(event, adapter);
    const allowedMcpServers = resolveAllowedMcpServers(role);

    // 5. Fail-closed readiness check
    const readiness = this.checkReadiness();
    if (!readiness.ready) {
      await this.auditLog({
        actorRole: role,
        action: "channel.inbound_blocked",
        targetType: "channel_event",
        targetId: `${event.connectionId}:${event.externalEventId}`,
        detail: {
          connectionId: event.connectionId,
          platform: event.platform,
          code: "LIVE_KEYS_MISSING",
          missing: readiness.missing,
        },
      });
      await adapter.replyInThread({
        channelId: event.channelId,
        threadId,
        message: `LIVE_KEYS_MISSING: ${readiness.message}`,
      });
      return {
        status: "live_keys_missing",
        connectionId: event.connectionId,
        externalEventId: event.externalEventId,
        role,
        missing: readiness.missing,
      };
    }

    const user = sanitizeInlineLabel(event.userName.replace(/^@/, ""));
    const team = sanitizeInlineLabel(event.teamDomain);
    const channel = sanitizeInlineLabel(event.channelName ?? "");
    const labels = [user, team, channel];
    const safeUser = user.sanitized;
    const sourceTag = [team.sanitized, channel.sanitized].filter(Boolean).join("/");
    const enrichedQuery = sourceTag
      ? `[${event.platform}:${event.connectionId}:${sourceTag} · @${safeUser} · role:${role}] ${sanitized.sanitized}`
      : `[${event.platform}:${event.connectionId} · @${safeUser} · role:${role}] ${sanitized.sanitized}`;

    // 6. Create run + audit + enqueue
    const runId = await this.createRun({
      query: enrichedQuery,
      mode: "live",
      maxSubAgents: 3,
    });

    await this.auditLog({
      actorRole: role,
      action: "channel.inbound_accepted",
      targetType: "research_run",
      targetId: runId,
      detail: {
        connectionId: event.connectionId,
        platform: event.platform,
        externalEventId: event.externalEventId,
        channelId: event.channelId,
        teamDomain: team.sanitized,
        redactedCount: labels.reduce((n, l) => n + l.redactedCount, sanitized.redactedCount),
        injectionHitCount: labels.reduce(
          (n, l) => n + l.injectionHits.length,
          sanitized.injectionHits.length,
        ),
      },
    });

    await this.enqueueJob({
      runId,
      query: enrichedQuery,
      maxSubAgents: 3,
      mode: "live",
      role,
      allowedMcpServers,
    });

    const linkLine = this.appUrl
      ? `\nTheo dõi trực tiếp: ${this.appUrl}/?run=${runId}`
      : `\nRun ID: \`${runId}\` (mở \`/?run=${runId}\` trên workspace)`;

    await adapter.replyInThread({
      channelId: event.channelId,
      threadId,
      message: `Đã nhận yêu cầu từ @${safeUser} (**LIVE** · \`${event.platform}:${event.connectionId}\` · scope: \`${role}\`): *${sanitized.sanitized}*${linkLine}`,
    });

    return {
      status: "accepted",
      connectionId: event.connectionId,
      externalEventId: event.externalEventId,
      role,
      runId,
    };
  }
}
