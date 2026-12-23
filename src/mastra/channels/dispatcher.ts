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
 * 7. A failed queue submit releases the dedup key and throws `ChannelSubmitError`
 */
import { appendAuditLog } from "@/db/governance-repository";
import {
  formatClarifyingMessage,
  routeChatIntent,
  type ChatIntentDecision,
  type RouteChatIntentInput,
} from "@/mastra/chat/intent-router";
import {
  resolveAllowedMcpServers,
  resolveRoleFromMattermost,
  type AgentRole,
} from "@/mastra/auth/scopes";
import {
  DEFAULT_MAX_QUERY_CHARS,
  MattermostRateLimiter,
  scrubMattermostText,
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
import type { ResearchJobPayload } from "@/worker/research-worker";
import {
  submitResearchRun,
  type SubmitResearchRunDeps,
} from "@/worker/submit-research-run";
import {
  ChannelSubmitError,
  InMemoryChannelEventStore,
  type ChannelAdapter,
  type ChannelEventStore,
  type ExternalChannelRole,
  type NormalizedInboundEvent,
} from "./types";

export interface DispatchOutcome {
  status:
    | "accepted"
    | "direct_reply"
    | "clarify"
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

const MAX_FAILED_SUBMITS = 1_000;

export interface ChannelDispatcherDeps {
  eventStore?: ChannelEventStore;
  /** Used for connections without their own `rateLimit`. */
  rateLimiter?: MattermostRateLimiter;
  /** Share between dispatchers that must count against the same limits. */
  connectionLimiters?: Map<string, MattermostRateLimiter>;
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
  markRunFailed?: SubmitResearchRunDeps["markRunFailed"];
  auditLog?: (entry: {
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    detail?: Record<string, unknown>;
  }) => Promise<unknown>;
  /** Override the System-1/System-2 intent router (defaults to deterministic 0-token rules). */
  routeIntent?: (input: RouteChatIntentInput) => Promise<ChatIntentDecision>;
  appUrl?: string;
}

/**
 * Resolves the role for an inbound event: the connection's explicit
 * `teamRoleMap`, then (Mattermost without a map) a match in the env team lists,
 * then `defaultRole` (least privilege `"viewer"`). Never grants `"admin"`.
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
    if (mmRole === "infra" || mmRole === "product") return mmRole;
  }

  const fallback = adapter.config?.defaultRole;
  return fallback === "infra" || fallback === "product" ? fallback : "viewer";
}

export class ChannelDispatcher {
  private readonly eventStore: ChannelEventStore;
  private readonly rateLimiter: MattermostRateLimiter;
  private readonly connectionLimiters: Map<string, MattermostRateLimiter>;
  /** Events whose submit failed: redeliveries are not rate limited or re-answered. */
  private readonly failedSubmits = new Set<string>();
  private readonly checkReadiness: () => LiveResearchReadiness;
  private readonly submitDeps: SubmitResearchRunDeps;
  private readonly auditLog: NonNullable<ChannelDispatcherDeps["auditLog"]>;
  private readonly routeIntent: (input: RouteChatIntentInput) => Promise<ChatIntentDecision>;
  private readonly appUrl: string;

  constructor(deps: ChannelDispatcherDeps = {}) {
    this.eventStore = deps.eventStore ?? new InMemoryChannelEventStore();
    this.rateLimiter =
      deps.rateLimiter ??
      new MattermostRateLimiter({ maxRequests: 10, windowMs: 60_000 });
    this.connectionLimiters = deps.connectionLimiters ?? new Map();
    this.checkReadiness = deps.checkReadiness ?? checkLiveResearchReadiness;
    this.submitDeps = {
      createRun: deps.createRun,
      enqueueJob: deps.enqueueJob,
      markRunFailed: deps.markRunFailed,
    };
    this.auditLog = deps.auditLog ?? appendAuditLog;
    this.routeIntent =
      deps.routeIntent ??
      ((input) => routeChatIntent(input, { useLlm: false }));
    this.appUrl = (deps.appUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? "")
      .trim()
      .replace(/\/+$/, "");
  }

  private limiterFor(adapter: ChannelAdapter): MattermostRateLimiter {
    const limit = adapter.config?.rateLimit;
    if (!limit) return this.rateLimiter;
    // Keyed by the limits too, so a registry edit takes effect.
    const key = `${adapter.connectionId}:${limit.maxRequests}:${limit.windowMs}`;
    let limiter = this.connectionLimiters.get(key);
    if (!limiter) {
      limiter = new MattermostRateLimiter(limit);
      this.connectionLimiters.set(key, limiter);
    }
    return limiter;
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
    const eventKey = `${event.connectionId}::${event.externalEventId}`;
    const retrying = this.failedSubmits.has(eventKey);
    const rateKey = `${event.connectionId}:${event.userId || event.userName}`;
    const rate = retrying ? null : this.limiterFor(adapter).check(rateKey);
    if (rate && !rate.allowed) {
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

    // 4. Least-privilege RBAC role mapping (zero escalation)
    const role = resolveChannelRole(event, adapter);
    const allowedMcpServers = resolveAllowedMcpServers(role);

    // 4b. Pre-queue intent gating (keep greetings/acks/vague pings out of Deep Research)
    if (stripped.length > 0) {
      const intentDecision = await this.routeIntent({
        content: sanitized.sanitized,
        agentName: event.botUsername,
      });
      if (intentDecision.intent === "direct_reply") {
        await this.auditLog({
          actorRole: role,
          action: "channel.inbound_direct_reply",
          targetType: "channel_event",
          targetId: `${event.connectionId}:${event.externalEventId}`,
          detail: {
            connectionId: event.connectionId,
            platform: event.platform,
            reason: intentDecision.reason,
          },
        });
        await adapter.replyInThread({
          channelId: event.channelId,
          threadId,
          message:
            intentDecision.directReply?.trim() ||
            "Chào bạn! Nếu cần tra cứu hoặc phân tích sâu, cứ gửi câu hỏi cụ thể nhé.",
        });
        return {
          status: "direct_reply",
          connectionId: event.connectionId,
          externalEventId: event.externalEventId,
          role,
        };
      }
      if (intentDecision.intent === "clarify") {
        const vi =
          /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]|\b(chao|giup|toi|minh|ban|nghien cuu|phan tich|so sanh|tong hop)\b/i.test(
            sanitized.sanitized,
          );
        await this.auditLog({
          actorRole: role,
          action: "channel.inbound_clarify",
          targetType: "channel_event",
          targetId: `${event.connectionId}:${event.externalEventId}`,
          detail: {
            connectionId: event.connectionId,
            platform: event.platform,
            reason: intentDecision.reason,
          },
        });
        await adapter.replyInThread({
          channelId: event.channelId,
          threadId,
          message: formatClarifyingMessage(intentDecision.clarifyingQuestions, vi),
        });
        return {
          status: "clarify",
          connectionId: event.connectionId,
          externalEventId: event.externalEventId,
          role,
        };
      }
    }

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
    let runId: string;
    try {
      ({ runId } = await submitResearchRun(
        {
          job: {
            query: enrichedQuery,
            maxSubAgents: 3,
            mode: "live",
            role,
            allowedMcpServers,
          },
          audit: (id) =>
            this.auditLog({
              actorRole: role,
              action: "channel.inbound_accepted",
              targetType: "research_run",
              targetId: id,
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
            }),
        },
        this.submitDeps,
      ));
    } catch (err) {
      await this.rejectSubmit(event, adapter, threadId, eventKey);
      throw new ChannelSubmitError(event.connectionId, event.externalEventId, err);
    }
    this.failedSubmits.delete(eventKey);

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

  /** Releases the dedup key and, once per event, asks the sender to resend. */
  private async rejectSubmit(
    event: NormalizedInboundEvent,
    adapter: ChannelAdapter,
    threadId: string,
    eventKey: string,
  ): Promise<void> {
    const firstFailure = !this.failedSubmits.has(eventKey);
    if (this.failedSubmits.size >= MAX_FAILED_SUBMITS) this.failedSubmits.clear();
    this.failedSubmits.add(eventKey);
    // Neither cleanup step may hide the submit error from the caller.
    try {
      this.eventStore.release(event.connectionId, event.externalEventId);
      if (firstFailure) {
        await adapter.replyInThread({
          channelId: event.channelId,
          threadId,
          message:
            "Chưa đưa được yêu cầu vào hàng đợi. Vui lòng gửi lại sau ít phút.",
        });
      }
    } catch (err) {
      console.error(
        "[channel-dispatcher] cleanup after a failed submit:",
        scrubMattermostText(err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
