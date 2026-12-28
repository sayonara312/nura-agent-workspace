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
  addThreadMessage,
  findOrCreateExternalThread,
  getThreadWithMessages,
} from "@/db/platform-repository";
import {
  formatClarifyingMessage,
  routeChatIntent,
  type ChatIntentDecision,
  type RouteChatIntentDeps,
  type RouteChatIntentInput,
} from "@/mastra/chat/intent-router";
import { authorizeAgentExecution } from "@/mastra/auth/choke-point";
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
} from "@/mastra/channels/adapters/mattermost-shared";
import {
  checkLiveResearchReadiness,
  type LiveResearchReadiness,
} from "@/mastra/models/credentials";
import { executeUnifiedAgent } from "@/mastra/runtime/unified-runtime";
import type {
  ActorSource,
  UnifiedExecutionRequest,
  UnifiedExecutionResult,
} from "@/mastra/schemas/runtime";
import {
  sanitizeInlineLabel,
  sanitizeUntrustedContent,
} from "@/mastra/security/prompt-guard";
import type { ResearchJobPayload } from "@/worker/research-worker";
import {
  submitResearchRun,
  type SubmitResearchRunDeps,
} from "@/worker/submit-research-run";
import type { deliverRunResult } from "./run-follow-up";
import {
  ChannelSubmitError,
  InMemoryChannelEventStore,
  type ChannelAdapter,
  type ChannelEventStore,
  type EditMessage,
  type ExternalChannelRole,
  type NormalizedInboundEvent,
} from "./types";

export interface DispatchOutcome {
  status:
    | "accepted"
    | "agent_replied"
    | "direct_reply"
    | "clarify"
    | "denied"
    | "duplicate"
    | "rate_limited"
    | "too_short"
    | "live_keys_missing";
  connectionId: string;
  externalEventId: string;
  role?: AgentRole;
  runId?: string;
  agentId?: string;
  deniedReasons?: string[];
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
  authorizeExecution?: typeof authorizeAgentExecution;
  auditLog?: (entry: {
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    detail?: Record<string, unknown>;
  }) => Promise<unknown>;
  /** Override the System-1/System-2 intent router. */
  routeIntent?: (
    input: RouteChatIntentInput,
    deps?: RouteChatIntentDeps,
  ) => Promise<ChatIntentDecision>;
  /**
   * Let the fast LLM classify messages the 0-token rules cannot. Production entry points
   * turn this on; without it every unmatched message becomes a Deep Research run.
   */
  useLlmRouter?: boolean;
  /**
   * Posts the finished report back to the asking thread. Only for long-lived listeners
   * whose adapter can still send after the inbound event has been answered.
   */
  deliverResult?: typeof deliverRunResult;
  /** Override unified agent execution for `replyMode: "direct_agent"` and `intent: "tool_agent"`. */
  executeUnified?: (
    request: UnifiedExecutionRequest,
  ) => Promise<UnifiedExecutionResult>;
  /** Optional unified thread store for persisting cross-platform chat history & multi-turn memory. */
  threadStore?: ChannelThreadStore;
  appUrl?: string;
}

export interface ChannelThreadStore {
  upsertThread(input: {
    platform: string;
    connectionId: string;
    externalChannelId: string;
    externalThreadId: string;
    externalUserId?: string | null;
    title: string;
    agentProfileId?: string | null;
    role: AgentRole;
  }): Promise<{ id: string }>;
  getHistory(
    threadId: string,
    limit: number,
  ): Promise<Array<{ sender: "user" | "assistant" | "system"; content: string }>>;
  appendMessage(input: {
    threadId: string;
    sender: "user" | "assistant" | "system";
    content: string;
    runId?: string | null;
    meta?: Record<string, unknown> | null;
  }): Promise<void>;
}

interface OpenThread {
  id: string | null;
  history: Array<{ sender: "user" | "assistant" | "system"; content: string }>;
}

function logThreadError(what: string, err: unknown): void {
  console.error(
    `[channel-dispatcher] thread ${what} failed:`,
    scrubMattermostText(err instanceof Error ? err.message : String(err)),
  );
}

const DEFAULT_THREAD_STORE: ChannelThreadStore = {
  async upsertThread(input) {
    const row = await findOrCreateExternalThread(input);
    return { id: row.id };
  },
  async getHistory(threadId, limit) {
    const data = await getThreadWithMessages(threadId);
    if (!data) return [];
    return data.messages.slice(-limit).map((m) => ({
      sender: m.sender,
      content: m.content,
    }));
  },
  async appendMessage(input) {
    await addThreadMessage(input);
  },
};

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
  private readonly authorizeExecution: typeof authorizeAgentExecution;
  private readonly submitDeps: SubmitResearchRunDeps;
  private readonly auditLog: NonNullable<ChannelDispatcherDeps["auditLog"]>;
  private readonly routeIntent: NonNullable<ChannelDispatcherDeps["routeIntent"]>;
  private readonly useLlmRouter: boolean;
  private readonly deliverResult: ChannelDispatcherDeps["deliverResult"];
  private readonly executeUnified: (
    request: UnifiedExecutionRequest,
  ) => Promise<UnifiedExecutionResult>;
  private readonly threadStore: ChannelThreadStore | null;
  private readonly appUrl: string;

  constructor(deps: ChannelDispatcherDeps = {}) {
    this.eventStore = deps.eventStore ?? new InMemoryChannelEventStore();
    this.rateLimiter =
      deps.rateLimiter ??
      new MattermostRateLimiter({ maxRequests: 10, windowMs: 60_000 });
    this.connectionLimiters = deps.connectionLimiters ?? new Map();
    this.checkReadiness = deps.checkReadiness ?? checkLiveResearchReadiness;
    this.authorizeExecution = deps.authorizeExecution ?? authorizeAgentExecution;
    this.auditLog = deps.auditLog ?? appendAuditLog;
    this.submitDeps = {
      authorizeExecution: this.authorizeExecution,
      auditLog: this.auditLog,
      createRun: deps.createRun,
      enqueueJob: deps.enqueueJob,
      markRunFailed: deps.markRunFailed,
    };
    this.routeIntent = deps.routeIntent ?? routeChatIntent;
    this.useLlmRouter = deps.useLlmRouter ?? false;
    this.deliverResult = deps.deliverResult;
    this.executeUnified = deps.executeUnified ?? executeUnifiedAgent;
    this.threadStore =
      deps.threadStore !== undefined ? deps.threadStore : DEFAULT_THREAD_STORE;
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

    // 4. Least-privilege RBAC role mapping & single choke-point (zero escalation)
    const role = resolveChannelRole(event, adapter);
    const targetAgentId =
      adapter.config?.replyMode === "direct_agent" && adapter.config?.agentId
        ? adapter.config.agentId
        : (adapter.config?.agentId ?? "deep-researcher");
    const channelCapabilities = await this.authorizeExecution(
      {
        actor: {
          role,
          userId: event.userId || event.userName,
          teamId: event.teamDomain || undefined,
        },
        channel: {
          platform: event.platform,
          connectionId: event.connectionId,
        },
        agentId: targetAgentId,
        requestedMcpServers: resolveAllowedMcpServers(role) ?? ["*"],
        deniedAuditAction: "channel.capability_denied",
        allowedAuditAction: "channel.capability_allowed",
        throwOnDeny: false,
      },
      { auditLog: this.auditLog },
    );
    if (!channelCapabilities.allowed) {
      await adapter.replyInThread({
        channelId: event.channelId,
        threadId,
        message:
          "Yêu cầu bị từ chối: kênh hoặc quyền hiện tại không được phép chạy agent này.",
      });
      return {
        status: "denied",
        connectionId: event.connectionId,
        externalEventId: event.externalEventId,
        role: channelCapabilities.effectiveRole,
        agentId: channelCapabilities.agentId,
        deniedReasons: channelCapabilities.deniedReasons,
      };
    }
    const allowedMcpServers = channelCapabilities.allowedMcpServers;
    const isDirectAgentMode =
      adapter.config?.replyMode === "direct_agent" &&
      Boolean(adapter.config?.agentId);

    // Loads the conversation and records this message in it, at most once per event.
    let opened: Promise<OpenThread> | null = null;
    const openThread = () =>
      (opened ??= this.openThread(event, {
        threadId,
        agentId: adapter.config?.agentId ?? "deep-researcher",
        role,
        content: sanitized.sanitized,
      }));
    /** Keeps the bot's own words, so "cái nào rẻ hơn?" can refer back to them. */
    const remember = async (content: string, runId?: string) => {
      if (!opened) return;
      const { id } = await opened;
      if (!id) return;
      await this.threadStore
        ?.appendMessage({
          threadId: id,
          sender: "assistant",
          content,
          runId,
          meta: { platform: event.platform, connectionId: event.connectionId },
        })
        .catch((err: unknown) => logThreadError("reply persist", err));
    };

    // 4b. Pre-queue intent gating (keep greetings/acks/vague pings out of Deep Research)
    let intentDecision: ChatIntentDecision | null = null;
    if (stripped.length > 0) {
      // A direct agent answers everything itself, so an LLM verdict would be wasted.
      const useLlm = this.useLlmRouter && !isDirectAgentMode;
      const history = useLlm ? (await openThread()).history : [];
      intentDecision = await this.routeIntent(
        { content: sanitized.sanitized, agentName: event.botUsername, history },
        { useLlm },
      );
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
        const message =
          intentDecision.directReply?.trim() ||
          "Chào bạn! Nếu cần tra cứu hoặc phân tích sâu, cứ gửi câu hỏi cụ thể nhé.";
        await adapter.replyInThread({ channelId: event.channelId, threadId, message });
        await remember(message);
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
        const message = formatClarifyingMessage(intentDecision.clarifyingQuestions, vi);
        await adapter.replyInThread({ channelId: event.channelId, threadId, message });
        await remember(message);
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

    // 4c. Unified Agent Runtime mode (`replyMode: "direct_agent"` OR `intent: "tool_agent"`)
    const isToolAgentIntent = intentDecision?.intent === "tool_agent";
    if (isDirectAgentMode || isToolAgentIntent) {
      const boundAgentId = adapter.config?.agentId ?? "deep-researcher";
      const safeUser = sanitizeInlineLabel(event.userName.replace(/^@/, "")).sanitized;
      const directStartMs = Date.now();
      const actorSource: ActorSource =
        event.platform === "mattermost" || event.platform === "telegram"
          ? event.platform
          : "webhook";
      const { id: persistedThreadId, history } = await openThread();

      try {
        const result = await this.executeUnified({
          agentId: boundAgentId,
          mode: "tool_agent",
          message: sanitized.sanitized,
          threadId: persistedThreadId ?? threadId,
          actor: {
            userId: event.userId || safeUser,
            role: channelCapabilities.effectiveRole,
            teamIds: event.teamDomain ? [event.teamDomain.toLowerCase()] : [],
            source: actorSource,
          },
          capabilities: channelCapabilities,
          history,
          contextMeta: {
            platform: event.platform,
            connectionId: event.connectionId,
            channelId: event.channelId,
            channelName: event.channelName,
            teamDomain: event.teamDomain,
            userName: safeUser,
            externalThreadId: threadId,
            visibility: "channel",
          },
        });
        if (this.threadStore && persistedThreadId) {
          try {
            await this.threadStore.appendMessage({
              threadId: persistedThreadId,
              sender: "assistant",
              content: result.reply,
              meta: {
                platform: event.platform,
                connectionId: event.connectionId,
                externalEventId: event.externalEventId,
                intent: isToolAgentIntent ? "tool_agent" : "direct_agent",
                agentId: result.agentId,
                agentName: result.agentName,
                modelUsed: result.modelUsed ?? null,
                toolCalls: result.toolCalls,
                pendingApprovals: result.pendingApprovals,
                activity: result.activity,
              },
            });
          } catch (err) {
            console.error(
              "[channel-dispatcher] assistant reply persist failed:",
              scrubMattermostText(err instanceof Error ? err.message : String(err)),
            );
          }
        }
        await this.auditLog({
          actorRole: role,
          action: "channel.inbound_agent_replied",
          targetType: "channel_event",
          targetId: `${event.connectionId}:${event.externalEventId}`,
          detail: {
            connectionId: event.connectionId,
            platform: event.platform,
            agentId: result.agentId,
            modelUsed: result.modelUsed ?? null,
            threadId: persistedThreadId,
            mode: result.mode,
            toolCallCount: result.toolCalls.length,
            pendingApprovalCount: result.pendingApprovals.length,
          },
        });
        await adapter.replyInThread({
          channelId: event.channelId,
          threadId,
          message: result.reply,
        });
        return {
          status: "agent_replied",
          connectionId: event.connectionId,
          externalEventId: event.externalEventId,
          role,
          agentId: result.agentId,
        };
      } catch (err) {
        const safeErr = scrubMattermostText(
          err instanceof Error ? err.message : String(err),
        );
        if (this.threadStore && persistedThreadId) {
          try {
            await this.threadStore.appendMessage({
              threadId: persistedThreadId,
              sender: "assistant",
              content:
                "Chưa gọi được agent để phản hồi lúc này. Vui lòng kiểm tra model/API key hoặc thử lại sau.",
              meta: {
                platform: event.platform,
                connectionId: event.connectionId,
                externalEventId: event.externalEventId,
                agentId: boundAgentId,
                activity: {
                  kind: "tool_agent",
                  status: "failed",
                  summaryLine: `Lỗi khi gọi agent ${boundAgentId}`,
                  durationMs: Math.max(0, Date.now() - directStartMs),
                  errorMessage: safeErr,
                  steps: [
                    {
                      label: "Nhận tin nhắn & lọc an toàn",
                      detail: `${event.platform} · @${safeUser}`,
                      status: "done",
                    },
                    {
                      label: "Nạp ngữ cảnh hội thoại",
                      detail: `${history.length} tin trước đó`,
                      status: "done",
                    },
                    {
                      label: `Gọi agent ${boundAgentId}`,
                      detail: safeErr.slice(0, 180),
                      status: "failed",
                    },
                  ],
                },
              },
            });
          } catch (persistErr) {
            console.error(
              "[channel-dispatcher] failed reply persist failed:",
              scrubMattermostText(
                persistErr instanceof Error ? persistErr.message : String(persistErr),
              ),
            );
          }
        }
        await this.auditLog({
          actorRole: role,
          action: "channel.inbound_agent_error",
          targetType: "channel_event",
          targetId: `${event.connectionId}:${event.externalEventId}`,
          detail: {
            connectionId: event.connectionId,
            platform: event.platform,
            agentId: boundAgentId,
            error: safeErr,
          },
        });
        await adapter.replyInThread({
          channelId: event.channelId,
          threadId,
          message:
            "Chưa gọi được agent để phản hồi lúc này. Vui lòng kiểm tra model/API key hoặc thử lại sau.",
        });
        return {
          status: "direct_reply",
          connectionId: event.connectionId,
          externalEventId: event.externalEventId,
          role,
          agentId: boundAgentId,
        };
      }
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
    // The router's brief spells out what a follow-up such as "so sánh hai cái đó" refers to.
    const topic = intentDecision?.researchBrief?.trim() || sanitized.sanitized;
    const safeUser = user.sanitized;
    const sourceTag = [team.sanitized, channel.sanitized].filter(Boolean).join("/");
    const enrichedQuery = sourceTag
      ? `[${event.platform}:${event.connectionId}:${sourceTag} · @${safeUser} · role:${role}] ${topic}`
      : `[${event.platform}:${event.connectionId} · @${safeUser} · role:${role}] ${topic}`;

    // 6. Create run + audit + enqueue
    let runId: string;
    try {
      ({ runId } = await submitResearchRun(
        {
          capabilities: channelCapabilities,
          ownerUserId: event.userId || safeUser,
          visibility: "channel",
          job: {
            query: enrichedQuery,
            maxSubAgents: Math.min(3, channelCapabilities.maxSubAgents),
            mode: "live",
            role: channelCapabilities.effectiveRole,
            agentId: channelCapabilities.agentId,
            platform: event.platform,
            connectionId: event.connectionId,
            allowedMcpServers,
            allowedTools: channelCapabilities.allowedTools,
            allowedSkills: channelCapabilities.allowedSkills,
            allowDynamicSubAgents: channelCapabilities.allowDynamicSubAgents,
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

    const runLink = this.appUrl
      ? `[Xem trên workspace](${this.appUrl}/?run=${runId})`
      : `Mã lượt chạy: \`${runId}\``;
    const accepted = [
      intentDecision?.directReply?.trim() || "Để tôi tìm hiểu.",
      this.deliverResult
        ? "Xong tôi trả lời ngay trong thread này."
        : "Bạn mở workspace để xem kết quả nhé.",
    ].join(" ");

    const acknowledgement = {
      channelId: event.channelId,
      threadId,
      message: `${accepted}\n\n${runLink}`,
    };
    let editProgress: EditMessage | undefined;
    if (this.deliverResult && adapter.replyEditable) {
      const edit = await adapter.replyEditable(acknowledgement);
      editProgress = (checklist) => edit(`${accepted}\n\n${checklist}`);
    } else {
      await adapter.replyInThread(acknowledgement);
    }

    // Not awaited: a run takes minutes and the listener must keep reading messages.
    void this.deliverResult?.(
      runId,
      runLink,
      async (message) => {
        await adapter.replyInThread({ channelId: event.channelId, threadId, message });
        await remember(message, runId);
      },
      {},
      editProgress,
    ).catch((err: unknown) => {
      console.error(
        `[channel-dispatcher] result delivery failed for run ${runId}:`,
        scrubMattermostText(err instanceof Error ? err.message : String(err)),
      );
    });

    return {
      status: "accepted",
      connectionId: event.connectionId,
      externalEventId: event.externalEventId,
      role,
      runId,
    };
  }

  private async openThread(
    event: NormalizedInboundEvent,
    input: { threadId: string; agentId: string; role: AgentRole; content: string },
  ): Promise<OpenThread> {
    const { content } = input;
    const opened: OpenThread = { id: null, history: [] };
    if (!this.threadStore) return opened;
    const userName = sanitizeInlineLabel(event.userName.replace(/^@/, "")).sanitized;
    try {
      const thread = await this.threadStore.upsertThread({
        platform: event.platform,
        connectionId: event.connectionId,
        externalChannelId: event.channelId,
        externalThreadId: input.threadId,
        externalUserId: event.userId || userName,
        title: content.slice(0, 80) || `${event.platform} thread`,
        agentProfileId: input.agentId,
        role: input.role,
      });
      opened.id = thread.id;
      opened.history = await this.threadStore.getHistory(thread.id, 8);
      await this.threadStore.appendMessage({
        threadId: thread.id,
        sender: "user",
        content,
        meta: {
          platform: event.platform,
          connectionId: event.connectionId,
          externalEventId: event.externalEventId,
          userName,
        },
      });
    } catch (err) {
      logThreadError("history load/save", err);
    }
    return opened;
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
