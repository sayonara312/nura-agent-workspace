import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import { matchesAnyToken } from "@/mastra/auth/api-guard";
import { WebhookReplyAdapter } from "@/mastra/channels/adapters/webhook-reply-adapter";
import { ChannelDispatcher } from "@/mastra/channels/dispatcher";
import { loadChannelRegistryConfig } from "@/mastra/channels/registry";
import { SqliteChannelEventStore } from "@/mastra/channels/sqlite-event-store";
import {
  ChannelSubmitError,
  type ChannelConnectionConfig,
  type ChannelEventStore,
  type NormalizedInboundEvent,
} from "@/mastra/channels/types";
import {
  DEFAULT_MAX_QUERY_CHARS,
  MattermostRateLimiter,
} from "@/mastra/channels/adapters/mattermost-shared";
import { sanitizeInlineLabel } from "@/mastra/security/prompt-guard";

const DEFAULT_TOKEN_ENV = "MATTERMOST_WEBHOOK_TOKENS";

/** Used only when no registry exists, so webhook-only installs keep working. */
const DEFAULT_CONNECTION: ChannelConnectionConfig = {
  id: "mattermost_default",
  platform: "mattermost",
  enabled: true,
  mode: "webhook",
  webhookTokenEnv: DEFAULT_TOKEN_ENV,
  defaultRole: "viewer",
};

const webhookRateLimiter = new MattermostRateLimiter({
  maxRequests: 20,
  windowMs: 60_000,
});
/** Limiters of connections with their own `rateLimit`, kept across requests. */
const connectionLimiters = new Map<string, MattermostRateLimiter>();

class DedupStoreError extends Error {}

let sharedEventStore: SqliteChannelEventStore | null = null;

/** One durable store per process, opened on first use. */
function openEventStore(): ChannelEventStore {
  const guard = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      throw new DedupStoreError(err instanceof Error ? err.message : String(err));
    }
  };
  const store = guard(() => (sharedEventStore ??= new SqliteChannelEventStore()));
  return {
    tryAcquire: (conn, evt) => guard(() => store.tryAcquire(conn, evt)),
    has: (conn, evt) => guard(() => store.has(conn, evt)),
    release: (conn, evt) => guard(() => store.release(conn, evt)),
  };
}

async function deny(
  status: number,
  reason: string,
  error: string,
  detail?: Record<string, unknown>,
) {
  await appendAuditLog({
    actorRole: "anonymous",
    action: "webhook.mattermost_denied",
    targetType: "webhook",
    targetId: "mattermost",
    detail: { reason, ...(detail ?? {}) },
  });
  return NextResponse.json({ error, reason }, { status });
}

function dedupUnavailable() {
  return NextResponse.json(
    {
      response_type: "ephemeral",
      code: "DEDUP_STORE_UNAVAILABLE",
      text: "Không mở được kho chống trùng. Yêu cầu chưa được ghi nhận.",
    },
    { status: 503 },
  );
}

/**
 * Mattermost Slash Command / Outgoing Webhook bridge.
 *
 * Configure in Mattermost (Server 1, Server 2, etc.):
 * - Slash Command `/research` OR Outgoing Webhook with trigger word `@nura`
 * - Callback URL: https://<your-app>/api/integrations/mattermost/webhook
 * - The verification token identifies the channel registry connection
 *   (`webhookTokenEnv`, default `MATTERMOST_WEBHOOK_TOKENS`, comma-separated),
 *   so its `enabled`, `defaultRole` and `teamRoleMap` settings apply here too.
 *
 * Always fails closed: 401 without a matching token, 503 on a malformed registry.
 * Dedup, rate limit, RBAC and queueing go through `ChannelDispatcher`.
 */
export async function POST(request: NextRequest) {
  const registry = loadChannelRegistryConfig();
  if (registry.source === "malformed") {
    return deny(503, "registry_malformed", "Channel registry config is invalid.");
  }

  const connections =
    registry.source === "empty" ? [DEFAULT_CONNECTION] : registry.connections;
  const candidates = connections
    .filter((c) => c.platform === "mattermost")
    .map((config) => ({
      config,
      tokens: (process.env[config.webhookTokenEnv ?? DEFAULT_TOKEN_ENV] ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    }))
    .filter((c) => c.tokens.length > 0);

  if (candidates.length === 0) {
    return deny(401, "tokens_not_configured", "Mattermost webhook tokens are not configured.");
  }

  // Support both application/x-www-form-urlencoded (Mattermost default) and JSON
  const contentType = request.headers.get("content-type") ?? "";
  let read: (name: string) => string;
  if (contentType.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    read = (name) => String(body?.[name] ?? "");
  } else {
    const form = await request.formData();
    read = (name) => String(form.get(name) ?? "");
  }

  const token = read("token").trim();
  const text = read("text").slice(0, DEFAULT_MAX_QUERY_CHARS);
  const userName = (read("user_name") || "mattermost-user").slice(0, 80);
  const userId = read("user_id").trim().slice(0, 80) || userName;
  const channelName = read("channel_name").slice(0, 80);
  const channelId = read("channel_id").trim().slice(0, 80) || channelName || "webhook";
  const teamDomain = read("team_domain").slice(0, 80);
  const postId = read("post_id").trim().slice(0, 80);
  const triggerId = read("trigger_id").trim().slice(0, 300);
  const safeTeam = sanitizeInlineLabel(teamDomain).sanitized;

  const matches = candidates.filter((c) => matchesAnyToken(token, c.tokens));
  if (matches.length === 0) {
    return deny(401, "invalid_token", "Invalid Mattermost token", { teamDomain: safeTeam });
  }
  if (matches.length > 1) {
    return deny(401, "ambiguous_connection", "Mattermost token matches several connections.", {
      connectionIds: matches.map((m) => m.config.id),
    });
  }
  const connection = matches[0].config;
  if (!connection.enabled) {
    return deny(403, "connection_disabled", "This Mattermost connection is disabled.", {
      connectionId: connection.id,
    });
  }

  const event: NormalizedInboundEvent = {
    connectionId: connection.id,
    platform: "mattermost",
    externalEventId:
      postId || (triggerId ? `trigger:${triggerId}` : crypto.randomUUID()),
    channelId,
    threadId: postId,
    userId,
    userName,
    teamDomain,
    channelName,
    text,
    isDirectMessage: false,
    isMention: true,
  };
  const adapter = new WebhookReplyAdapter(connection);

  let outcome;
  try {
    const dispatcher = new ChannelDispatcher({
      eventStore: openEventStore(),
      rateLimiter: webhookRateLimiter,
      connectionLimiters,
      useLlmRouter: true,
    });
    outcome = await dispatcher.dispatch(event, adapter);
  } catch (err) {
    if (err instanceof DedupStoreError) return dedupUnavailable();
    if (err instanceof ChannelSubmitError) {
      return NextResponse.json(
        { response_type: "ephemeral", code: "QUEUE_UNAVAILABLE", text: adapter.replyText },
        { status: 503 },
      );
    }
    throw err;
  }

  if (outcome.status === "denied") {
    return NextResponse.json(
      {
        response_type: "ephemeral",
        code: "CAPABILITY_DENIED",
        deniedReasons: outcome.deniedReasons ?? [],
        text: adapter.replyText,
      },
      { status: 403 },
    );
  }
  if (outcome.status === "duplicate") {
    return NextResponse.json({
      response_type: "ephemeral",
      duplicate: true,
      text: "Yêu cầu này đã được ghi nhận trước đó.",
    });
  }
  if (outcome.status === "rate_limited") {
    return NextResponse.json(
      { response_type: "ephemeral", code: "RATE_LIMITED", text: adapter.replyText },
      { status: 429 },
    );
  }
  if (outcome.status === "too_short") {
    return NextResponse.json({
      response_type: "ephemeral",
      text: "Cú pháp: `/research <chủ đề cần nghiên cứu>` (tối thiểu 3 ký tự).",
    });
  }
  if (outcome.status === "direct_reply" || outcome.status === "clarify") {
    return NextResponse.json({
      response_type: "ephemeral",
      text: adapter.replyText,
    });
  }
  if (outcome.status === "live_keys_missing") {
    return NextResponse.json(
      {
        response_type: "ephemeral",
        code: "LIVE_KEYS_MISSING",
        missing: outcome.missing,
        text: adapter.replyText,
      },
      { status: 503 },
    );
  }

  await appendAuditLog({
    actorRole: outcome.role ?? "viewer",
    action: "webhook.mattermost_accepted",
    targetType: "research_run",
    targetId: outcome.runId ?? "unknown",
    detail: {
      connectionId: connection.id,
      teamDomain: safeTeam,
      channelName: sanitizeInlineLabel(channelName).sanitized,
      mode: "live",
    },
  });

  return NextResponse.json({ response_type: "in_channel", text: adapter.replyText });
}
