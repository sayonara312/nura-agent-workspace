import fs from "node:fs";
import path from "node:path";
import { MCPClient } from "@mastra/mcp";
import type { ToolsInput } from "@mastra/core/agent";
import { z } from "zod";
import { sanitizeUntrustedContent } from "../security/prompt-guard";

export const MAX_MCP_TOOL_OUTPUT_CHARS = 12_000;
const MAX_MCP_SANITIZE_DEPTH = 6;

function sanitizeMcpValue(value: unknown, maxChars: number, depth = 0): unknown {
  if (depth > MAX_MCP_SANITIZE_DEPTH) {
    return "[TRUNCATED_DEPTH]";
  }
  if (typeof value === "string") {
    const preBounded = value.slice(0, Math.max(maxChars + 512, 2000));
    return sanitizeUntrustedContent(preBounded).sanitized.slice(0, maxChars);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeMcpValue(item, maxChars, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeMcpValue(v, maxChars, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Wraps every MCP tool boundary so untrusted external tool outputs and errors
 * always pass through `sanitizeUntrustedContent()` and stay bounded in size.
 */
export function wrapMcpToolsWithGuardrails(
  tools: ToolsInput,
  maxChars: number = MAX_MCP_TOOL_OUTPUT_CHARS,
): ToolsInput {
  const wrapped: Record<string, unknown> = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (
      tool &&
      typeof tool === "object" &&
      "execute" in tool &&
      typeof (tool as { execute?: unknown }).execute === "function"
    ) {
      const originalExecute = (tool as { execute: (...args: unknown[]) => Promise<unknown> })
        .execute;
      wrapped[name] = {
        ...tool,
        execute: async (...args: unknown[]) => {
          try {
            const raw = await originalExecute(...args);
            const sanitized = sanitizeMcpValue(raw, maxChars);
            if (typeof sanitized === "string") {
              return sanitized;
            }
            const serialized = JSON.stringify(sanitized);
            if (serialized && serialized.length > maxChars) {
              return {
                truncated: true,
                content: sanitizeUntrustedContent(serialized).sanitized.slice(0, maxChars),
              };
            }
            return sanitized;
          } catch (err) {
            const msg = err instanceof Error ? err.message : "MCP tool execution failed";
            throw new Error(sanitizeUntrustedContent(msg).sanitized.slice(0, 300));
          }
        },
      };
    } else {
      wrapped[name] = tool;
    }
  }
  return wrapped as ToolsInput;
}

const baseServerSchema = z.object({
  label: z.string(),
  platform: z.enum(["mattermost", "gitlab", "github", "notion", "custom"]),
  enabled: z.boolean().default(false),
  description: z.string().optional(),
});

const httpServerSchema = baseServerSchema.extend({
  transport: z.literal("http"),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
});

const stdioServerSchema = baseServerSchema.extend({
  transport: z.literal("stdio"),
  command: z.string(),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
});

const mcpConfigSchema = z.object({
  servers: z.record(
    z.string().regex(/^[a-z0-9_]+$/i, "Server ID must be alphanumeric/underscore"),
    z.discriminatedUnion("transport", [httpServerSchema, stdioServerSchema]),
  ),
});

export type McpServerEntry = z.infer<typeof httpServerSchema> | z.infer<typeof stdioServerSchema>;

export interface McpServerSummary {
  id: string;
  label: string;
  platform: McpServerEntry["platform"];
  transport: McpServerEntry["transport"];
  enabled: boolean;
  description?: string;
  missingEnvVars: string[];
}

const ENV_PLACEHOLDER = /\$\{([A-Z0-9_]+)\}/gi;

function interpolateEnv(value: string, missing: Set<string>): string {
  return value.replace(ENV_PLACEHOLDER, (_, varName: string) => {
    const resolved = process.env[varName];
    if (!resolved) {
      missing.add(varName);
      return "";
    }
    return resolved;
  });
}

function collectMissingEnvVars(entry: McpServerEntry): string[] {
  const missing = new Set<string>();
  if (entry.transport === "http") {
    interpolateEnv(entry.url, missing);
    for (const v of Object.values(entry.headers ?? {})) {
      interpolateEnv(v, missing);
    }
  } else {
    for (const v of Object.values(entry.env ?? {})) {
      interpolateEnv(v, missing);
    }
  }
  return Array.from(missing);
}

/**
 * Reads MCP registry config from `MCP_CONFIG_PATH` (defaults to `./mcp.servers.json`).
 * Falls back to `mcp.servers.example.json` in read-only inspection mode if absent.
 */
export function loadMcpRegistryConfig(): {
  sourcePath: string | null;
  servers: Record<string, McpServerEntry>;
} {
  const explicitPath = process.env.MCP_CONFIG_PATH;
  const localPath = path.resolve(/*turbopackIgnore: true*/ process.cwd(), explicitPath ?? "mcp.servers.json");
  const examplePath = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "mcp.servers.example.json");

  const chosen = fs.existsSync(localPath)
    ? localPath
    : fs.existsSync(examplePath)
      ? examplePath
      : null;

  if (!chosen) {
    return { sourcePath: null, servers: {} };
  }

  const raw = JSON.parse(fs.readFileSync(chosen, "utf8")) as unknown;
  const parsed = mcpConfigSchema.parse(raw);
  return { sourcePath: path.basename(chosen), servers: parsed.servers };
}

/**
 * Safe summary for UI/API inspection — never leaks tokens, headers, or secret URLs.
 */
export function listMcpServerSummaries(): {
  sourcePath: string | null;
  servers: McpServerSummary[];
} {
  const { sourcePath, servers } = loadMcpRegistryConfig();
  const summaries: McpServerSummary[] = Object.entries(servers).map(([id, entry]) => ({
    id,
    label: entry.label,
    platform: entry.platform,
    transport: entry.transport,
    enabled: entry.enabled,
    description: entry.description,
    missingEnvVars: collectMissingEnvVars(entry),
  }));

  return { sourcePath, servers: summaries };
}

/**
 * Persists an `enabled` toggle to the local `mcp.servers.json` file.
 * If only `mcp.servers.example.json` exists, it clones the template into
 * the gitignored `mcp.servers.json` first so the committed example stays clean.
 */
export function setMcpServerEnabled(
  serverId: string,
  enabled: boolean,
): McpServerSummary {
  const { servers } = loadMcpRegistryConfig();
  const target = servers[serverId];
  if (!target) {
    throw new Error(`MCP server "${serverId}" not found`);
  }

  const nextServers: Record<string, McpServerEntry> = {
    ...servers,
    [serverId]: { ...target, enabled },
  };

  const explicitPath = process.env.MCP_CONFIG_PATH;
  const writePath = path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    explicitPath ?? "mcp.servers.json",
  );

  fs.writeFileSync(
    writePath,
    JSON.stringify({ servers: nextServers }, null, 2) + "\n",
    "utf8",
  );

  return {
    id: serverId,
    label: nextServers[serverId].label,
    platform: nextServers[serverId].platform,
    transport: nextServers[serverId].transport,
    enabled: nextServers[serverId].enabled,
    description: nextServers[serverId].description,
    missingEnvVars: collectMissingEnvVars(nextServers[serverId]),
  };
}

/**
 * Creates a Mastra MCPClient containing only enabled servers whose env vars resolve.
 * Each tool returned by `listTools()` is automatically namespaced `<serverId>_<toolName>`,
 * preventing collisions across `mattermost_local_1`, `mattermost_local_2`, `gitlab_local_1`, etc.
 */
export function createActiveMcpClient(filterIds?: string[]): {
  client: MCPClient | null;
  activeIds: string[];
  skipped: Array<{ id: string; reason: string }>;
} {
  const { servers } = loadMcpRegistryConfig();
  const allowSet = filterIds ? new Set(filterIds) : null;
  const clientServers: Record<
    string,
    { url: URL; requestInit?: RequestInit } | { command: string; args: string[]; env?: Record<string, string> }
  > = {};
  const activeIds: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];

  for (const [id, entry] of Object.entries(servers)) {
    if (allowSet && !allowSet.has(id)) continue;
    if (!entry.enabled) {
      skipped.push({ id, reason: "disabled" });
      continue;
    }

    const missing = new Set<string>();

    if (entry.transport === "http") {
      const resolvedUrl = interpolateEnv(entry.url, missing);
      const resolvedHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(entry.headers ?? {})) {
        resolvedHeaders[k] = interpolateEnv(v, missing);
      }
      if (missing.size > 0) {
        skipped.push({
          id,
          reason: `missing env vars: ${Array.from(missing).join(", ")}`,
        });
        continue;
      }
      clientServers[id] = {
        url: new URL(resolvedUrl),
        requestInit:
          Object.keys(resolvedHeaders).length > 0
            ? { headers: resolvedHeaders }
            : undefined,
      };
    } else {
      const resolvedEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(entry.env ?? {})) {
        resolvedEnv[k] = interpolateEnv(v, missing);
      }
      if (missing.size > 0) {
        skipped.push({
          id,
          reason: `missing env vars: ${Array.from(missing).join(", ")}`,
        });
        continue;
      }
      clientServers[id] = {
        command: entry.command,
        args: entry.args,
        env: resolvedEnv,
      };
    }

    activeIds.push(id);
  }

  if (activeIds.length === 0) {
    return { client: null, activeIds: [], skipped };
  }

  const client = new MCPClient({
    id: `nura-mcp-${activeIds.sort().join("-")}`,
    servers: clientServers,
    timeout: 15_000,
  });

  return { client, activeIds, skipped };
}

/**
 * Discovers tools across all active MCP servers with fault isolation.
 * If one internal server is offline (e.g. VPN down), others still return cleanly.
 */
export async function discoverMcpTools(serverNames?: string[]): Promise<{
  tools: ToolsInput;
  activeIds: string[];
  skipped: Array<{ id: string; reason: string }>;
  errors: Record<string, string>;
}> {
  const { client, activeIds, skipped } = createActiveMcpClient(serverNames);
  if (!client) {
    return { tools: {}, activeIds: [], skipped, errors: {} };
  }

  try {
    const rawTools = (await client.listTools()) as ToolsInput;
    const tools = wrapMcpToolsWithGuardrails(rawTools);
    return { tools, activeIds, skipped, errors: {} };
  } catch (err) {
    return {
      tools: {},
      activeIds,
      skipped,
      errors: {
        discovery: err instanceof Error ? err.message : "MCP discovery failed",
      },
    };
  }
}
