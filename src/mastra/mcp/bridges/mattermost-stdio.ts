/**
 * Internal STDIO MCP bridge for Mattermost REST API v4 using a Bot Access Token.
 *
 * Env vars:
 * - MATTERMOST_URL: Base URL of the Mattermost server (e.g. https://mattermost.example.com:8065)
 * - MATTERMOST_BOT_TOKEN (or MATTERMOST_TOKEN): Bot/Personal Access Token
 *
 * Run via: `npx tsx src/mastra/mcp/bridges/mattermost-stdio.ts`
 * Stdout is strictly reserved for newline-delimited JSON-RPC 2.0 MCP messages.
 */
import readline from "node:readline";

const PROTOCOL_VERSION = "2024-11-05";
const MAX_TEXT_CHARS = 10_000;
const REQUEST_TIMEOUT_MS = 12_000;

const BLOCKED_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "100.100.100.200",
  "0.0.0.0",
]);

function resolveConfig(): { baseUrl: string; token: string } {
  const rawUrl = (process.env.MATTERMOST_URL ?? "").trim().replace(/\/+$/, "");
  const token = (
    process.env.MATTERMOST_BOT_TOKEN ??
    process.env.MATTERMOST_TOKEN ??
    ""
  ).trim();

  if (!rawUrl) {
    throw new Error("Missing MATTERMOST_URL environment variable");
  }
  if (!token) {
    throw new Error("Missing MATTERMOST_BOT_TOKEN environment variable");
  }

  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported MATTERMOST_URL protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith(".metadata.google.internal") ||
    /^169\.254\./.test(host) ||
    host.startsWith("[fe80:")
  ) {
    throw new Error(`Blocked MATTERMOST_URL host: ${host}`);
  }

  return { baseUrl: rawUrl, token };
}

async function mmFetch(
  apiPath: string,
  init?: { method?: string; body?: unknown },
): Promise<unknown> {
  const { baseUrl, token } = resolveConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(`${baseUrl}/api/v4${apiPath}`, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(
        `Mattermost API ${res.status} ${res.statusText}: ${rawText.slice(0, 300)}`,
      );
    }

    return rawText ? JSON.parse(rawText) : {};
  } finally {
    clearTimeout(timer);
  }
}

function asBoundedText(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_TEXT_CHARS)}\n... [truncated ${text.length - MAX_TEXT_CHARS} chars]`;
}

function requireString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new Error(`Argument "${key}" (non-empty string) is required`);
  }
  return v.trim();
}

const TOOLS = [
  {
    name: "get_me",
    description: "Get the authenticated Mattermost bot profile to verify the connection.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_teams",
    description: "List Mattermost teams the bot account belongs to.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_channels",
    description: "List channels the bot can access inside a team.",
    inputSchema: {
      type: "object",
      properties: {
        team_id: { type: "string", description: "Mattermost team ID" },
      },
      required: ["team_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_channel_posts",
    description: "Read recent messages from a Mattermost channel.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Mattermost channel ID" },
        per_page: {
          type: "number",
          description: "Number of posts to fetch (1-50, default 20)",
        },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_thread",
    description: "Read all messages in a Mattermost thread starting from a post ID.",
    inputSchema: {
      type: "object",
      properties: {
        post_id: { type: "string", description: "Root or reply post ID" },
      },
      required: ["post_id"],
      additionalProperties: false,
    },
  },
  {
    name: "search_posts",
    description: "Search messages in a Mattermost team.",
    inputSchema: {
      type: "object",
      properties: {
        team_id: { type: "string", description: "Mattermost team ID" },
        terms: { type: "string", description: "Search query text" },
      },
      required: ["team_id", "terms"],
      additionalProperties: false,
    },
  },
  {
    name: "post_message",
    description: "Send a message or reply to a Mattermost channel/thread as the bot.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Target channel ID" },
        message: { type: "string", description: "Message markdown content" },
        root_id: { type: "string", description: "Optional thread root post ID" },
      },
      required: ["channel_id", "message"],
      additionalProperties: false,
    },
  },
];

async function executeTool(
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (name) {
    case "get_me": {
      const me = (await mmFetch("/users/me")) as Record<string, unknown>;
      return {
        id: me.id,
        username: me.username,
        email: me.email,
        first_name: me.first_name,
        last_name: me.last_name,
        is_bot: me.is_bot,
        roles: me.roles,
      };
    }
    case "list_teams": {
      const teams = (await mmFetch("/users/me/teams")) as Array<Record<string, unknown>>;
      return teams.map((t) => ({
        id: t.id,
        name: t.name,
        display_name: t.display_name,
        type: t.type,
      }));
    }
    case "list_channels": {
      const teamId = requireString(args, "team_id");
      const channels = (await mmFetch(
        `/users/me/teams/${encodeURIComponent(teamId)}/channels`,
      )) as Array<Record<string, unknown>>;
      return channels.map((c) => ({
        id: c.id,
        name: c.name,
        display_name: c.display_name,
        type: c.type,
        purpose: c.purpose,
      }));
    }
    case "get_channel_posts": {
      const channelId = requireString(args, "channel_id");
      const rawPerPage = typeof args.per_page === "number" ? args.per_page : 20;
      const perPage = Math.max(1, Math.min(50, Math.floor(rawPerPage)));
      const data = (await mmFetch(
        `/channels/${encodeURIComponent(channelId)}/posts?per_page=${perPage}`,
      )) as { order?: string[]; posts?: Record<string, Record<string, unknown>> };
      const order = data.order ?? [];
      const posts = data.posts ?? {};
      return order.map((id) => {
        const p = posts[id] ?? {};
        return {
          id: p.id,
          user_id: p.user_id,
          create_at: p.create_at,
          root_id: p.root_id,
          message: p.message,
        };
      });
    }
    case "get_thread": {
      const postId = requireString(args, "post_id");
      const data = (await mmFetch(
        `/posts/${encodeURIComponent(postId)}/thread`,
      )) as { order?: string[]; posts?: Record<string, Record<string, unknown>> };
      const order = data.order ?? [];
      const posts = data.posts ?? {};
      return order.map((id) => {
        const p = posts[id] ?? {};
        return {
          id: p.id,
          user_id: p.user_id,
          create_at: p.create_at,
          root_id: p.root_id,
          message: p.message,
        };
      });
    }
    case "search_posts": {
      const teamId = requireString(args, "team_id");
      const terms = requireString(args, "terms");
      const data = (await mmFetch(
        `/teams/${encodeURIComponent(teamId)}/posts/search`,
        { method: "POST", body: { terms, is_or_search: false } },
      )) as { order?: string[]; posts?: Record<string, Record<string, unknown>> };
      const order = data.order ?? [];
      const posts = data.posts ?? {};
      return order.slice(0, 30).map((id) => {
        const p = posts[id] ?? {};
        return {
          id: p.id,
          channel_id: p.channel_id,
          user_id: p.user_id,
          create_at: p.create_at,
          message: p.message,
        };
      });
    }
    case "post_message": {
      const channelId = requireString(args, "channel_id");
      const message = requireString(args, "message");
      const rootId =
        typeof args.root_id === "string" && args.root_id.trim()
          ? args.root_id.trim()
          : undefined;
      const created = (await mmFetch("/posts", {
        method: "POST",
        body: {
          channel_id: channelId,
          message,
          ...(rootId ? { root_id: rootId } : {}),
        },
      })) as Record<string, unknown>;
      return {
        id: created.id,
        channel_id: created.channel_id,
        root_id: created.root_id,
        create_at: created.create_at,
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    return;
  }

  const { id, method, params } = req;

  // Notifications have no id and require no response.
  if (id === undefined || id === null) {
    return;
  }

  void (async () => {
    try {
      if (method === "initialize") {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: {
              name: "nura-mattermost-bot-bridge",
              version: "1.0.0",
            },
          },
        });
        return;
      }

      if (method === "ping") {
        send({ jsonrpc: "2.0", id, result: {} });
        return;
      }

      if (method === "tools/list") {
        send({
          jsonrpc: "2.0",
          id,
          result: { tools: TOOLS },
        });
        return;
      }

      if (method === "tools/call") {
        const toolName = String(params?.name ?? "");
        const rawArgs = params?.arguments;
        const toolArgs =
          rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};

        try {
          const out = await executeTool(toolName, toolArgs);
          send({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: asBoundedText(out) }],
            },
          });
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : "Mattermost tool failed";
          send({
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: msg }],
            },
          });
        }
        return;
      }

      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    } catch (err) {
      send({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "Internal error",
        },
      });
    }
  })();
});
