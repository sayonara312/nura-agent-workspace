import { NextRequest, NextResponse } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import { createResearchRun } from "@/db/repository";
import { matchesAnyToken } from "@/mastra/auth/api-guard";
import {
  DEFAULT_MAX_QUERY_CHARS,
  MattermostRateLimiter,
  PostDeduplicator,
  resolveMattermostDispatchContext,
} from "@/mastra/integrations/mattermost-shared";
import { checkLiveResearchReadiness } from "@/mastra/models/credentials";
import { enqueueResearchJob } from "@/worker/queue";

const webhookDeduplicator = new PostDeduplicator();
const webhookRateLimiter = new MattermostRateLimiter({
  maxRequests: 20,
  windowMs: 60_000,
});

/**
 * Mattermost Slash Command / Outgoing Webhook bridge.
 *
 * Configure in Mattermost (Server 1, Server 2, etc.):
 * - Slash Command `/research` OR Outgoing Webhook with trigger word `@nura`
 * - Callback URL: https://<your-app>/api/integrations/mattermost/webhook
 * - Set `MATTERMOST_WEBHOOK_TOKENS` as comma-separated tokens (one per Mattermost server)
 *   so multiple self-hosted Mattermost servers can share one endpoint securely.
 *
 * Always fails closed (401) when `MATTERMOST_WEBHOOK_TOKENS` is missing or invalid.
 */
export async function POST(request: NextRequest) {
  const allowedTokens = (process.env.MATTERMOST_WEBHOOK_TOKENS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  if (allowedTokens.length === 0) {
    await appendAuditLog({
      actorRole: "anonymous",
      action: "webhook.mattermost_denied",
      targetType: "webhook",
      targetId: "mattermost",
      detail: { reason: "tokens_not_configured" },
    });
    return NextResponse.json(
      { error: "Mattermost webhook tokens are not configured." },
      { status: 401 },
    );
  }

  // Support both application/x-www-form-urlencoded (Mattermost default) and JSON
  const contentType = request.headers.get("content-type") ?? "";
  let token = "";
  let text = "";
  let userName = "mattermost-user";
  let channelName = "";
  let teamDomain = "";
  let postId = "";

  if (contentType.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    token = String(body.token ?? "").trim();
    text = String(body.text ?? "").slice(0, DEFAULT_MAX_QUERY_CHARS);
    userName = String(body.user_name ?? userName).slice(0, 80);
    channelName = String(body.channel_name ?? "").slice(0, 80);
    teamDomain = String(body.team_domain ?? "").slice(0, 80);
    postId = String(body.post_id ?? "").trim().slice(0, 80);
  } else {
    const form = await request.formData();
    token = String(form.get("token") ?? "").trim();
    text = String(form.get("text") ?? "").slice(0, DEFAULT_MAX_QUERY_CHARS);
    userName = String(form.get("user_name") ?? userName).slice(0, 80);
    channelName = String(form.get("channel_name") ?? "").slice(0, 80);
    teamDomain = String(form.get("team_domain") ?? "").slice(0, 80);
    postId = String(form.get("post_id") ?? "").trim().slice(0, 80);
  }

  if (!matchesAnyToken(token, allowedTokens)) {
    await appendAuditLog({
      actorRole: "anonymous",
      action: "webhook.mattermost_denied",
      targetType: "webhook",
      targetId: "mattermost",
      detail: { reason: "invalid_token", teamDomain },
    });
    return NextResponse.json({ error: "Invalid Mattermost token" }, { status: 401 });
  }

  // Idempotent deduplication when Mattermost supplies a post_id
  if (postId && !webhookDeduplicator.tryAcquire(postId)) {
    return NextResponse.json({
      response_type: "ephemeral",
      duplicate: true,
      text: "Yêu cầu này đã được ghi nhận trước đó.",
    });
  }

  // Rate limit per team/user
  const rateLimit = webhookRateLimiter.check(`${teamDomain}:${userName}`);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        response_type: "ephemeral",
        code: "RATE_LIMITED",
        text: "Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ít giây.",
      },
      { status: 429 },
    );
  }

  const dispatch = resolveMattermostDispatchContext({
    text,
    teamDomain,
    channelName,
    userName,
  });

  if (dispatch.cleanedQuery.length < 3) {
    return NextResponse.json({
      response_type: "ephemeral",
      text: "Cú pháp: `/research <chủ đề cần nghiên cứu>` (tối thiểu 3 ký tự).",
    });
  }

  const readiness = checkLiveResearchReadiness();
  if (!readiness.ready) {
    return NextResponse.json(
      {
        response_type: "ephemeral",
        code: "LIVE_KEYS_MISSING",
        missing: readiness.missing,
        text: readiness.message,
      },
      { status: 503 },
    );
  }
  const mode = "live" as const;

  const runId = await createResearchRun({
    query: dispatch.enrichedQuery,
    mode,
    maxSubAgents: 3,
  });

  await appendAuditLog({
    actorRole: dispatch.role,
    action: "webhook.mattermost_accepted",
    targetType: "research_run",
    targetId: runId,
    detail: {
      teamDomain,
      channelName,
      mode,
      redactedCount: dispatch.redactedCount,
      injectionHitCount: dispatch.injectionHits.length,
    },
  });

  await enqueueResearchJob({
    runId,
    query: dispatch.enrichedQuery,
    maxSubAgents: 3,
    mode,
    role: dispatch.role,
    allowedMcpServers: dispatch.allowedMcpServers,
  });

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
  const linkLine = appUrl
    ? `\nTheo dõi trực tiếp: ${appUrl}/?run=${runId}`
    : `\nRun ID: \`${runId}\` (mở \`/?run=${runId}\` trên workspace)`;

  return NextResponse.json({
    response_type: "in_channel",
    text: `Đã nhận yêu cầu nghiên cứu từ @${userName} (**${mode.toUpperCase()}** · scope: \`${dispatch.role}\`): *${dispatch.sanitizedQuery}*${linkLine}`,
  });
}
