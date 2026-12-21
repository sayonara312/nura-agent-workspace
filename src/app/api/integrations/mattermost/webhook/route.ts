import { NextRequest, NextResponse } from "next/server";
import { createResearchRun } from "@/db/repository";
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
 */
export async function POST(request: NextRequest) {
  const allowedTokens = (process.env.MATTERMOST_WEBHOOK_TOKENS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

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
    token = String(body.token ?? "");
    text = String(body.text ?? "");
    userName = String(body.user_name ?? userName);
    channelName = String(body.channel_name ?? "");
    teamDomain = String(body.team_domain ?? "");
  } else {
    const form = await request.formData();
    token = String(form.get("token") ?? "");
    text = String(form.get("text") ?? "");
    userName = String(form.get("user_name") ?? userName);
    channelName = String(form.get("channel_name") ?? "");
    teamDomain = String(form.get("team_domain") ?? "");
  }

  // Fail closed in production when tokens are configured or missing
  if (allowedTokens.length > 0 && !allowedTokens.includes(token)) {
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
