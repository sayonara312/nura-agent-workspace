import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse, connection } from "next/server";
import { z } from "zod";
import { appendAuditLog } from "@/db/governance-repository";
import { listAgentProfiles } from "@/db/platform-repository";
import { requireAuthorization } from "@/mastra/auth/api-guard";
import {
  DEFAULT_CHANNELS_CONFIG_PATH,
  loadChannelRegistryConfig,
} from "@/mastra/channels/registry";
import {
  getListenerSnapshots,
  startMattermostListener,
  stopMattermostListener,
} from "@/mastra/channels/runtime-manager";
import {
  ChannelRegistryFileSchema,
  EXTERNAL_CHANNEL_ROLES,
  type ChannelConnectionConfig,
} from "@/mastra/channels/types";
import {
  mmRestFetch,
  resolveMattermostConfig,
  scrubMattermostText,
} from "@/mastra/channels/adapters/mattermost-shared";
import { loadMcpRegistryConfig } from "@/mastra/mcp/registry";
import { upsertEnvLocalFile } from "@/mastra/models/env-store";
import { validateProviderBaseUrl } from "@/mastra/models/ssrf-guard";

const ALLOWED_CHANNEL_ENV_VARS = new Set([
  "MATTERMOST_URL",
  "MATTERMOST_BOT_TOKEN",
  "MATTERMOST_WEBHOOK_TOKENS",
]);

function getChannelsConfigPath(): string {
  return path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    process.env.CHANNEL_CONNECTIONS_CONFIG_PATH ?? DEFAULT_CHANNELS_CONFIG_PATH,
  );
}

function readMattermostMcpSources(): Array<{
  id: string;
  label: string;
  hasUrl: boolean;
  hasToken: boolean;
}> {
  try {
    const { servers } = loadMcpRegistryConfig();
    return Object.entries(servers)
      .filter(([, entry]) => entry.platform === "mattermost" && entry.transport === "stdio")
      .map(([id, entry]) => {
        const env = entry.transport === "stdio" ? (entry.env ?? {}) : {};
        return {
          id,
          label: entry.label,
          hasUrl: Boolean(env.MATTERMOST_URL?.trim()),
          hasToken: Boolean((env.MATTERMOST_BOT_TOKEN ?? env.MATTERMOST_TOKEN)?.trim()),
        };
      });
  } catch {
    return [];
  }
}

function extractMattermostMcpCredentials(serverId: string): {
  url: string;
  token: string;
} | null {
  try {
    const { servers } = loadMcpRegistryConfig();
    const entry = servers[serverId];
    if (!entry || entry.platform !== "mattermost" || entry.transport !== "stdio") {
      return null;
    }
    const url = (entry.env?.MATTERMOST_URL ?? "").trim();
    const token = (
      entry.env?.MATTERMOST_BOT_TOKEN ??
      entry.env?.MATTERMOST_TOKEN ??
      ""
    ).trim();
    return { url, token };
  } catch {
    return null;
  }
}

function writeChannelsConfig(connections: ChannelConnectionConfig[]): void {
  const filePath = getChannelsConfigPath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const validated = ChannelRegistryFileSchema.parse({ connections });
  fs.writeFileSync(filePath, JSON.stringify(validated, null, 2) + "\n", "utf8");
}

async function readSafeSummary() {
  const registry = loadChannelRegistryConfig();
  const envUrl = (process.env.MATTERMOST_URL ?? "").trim();
  const envToken = (
    process.env.MATTERMOST_BOT_TOKEN ??
    process.env.MATTERMOST_TOKEN ??
    ""
  ).trim();
  const envWebhook = (process.env.MATTERMOST_WEBHOOK_TOKENS ?? "").trim();
  const allAgents = await listAgentProfiles().catch(() => []);
  const agents = allAgents
    .filter((a) => a.enabled)
    .map((a) => ({ id: a.id, name: a.name, modelRole: a.modelRole }));

  return {
    source: registry.source,
    warnings: registry.warnings,
    connections: registry.connections,
    listeners: getListenerSnapshots(),
    agents,
    webhookPath: "/api/integrations/mattermost/webhook",
    envStatus: {
      MATTERMOST_URL: Boolean(envUrl),
      MATTERMOST_BOT_TOKEN: Boolean(envToken),
      MATTERMOST_WEBHOOK_TOKENS: Boolean(envWebhook),
    },
    /** Non-secret URL preview for form prefill only. */
    mattermostUrlPreview: envUrl || "",
    mcpSources: readMattermostMcpSources(),
  };
}

const saveSchema = z.object({
  action: z.literal("save").default("save"),
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, "ID chỉ gồm chữ thường, số, _ hoặc -")
    .default("mattermost_default"),
  enabled: z.boolean().default(true),
  mode: z.enum(["websocket", "webhook", "hybrid"]).default("websocket"),
  defaultRole: z.enum(EXTERNAL_CHANNEL_ROLES).default("viewer"),
  agentId: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/, "agentId không hợp lệ")
    .optional(),
  replyMode: z.enum(["direct_agent", "deep_research"]).default("direct_agent"),
  baseUrl: z.string().trim().max(500).optional(),
  botToken: z.string().trim().max(500).optional(),
  webhookTokens: z.string().trim().max(1000).optional(),
  reuseMcpServerId: z.string().trim().max(64).optional(),
});

const startListenerSchema = z.object({
  action: z.literal("start_listener"),
  id: z.string().trim().min(2).max(64).default("mattermost_default"),
});

const stopListenerSchema = z.object({
  action: z.literal("stop_listener"),
  id: z.string().trim().min(2).max(64).default("mattermost_default"),
});

const testSchema = z.object({
  action: z.literal("test"),
  baseUrl: z.string().trim().max(500).optional(),
  botToken: z.string().trim().max(500).optional(),
  reuseMcpServerId: z.string().trim().max(64).optional(),
});

const toggleSchema = z.object({
  action: z.literal("toggle"),
  id: z.string().trim().min(2).max(64),
  enabled: z.boolean(),
});

const postSchema = z.union([
  testSchema,
  toggleSchema,
  startListenerSchema,
  stopListenerSchema,
  saveSchema,
]);

export async function GET(request: NextRequest) {
  await connection();
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "channel.read_denied",
    targetType: "channel_connection",
    targetId: "registry",
    message: "Forbidden: only infra or admin can view channel setup.",
  });
  if (!auth.ok) return auth.response;

  return NextResponse.json(await readSafeSummary());
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthorization(request, {
    permission: "canManageMcp",
    deniedAction: "channel.configure_denied",
    targetType: "channel_connection",
    targetId: "registry",
    message: "Forbidden: only infra or admin can configure channels.",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid channel config payload" },
      { status: 400 },
    );
  }

  const data = parsed.data;

  if (data.action === "toggle") {
    const registry = loadChannelRegistryConfig();
    if (registry.source === "malformed") {
      return NextResponse.json(
        { error: "File cấu hình data/channels.config.json đang lỗi cú pháp." },
        { status: 400 },
      );
    }
    const existing = registry.connections.find((c) => c.id === data.id);
    if (!existing) {
      return NextResponse.json(
        { error: `Không tìm thấy kết nối "${data.id}".` },
        { status: 404 },
      );
    }
    const next = registry.connections.map((c) =>
      c.id === data.id ? { ...c, enabled: data.enabled } : c,
    );
    writeChannelsConfig(next);
    await appendAuditLog({
      actorRole: auth.role,
      action: "channel.connection_toggled",
      targetType: "channel_connection",
      targetId: data.id,
      detail: { enabled: data.enabled },
    });
    return NextResponse.json({ ok: true, ...(await readSafeSummary()) });
  }

  if (data.action === "start_listener") {
    try {
      const listener = await startMattermostListener(data.id);
      await appendAuditLog({
        actorRole: auth.role,
        action: "channel.listener_started",
        targetType: "channel_connection",
        targetId: data.id,
        detail: { botUsername: listener.botUsername, agentId: listener.agentId },
      });
      return NextResponse.json({ ok: true, listener, ...(await readSafeSummary()) });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Không thể bật listener." },
        { status: 400 },
      );
    }
  }

  if (data.action === "stop_listener") {
    await stopMattermostListener(data.id);
    await appendAuditLog({
      actorRole: auth.role,
      action: "channel.listener_stopped",
      targetType: "channel_connection",
      targetId: data.id,
    });
    return NextResponse.json({ ok: true, ...(await readSafeSummary()) });
  }

  // Resolve Mattermost URL & token (reuse server-side from MCP if requested)
  const reused = data.reuseMcpServerId
    ? extractMattermostMcpCredentials(data.reuseMcpServerId)
    : null;
  if (data.reuseMcpServerId && !reused) {
    return NextResponse.json(
      { error: `Không tìm thấy MCP server Mattermost "${data.reuseMcpServerId}".` },
      { status: 400 },
    );
  }

  const effectiveUrl = (
    data.baseUrl ||
    reused?.url ||
    process.env.MATTERMOST_URL ||
    ""
  ).trim();
  const effectiveToken = (
    data.botToken ||
    reused?.token ||
    process.env.MATTERMOST_BOT_TOKEN ||
    process.env.MATTERMOST_TOKEN ||
    ""
  ).trim();

  if (data.action === "test") {
    const started = Date.now();
    try {
      const mmConfig = resolveMattermostConfig({
        MATTERMOST_URL: effectiveUrl,
        MATTERMOST_BOT_TOKEN: effectiveToken,
      });
      const me = (await mmRestFetch(mmConfig, "/users/me")) as {
        id?: string;
        username?: string;
      };
      return NextResponse.json({
        ok: true,
        botUsername: typeof me.username === "string" ? me.username : "",
        botUserId: typeof me.id === "string" ? me.id : "",
        latencyMs: Date.now() - started,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json(
        {
          ok: false,
          error: scrubMattermostText(msg, [effectiveToken]),
          latencyMs: Date.now() - started,
        },
        { status: 400 },
      );
    }
  }

  // action === "save"
  if (!effectiveUrl) {
    return NextResponse.json(
      { error: "Vui lòng nhập Mattermost URL (ví dụ https://mattermost.example.com:8065)." },
      { status: 400 },
    );
  }
  const checkedUrl = validateProviderBaseUrl(effectiveUrl, { allowLocal: true });
  if (!checkedUrl.ok) {
    return NextResponse.json(
      { error: `Mattermost URL không hợp lệ: ${checkedUrl.error}` },
      { status: 400 },
    );
  }

  const envPatch = new Map<string, string | null>();
  envPatch.set("MATTERMOST_URL", checkedUrl.normalized.replace(/\/+$/, ""));
  if (data.botToken) {
    envPatch.set("MATTERMOST_BOT_TOKEN", data.botToken);
  } else if (reused?.token && !process.env.MATTERMOST_BOT_TOKEN?.trim()) {
    envPatch.set("MATTERMOST_BOT_TOKEN", reused.token);
  }
  if (data.webhookTokens !== undefined && data.webhookTokens !== "") {
    envPatch.set("MATTERMOST_WEBHOOK_TOKENS", data.webhookTokens);
  }

  let updatedEnvVars: string[] = [];
  try {
    updatedEnvVars = upsertEnvLocalFile(envPatch, ALLOWED_CHANNEL_ENV_VARS);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Không thể ghi .env.local" },
      { status: 400 },
    );
  }

  const registry = loadChannelRegistryConfig();
  const nextEntry: ChannelConnectionConfig = {
    id: data.id,
    platform: "mattermost",
    enabled: data.enabled,
    mode: data.mode,
    urlEnv: "MATTERMOST_URL",
    tokenEnv: "MATTERMOST_BOT_TOKEN",
    webhookTokenEnv: "MATTERMOST_WEBHOOK_TOKENS",
    defaultRole: data.defaultRole,
    agentId: data.agentId || undefined,
    replyMode: data.replyMode,
  };

  const existingList = registry.source === "file" ? registry.connections : [];
  const exists = existingList.some((c) => c.id === data.id);
  const nextConnections = exists
    ? existingList.map((c) => (c.id === data.id ? nextEntry : c))
    : [...existingList, nextEntry];

  writeChannelsConfig(nextConnections);

  await appendAuditLog({
    actorRole: auth.role,
    action: "channel.connection_configured",
    targetType: "channel_connection",
    targetId: data.id,
    detail: {
      platform: "mattermost",
      mode: data.mode,
      defaultRole: data.defaultRole,
      enabled: data.enabled,
      reusedMcpServerId: data.reuseMcpServerId || null,
      updatedEnvVars,
    },
  });

  return NextResponse.json({
    ok: true,
    updatedEnvVars,
    ...(await readSafeSummary()),
  });
}
