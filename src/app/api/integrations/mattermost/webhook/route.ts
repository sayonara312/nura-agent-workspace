import { NextRequest, NextResponse } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import { createResearchRun } from "@/db/repository";
import { matchesAnyToken } from "@/mastra/auth/api-guard";
import {
  resolveAllowedMcpServers,
  resolveRoleFromMattermost,
} from "@/mastra/auth/scopes";
import { enqueueResearchJob } from "@/worker/queue";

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

  if (contentType.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    token = String(body.token ?? "").trim();
    text = String(body.text ?? "").slice(0, 1000);
    userName = String(body.user_name ?? userName).slice(0, 80);
    channelName = String(body.channel_name ?? "").slice(0, 80);
    teamDomain = String(body.team_domain ?? "").slice(0, 80);
  } else {
    const form = await request.formData();
    token = String(form.get("token") ?? "").trim();
    text = String(form.get("text") ?? "").slice(0, 1000);
    userName = String(form.get("user_name") ?? userName).slice(0, 80);
    channelName = String(form.get("channel_name") ?? "").slice(0, 80);
    teamDomain = String(form.get("team_domain") ?? "").slice(0, 80);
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

  const cleanedQuery = text.replace(/^@nura\s*/i, "").trim();
  if (cleanedQuery.length < 3) {
    return NextResponse.json({
      response_type: "ephemeral",
      text: "Cú pháp: `/research <chủ đề cần nghiên cứu>` (tối thiểu 3 ký tự).",
    });
  }

  const mode =
    (Boolean(process.env.OPENAI_API_KEY) ||
      Boolean(process.env.ANTHROPIC_API_KEY) ||
      Boolean(process.env.GOOGLE_API_KEY)) &&
    Boolean(process.env.TAVILY_API_KEY)
      ? "live"
      : "demo";

  const role = resolveRoleFromMattermost(teamDomain);
  const allowedMcpServers = resolveAllowedMcpServers(role);

  const sourceTag = [teamDomain, channelName].filter(Boolean).join("/");
  const enrichedQuery = sourceTag
    ? `[Mattermost:${sourceTag} · @${userName} · role:${role}] ${cleanedQuery}`
    : cleanedQuery;

  const runId = await createResearchRun({
    query: enrichedQuery,
    mode,
    maxSubAgents: 3,
  });

  await appendAuditLog({
    actorRole: role,
    action: "webhook.mattermost_accepted",
    targetType: "research_run",
    targetId: runId,
    detail: { teamDomain, channelName, mode },
  });

  await enqueueResearchJob({
    runId,
    query: enrichedQuery,
    maxSubAgents: 3,
    mode,
    role,
    allowedMcpServers,
  });

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
  const linkLine = appUrl
    ? `\nTheo dõi trực tiếp: ${appUrl}/?run=${runId}`
    : `\nRun ID: \`${runId}\` (mở \`/?run=${runId}\` trên workspace)`;

  return NextResponse.json({
    response_type: "in_channel",
    text: `Đã nhận yêu cầu nghiên cứu từ @${userName} (**${mode.toUpperCase()}** · scope: \`${role}\`): *${cleanedQuery}*${linkLine}`,
  });
}
