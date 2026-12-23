import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MCPClient } from "@mastra/mcp";
import type { ToolsInput } from "@mastra/core/agent";
import { z } from "zod";
import { sanitizeUntrustedContent } from "../security/prompt-guard";
import type { McpPlatform } from "./catalog";
import { validateProviderBaseUrl } from "../models/ssrf-guard";
import {
  REDACTED_SECRET_PLACEHOLDER,
  redactMcpArgs,
  redactMcpRecord,
  redactMcpUrl,
  restoreRedactedArgs,
  restoreRedactedRecord,
  restoreRedactedUrl,
  McpRedactedValueError,
} from "./secret-redaction";

export { REDACTED_SECRET_PLACEHOLDER };

export const MAX_MCP_TOOL_OUTPUT_CHARS = 12_000;
const MAX_MCP_SANITIZE_DEPTH = 6;

export const MCP_PLATFORMS = [
  "mattermost",
  "gitlab",
  "github",
  "notion",
  "slack",
  "linear",
  "jira",
  "postgres",
  "custom",
] as const satisfies readonly McpPlatform[];

export type McpToolRisk = "read" | "write" | "delete";

export interface McpToolPolicy {
  enabled?: boolean;
  requireApproval?: boolean;
}

export type McpHealthStatus = "healthy" | "degraded" | "unhealthy" | "unknown";

export interface McpServerHealth {
  status: McpHealthStatus;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  totalCalls: number;
  errorCalls: number;
  errorRate: number;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface McpDiscoveredTool {
  namespacedName: string;
  serverId: string;
  toolName: string;
  description: string;
  risk: McpToolRisk;
  enabled: boolean;
  requireApproval: boolean;
}

interface HealthAccumulator {
  totalCalls: number;
  errorCalls: number;
  latencySumMs: number;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  lastProbeOk: boolean | null;
}

const healthMetrics = new Map<string, HealthAccumulator>();

function getOrCreateHealth(serverId: string): HealthAccumulator {
  let acc = healthMetrics.get(serverId);
  if (!acc) {
    acc = {
      totalCalls: 0,
      errorCalls: 0,
      latencySumMs: 0,
      lastLatencyMs: null,
      lastCheckedAt: null,
      lastError: null,
      lastProbeOk: null,
    };
    healthMetrics.set(serverId, acc);
  }
  return acc;
}

export function getMcpServerHealth(serverId: string): McpServerHealth {
  const acc = healthMetrics.get(serverId);
  if (!acc || (acc.totalCalls === 0 && acc.lastProbeOk === null)) {
    return {
      status: "unknown",
      lastLatencyMs: null,
      avgLatencyMs: null,
      totalCalls: 0,
      errorCalls: 0,
      errorRate: 0,
      lastCheckedAt: null,
      lastError: null,
    };
  }

  const errorRate = acc.totalCalls > 0 ? acc.errorCalls / acc.totalCalls : 0;
  let status: McpHealthStatus = "healthy";
  if (acc.lastProbeOk === false || (acc.totalCalls > 0 && errorRate >= 0.5)) {
    status = "unhealthy";
  } else if (
    errorRate >= 0.1 ||
    (acc.lastLatencyMs !== null && acc.lastLatencyMs > 5_000)
  ) {
    status = "degraded";
  }

  return {
    status,
    lastLatencyMs: acc.lastLatencyMs,
    avgLatencyMs:
      acc.totalCalls > 0 ? Math.round(acc.latencySumMs / acc.totalCalls) : null,
    totalCalls: acc.totalCalls,
    errorCalls: acc.errorCalls,
    errorRate: Number(errorRate.toFixed(4)),
    lastCheckedAt: acc.lastCheckedAt,
    lastError: acc.lastError,
  };
}

function recordServerProbe(
  serverId: string,
  ok: boolean,
  latencyMs: number,
  error?: string | null,
): void {
  const acc = getOrCreateHealth(serverId);
  acc.lastProbeOk = ok;
  acc.lastLatencyMs = Math.max(0, Math.round(latencyMs));
  acc.lastCheckedAt = new Date().toISOString();
  acc.lastError = ok
    ? null
    : error
      ? sanitizeUntrustedContent(error).sanitized.slice(0, 300)
      : "Probe failed";
}

function recordServerCall(
  serverId: string,
  isError: boolean,
  latencyMs: number,
  error?: string | null,
): void {
  const acc = getOrCreateHealth(serverId);
  const rounded = Math.max(0, Math.round(latencyMs));
  acc.totalCalls += 1;
  acc.latencySumMs += rounded;
  acc.lastLatencyMs = rounded;
  acc.lastCheckedAt = new Date().toISOString();
  if (isError) {
    acc.errorCalls += 1;
    acc.lastError = error
      ? sanitizeUntrustedContent(error).sanitized.slice(0, 300)
      : "Tool returned error";
  } else {
    acc.lastProbeOk = true;
    acc.lastError = null;
  }
}

export function resetMcpHealthMetrics(): void {
  healthMetrics.clear();
}

const DELETE_RISK_RE =
  /\b(delete|remove|drop|destroy|purge|truncate|revoke|wipe|erase|terminate|kill|rm|del)\b|_(delete|remove|drop|destroy|purge|truncate|revoke)\b/i;

const WRITE_RISK_RE =
  /\b(create|update|edit|write|post|send|put|patch|approve|reject|close|reopen|assign|unassign|comment|reply|insert|upsert|modify|set|toggle|trigger|execute|run|deploy|push|commit|upload|add|move|rename|label|tag|invite|archive|unarchive|publish)\b|_(create|update|edit|write|post|send|put|patch|approve|close|assign|comment|insert|upsert|set|trigger|execute|run|add|move|rename)\b/i;

const MERGE_VERB_RE = /\bmerge\b(?!\s+requests?\b)/i;

/**
 * Classifies an MCP tool into `read` | `write` | `delete` risk tier using
 * tool name and description heuristics.
 */
export function classifyToolRisk(
  toolName: string,
  description?: string,
): McpToolRisk {
  const haystack = `${toolName.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ")} ${description ?? ""}`;
  if (DELETE_RISK_RE.test(haystack) || DELETE_RISK_RE.test(toolName)) {
    return "delete";
  }
  if (
    WRITE_RISK_RE.test(haystack) ||
    WRITE_RISK_RE.test(toolName) ||
    MERGE_VERB_RE.test(haystack)
  ) {
    return "write";
  }
  return "read";
}

/**
 * Validates HTTP MCP endpoint URLs against SSRF / unsafe schemes.
 * Blocks non-http(s) protocols (`file:`, `ftp:`, `data:`, `javascript:`, `gopher:`)
 * and cloud metadata / link-local endpoints (`169.254.169.254`, `metadata.google.internal`, `fe80::*`).
 * Allows pure `${ENV_VAR}` placeholders before runtime interpolation.
 */
export function validateMcpHttpUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("MCP HTTP URL is required");
  }
  // Defer full URL validation if the entire host/URL is an env placeholder.
  if (/^\$\{[A-Z0-9_]+\}$/i.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    const safeSample = sanitizeUntrustedContent(trimmed.split("?")[0] ?? "")
      .sanitized.slice(0, 80);
    throw new Error(`Invalid MCP HTTP URL: ${safeSample}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported MCP URL scheme "${parsed.protocol}". Only http: and https: are allowed.`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error(
      "Blocked MCP HTTP URL: embedded credentials are not allowed in URLs.",
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new Error("MCP HTTP URL must include a hostname");
  }

  const checked = validateProviderBaseUrl(trimmed, { allowLocal: true });
  if (!checked.ok) {
    if (checked.reason === "ssrf_blocked") {
      throw new Error(
        `Blocked MCP HTTP URL host "${host}" (SSRF metadata/link-local guard).`,
      );
    }
    throw new Error(`Invalid MCP HTTP URL: ${checked.error}`);
  }

  return parsed;
}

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

function detectJsonRpcError(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.isError === true) {
    if (Array.isArray(rec.content)) {
      const firstText = rec.content.find(
        (c): c is { text: string } =>
          Boolean(c) &&
          typeof c === "object" &&
          typeof (c as { text?: unknown }).text === "string",
      );
      if (firstText) return firstText.text;
    }
    return typeof rec.message === "string" ? rec.message : "MCP tool returned isError=true";
  }
  if (rec.error && typeof rec.error === "object") {
    const errObj = rec.error as Record<string, unknown>;
    return typeof errObj.message === "string" ? errObj.message : "MCP JSON-RPC error";
  }
  return null;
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

export const mcpToolPolicySchema = z.object({
  enabled: z.boolean().optional(),
  requireApproval: z.boolean().optional(),
});

const serverIdSchema = z
  .string()
  .min(1, "Server ID is required")
  .max(64, "Server ID must be at most 64 characters")
  .regex(/^[a-z0-9_]+$/i, "Server ID must be alphanumeric/underscore");

export const MCP_SERVER_SOURCES = ["catalog", "manual", "import"] as const;
export type McpServerSource = (typeof MCP_SERVER_SOURCES)[number];

const mcpVersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._+-]+$/, "Version must be alphanumeric (e.g. 1.2.3)");

const mcpChecksumSchema = z
  .string()
  .regex(/^sha256:[a-f0-9]{64}$/i, "Checksum must be sha256:<64 hex chars>");

const UNSAFE_STDIO_COMMAND_RE = /[;&|`$<>\0\r\n]/;

const baseServerSchema = z.object({
  label: z.string().min(1).max(120),
  platform: z.enum(MCP_PLATFORMS),
  enabled: z.boolean().default(false),
  description: z.string().max(400).optional(),
  toolPolicies: z.record(z.string().min(1).max(128), mcpToolPolicySchema).optional(),
  /** Provenance / pinning metadata (ASI04 supply-chain tracking). */
  source: z.enum(MCP_SERVER_SOURCES).optional(),
  version: mcpVersionSchema.optional(),
  checksum: mcpChecksumSchema.optional(),
});

export const httpServerSchema = baseServerSchema.extend({
  transport: z.literal("http"),
  url: z
    .string()
    .min(1)
    .max(2048)
    .refine(
      (val) => {
        try {
          validateMcpHttpUrl(val);
          return true;
        } catch {
          return false;
        }
      },
      { message: "Invalid or blocked MCP HTTP URL" },
    ),
  headers: z.record(z.string().min(1).max(128), z.string().max(2048)).optional(),
});

export const stdioServerSchema = baseServerSchema.extend({
  transport: z.literal("stdio"),
  command: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .refine((val) => !UNSAFE_STDIO_COMMAND_RE.test(val), {
      message: "STDIO command must not contain shell control characters",
    }),
  args: z
    .array(
      z.string().max(512).refine((val) => !val.includes("\0"), {
        message: "STDIO args must not contain null bytes",
      }),
    )
    .max(64)
    .default([]),
  env: z.record(z.string().min(1).max(128), z.string().max(2048)).optional(),
});

export const mcpServerEntrySchema = z.discriminatedUnion("transport", [
  httpServerSchema,
  stdioServerSchema,
]);

export const mcpConfigSchema = z.object({
  servers: z.record(serverIdSchema, mcpServerEntrySchema),
});

export type McpServerEntry = z.infer<typeof mcpServerEntrySchema>;

export interface McpServerSummary {
  id: string;
  label: string;
  platform: McpServerEntry["platform"];
  transport: McpServerEntry["transport"];
  enabled: boolean;
  description?: string;
  source?: McpServerSource;
  version?: string;
  checksum?: string;
  missingEnvVars: string[];
  toolPolicies: Record<string, McpToolPolicy>;
  health: McpServerHealth;
  /** Redacted connection target for edit forms (never leaks raw secrets). */
  url?: string;
  command?: string;
  args?: string[];
  headerKeys?: string[];
  envKeys?: string[];
}

const ENV_PLACEHOLDER = /\$\{([A-Z0-9_]+)\}/gi;

/** Env name prefixes that `${VAR}` in an MCP definition may read by default. */
const MCP_ENV_PREFIXES = [
  "MCP_",
  "MM_",
  "MATTERMOST_",
  "GITLAB_",
  "GITHUB_",
  "NOTION_",
  "SLACK_",
  "LINEAR_",
  "JIRA_",
  "POSTGRES_",
];
/** App-internal names inside those prefixes; need an explicit allowlist entry. */
const MCP_ENV_DENIED = new Set([
  "MCP_CONFIG_PATH",
  "MCP_ENV_ALLOWLIST",
  "MATTERMOST_WEBHOOK_TOKENS",
  "MATTERMOST_INFRA_TEAMS",
  "MATTERMOST_PRODUCT_TEAMS",
]);

function isMcpEnvAllowed(varName: string): boolean {
  const name = varName.toUpperCase();
  const extra = (process.env.MCP_ENV_ALLOWLIST ?? "")
    .split(",")
    .map((v) => v.trim().toUpperCase());
  if (extra.includes(name)) return true;
  if (MCP_ENV_DENIED.has(name)) return false;
  return MCP_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Same wording for unset and disallowed names, so neither reveals the other. */
function missingEnvMessage(missing: Iterable<string>): string {
  return `Missing env vars: ${Array.from(missing).join(", ")} (unset, or not permitted: see MCP_ENV_ALLOWLIST)`;
}

function interpolateEnv(value: string, missing: Set<string>): string {
  return value.replace(ENV_PLACEHOLDER, (_, varName: string) => {
    const resolved = isMcpEnvAllowed(varName) ? process.env[varName] : undefined;
    if (!resolved) {
      missing.add(varName);
      return "";
    }
    return resolved;
  });
}

/**
 * Scheme + host + port of a configured (not yet interpolated) URL. A URL that
 * does not parse, such as a lone `${VAR}`, is its own origin.
 */
export function mcpUrlOrigin(url: string): string {
  const trimmed = url.trim();
  let origin: string;
  try {
    origin = new URL(trimmed).origin;
  } catch {
    return trimmed;
  }
  if (!origin.includes("${")) return origin;
  // `new URL` lowercases the host, but env names are case-sensitive.
  return /^[a-z]+:[\\/]*[^\\/?#]*/i.exec(trimmed)?.[0] ?? trimmed;
}

/** Which env values an HTTP entry hands over, and to which origin. */
export function listMcpEnvTargets(
  entry: McpServerEntry,
): Array<{ origin: string; variable: string }> {
  if (entry.transport !== "http") return [];
  const origin = mcpUrlOrigin(entry.url);
  const variables = new Set(
    [entry.url, ...Object.values(entry.headers ?? {})].flatMap((value) =>
      Array.from(value.matchAll(ENV_PLACEHOLDER), (match) => match[1]),
    ),
  );
  return Array.from(variables, (variable) => ({ origin, variable }));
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

function resolveMcpConfigWritePath(): string {
  const explicitPath = process.env.MCP_CONFIG_PATH;
  return path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    explicitPath ?? "mcp.servers.json",
  );
}

function writeMcpRegistryFile(servers: Record<string, McpServerEntry>): void {
  const writePath = resolveMcpConfigWritePath();
  const dir = path.dirname(writePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(
    writePath,
    JSON.stringify({ servers }, null, 2) + "\n",
    "utf8",
  );
}

function toServerSummary(id: string, entry: McpServerEntry): McpServerSummary {
  const base: McpServerSummary = {
    id,
    label: entry.label,
    platform: entry.platform,
    transport: entry.transport,
    enabled: entry.enabled,
    description: entry.description,
    source: entry.source,
    version: entry.version,
    checksum: entry.checksum,
    missingEnvVars: collectMissingEnvVars(entry),
    toolPolicies: entry.toolPolicies ?? {},
    health: getMcpServerHealth(id),
  };

  if (entry.transport === "http") {
    return {
      ...base,
      url: redactMcpUrl(entry.url),
      headerKeys: Object.keys(entry.headers ?? {}),
    };
  }

  return {
    ...base,
    command: entry.command,
    args: redactMcpArgs(entry.args),
    envKeys: Object.keys(entry.env ?? {}),
  };
}

/**
 * Reads MCP registry config from `MCP_CONFIG_PATH` (defaults to `./mcp.servers.json`).
 * Returns an empty registry when no local config file exists — never falls back
 * to template files so blueprint servers never appear as real connections.
 */
export function loadMcpRegistryConfig(): {
  sourcePath: string | null;
  servers: Record<string, McpServerEntry>;
} {
  const localPath = resolveMcpConfigWritePath();

  if (!fs.existsSync(localPath)) {
    return { sourcePath: null, servers: {} };
  }

  const raw = JSON.parse(fs.readFileSync(localPath, "utf8")) as unknown;
  const parsed = mcpConfigSchema.parse(raw);
  return { sourcePath: path.basename(localPath), servers: parsed.servers };
}

/**
 * Safe summary for UI/API inspection — never leaks tokens, headers, or secret env values.
 */
export function listMcpServerSummaries(): {
  sourcePath: string | null;
  servers: McpServerSummary[];
} {
  const { sourcePath, servers } = loadMcpRegistryConfig();
  const summaries: McpServerSummary[] = Object.entries(servers).map(([id, entry]) =>
    toServerSummary(id, entry),
  );

  return { sourcePath, servers: summaries };
}

/** Never persist the placeholder as if it were a real value. */
function assertNoRedactedValues(serverId: string, entry: McpServerEntry): void {
  const values =
    entry.transport === "http"
      ? [entry.url, ...Object.values(entry.headers ?? {})]
      : [entry.command, ...entry.args, ...Object.values(entry.env ?? {})];
  if (values.some((value) => value.includes(REDACTED_SECRET_PLACEHOLDER))) {
    throw new McpRedactedValueError(`server "${serverId}"`);
  }
}

/**
 * Creates a new MCP server entry in the local registry file.
 */
export function createMcpServer(
  serverId: string,
  entry: McpServerEntry,
): McpServerSummary {
  const validId = serverIdSchema.parse(serverId);
  const parsedEntry = mcpServerEntrySchema.parse(entry);
  const validEntry: McpServerEntry = {
    ...parsedEntry,
    source: parsedEntry.source ?? "manual",
  };
  if (validEntry.transport === "http") {
    validateMcpHttpUrl(validEntry.url);
  }
  assertNoRedactedValues(validId, validEntry);

  const { servers } = loadMcpRegistryConfig();
  if (servers[validId]) {
    throw new Error(`MCP server "${validId}" already exists`);
  }

  const nextServers: Record<string, McpServerEntry> = {
    ...servers,
    [validId]: validEntry,
  };
  writeMcpRegistryFile(nextServers);
  return toServerSummary(validId, validEntry);
}

export interface UpdateMcpServerPatch {
  label?: string;
  platform?: McpServerEntry["platform"];
  enabled?: boolean;
  description?: string;
  source?: McpServerSource;
  version?: string;
  checksum?: string;
  transport?: "http" | "stdio";
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  toolPolicies?: Record<string, McpToolPolicy>;
}

/**
 * Headers stored for `prev` that may follow the server to `nextUrl`. They are
 * credentials for one origin, so none survive a move to another.
 */
function reusableHeaders(
  prev: McpServerEntry | undefined,
  nextUrl: string,
): Record<string, string> {
  if (prev?.transport !== "http") return {};
  return mcpUrlOrigin(prev.url) === mcpUrlOrigin(nextUrl) ? (prev.headers ?? {}) : {};
}

/**
 * The entry that `updateMcpServer()` would write. Preserves existing secrets when
 * callers pass `REDACTED_SECRET_PLACEHOLDER` (`__REDACTED__`) in `url`, `args`,
 * `headers` or `env`, and rejects a placeholder that matches no stored value.
 * A URL on a new origin needs `headers` sent again.
 */
export function previewMcpServerUpdate(
  serverId: string,
  patch: UpdateMcpServerPatch,
): McpServerEntry {
  const { servers } = loadMcpRegistryConfig();
  const current = servers[serverId];
  if (!current) {
    throw new Error(`MCP server "${serverId}" not found`);
  }

  const targetTransport = patch.transport ?? current.transport;
  let merged: McpServerEntry;

  if (targetTransport === "http") {
    const prevUrl = current.transport === "http" ? current.url : undefined;
    const nextUrl =
      patch.url !== undefined
        ? restoreRedactedUrl(patch.url, prevUrl)
        : (prevUrl ?? "");
    validateMcpHttpUrl(nextUrl);

    const prevHeaders = reusableHeaders(current, nextUrl);
    const losesHeaders =
      current.transport === "http" &&
      Object.keys(current.headers ?? {}).length > Object.keys(prevHeaders).length;
    if (losesHeaders && patch.headers === undefined) {
      throw new McpRedactedValueError(
        "headers",
        "The URL now points to a different origin, so the stored headers are not sent there. Enter the header values again, or send an empty object to drop them.",
      );
    }
    const nextHeaders = patch.headers
      ? restoreRedactedRecord(patch.headers, prevHeaders, "headers")
      : { ...prevHeaders };

    merged = httpServerSchema.parse({
      label: patch.label ?? current.label,
      platform: patch.platform ?? current.platform,
      enabled: patch.enabled ?? current.enabled,
      description: patch.description ?? current.description,
      source: patch.source ?? current.source,
      version: patch.version ?? current.version,
      checksum: patch.checksum ?? current.checksum,
      toolPolicies: patch.toolPolicies ?? current.toolPolicies,
      transport: "http",
      url: nextUrl,
      headers: Object.keys(nextHeaders).length > 0 ? nextHeaders : undefined,
    });
  } else {
    const prevEnv = current.transport === "stdio" ? (current.env ?? {}) : {};
    const nextEnv = patch.env
      ? restoreRedactedRecord(patch.env, prevEnv, "env")
      : { ...prevEnv };
    const prevArgs = current.transport === "stdio" ? current.args : [];

    merged = stdioServerSchema.parse({
      label: patch.label ?? current.label,
      platform: patch.platform ?? current.platform,
      enabled: patch.enabled ?? current.enabled,
      description: patch.description ?? current.description,
      source: patch.source ?? current.source,
      version: patch.version ?? current.version,
      checksum: patch.checksum ?? current.checksum,
      toolPolicies: patch.toolPolicies ?? current.toolPolicies,
      transport: "stdio",
      command:
        patch.command ?? (current.transport === "stdio" ? current.command : ""),
      args: patch.args ? restoreRedactedArgs(patch.args, prevArgs) : prevArgs,
      env: Object.keys(nextEnv).length > 0 ? nextEnv : undefined,
    });
  }
  assertNoRedactedValues(serverId, merged);
  return merged;
}

/** Applies `patch` (see `previewMcpServerUpdate()`) to the local registry file. */
export function updateMcpServer(
  serverId: string,
  patch: UpdateMcpServerPatch,
): McpServerSummary {
  const merged = previewMcpServerUpdate(serverId, patch);
  const { servers } = loadMcpRegistryConfig();
  writeMcpRegistryFile({ ...servers, [serverId]: merged });
  return toServerSummary(serverId, merged);
}

/**
 * Persists an `enabled` toggle to the configured `MCP_CONFIG_PATH` / `mcp.servers.json` file.
 */
export function setMcpServerEnabled(
  serverId: string,
  enabled: boolean,
): McpServerSummary {
  return updateMcpServer(serverId, { enabled });
}

/**
 * Deletes an MCP server entry from the local registry file.
 */
export function deleteMcpServer(serverId: string): { id: string; deleted: true } {
  const { servers } = loadMcpRegistryConfig();
  if (!servers[serverId]) {
    throw new Error(`MCP server "${serverId}" not found`);
  }
  const nextServers: Record<string, McpServerEntry> = {};
  for (const [id, entry] of Object.entries(servers)) {
    if (id !== serverId) nextServers[id] = entry;
  }
  writeMcpRegistryFile(nextServers);
  healthMetrics.delete(serverId);
  return { id: serverId, deleted: true };
}

/**
 * Sets a per-tool policy (`enabled`, `requireApproval`) for a server.
 */
export function setMcpToolPolicy(
  serverId: string,
  toolName: string,
  policy: McpToolPolicy,
): McpServerSummary {
  const { servers } = loadMcpRegistryConfig();
  const current = servers[serverId];
  if (!current) {
    throw new Error(`MCP server "${serverId}" not found`);
  }

  const cleanTool = toolName.trim();
  if (!cleanTool) {
    throw new Error("toolName is required");
  }
  const validPolicy = mcpToolPolicySchema.parse(policy);
  const nextPolicies: Record<string, McpToolPolicy> = {
    ...(current.toolPolicies ?? {}),
    [cleanTool]: {
      ...(current.toolPolicies?.[cleanTool] ?? {}),
      ...validPolicy,
    },
  };

  return updateMcpServer(serverId, { toolPolicies: nextPolicies });
}

/**
 * Exports the MCP registry configuration with literal secrets replaced by
 * `__REDACTED__` while preserving `${ENV_VAR}` placeholder references.
 */
export function exportRedactedMcpConfig(): {
  servers: Record<string, McpServerEntry>;
} {
  const { servers } = loadMcpRegistryConfig();
  const out: Record<string, McpServerEntry> = {};

  for (const [id, entry] of Object.entries(servers)) {
    if (entry.transport === "http") {
      out[id] = {
        ...entry,
        url: redactMcpUrl(entry.url),
        headers: redactMcpRecord(entry.headers),
      };
    } else {
      out[id] = {
        ...entry,
        args: redactMcpArgs(entry.args),
        env: redactMcpRecord(entry.env),
      };
    }
  }

  return { servers: out };
}

/**
 * Imports MCP server definitions into the local registry.
 * Preserves existing secrets whenever an imported url/args/header/env value
 * carries `REDACTED_SECRET_PLACEHOLDER` (`__REDACTED__`); nothing is written
 * when one of them matches no stored value.
 */
export function importMcpConfig(
  input: unknown,
  options?: { merge?: boolean },
): {
  importedCount: number;
  servers: McpServerSummary[];
} {
  const parsed = mcpConfigSchema.parse(input);
  const { servers: existing } = loadMcpRegistryConfig();
  const merge = options?.merge ?? true;

  const nextServers: Record<string, McpServerEntry> = merge
    ? { ...existing }
    : {};

  for (const [id, entry] of Object.entries(parsed.servers)) {
    const prev = existing[id];
    let next: McpServerEntry;
    if (entry.transport === "http") {
      const url = restoreRedactedUrl(
        entry.url,
        prev?.transport === "http" ? prev.url : undefined,
      );
      validateMcpHttpUrl(url);
      const headers = restoreRedactedRecord(
        entry.headers ?? {},
        reusableHeaders(prev, url),
        "headers",
      );
      next = {
        ...entry,
        source: entry.source ?? "import",
        url,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
      };
    } else {
      const prevEnv = prev?.transport === "stdio" ? (prev.env ?? {}) : {};
      const env = restoreRedactedRecord(entry.env ?? {}, prevEnv, "env");
      next = {
        ...entry,
        source: entry.source ?? "import",
        args: restoreRedactedArgs(entry.args, prev?.transport === "stdio" ? prev.args : []),
        env: Object.keys(env).length > 0 ? env : undefined,
      };
    }
    assertNoRedactedValues(id, next);
    nextServers[id] = next;
  }

  writeMcpRegistryFile(nextServers);
  return {
    importedCount: Object.keys(parsed.servers).length,
    servers: Object.entries(nextServers).map(([id, entry]) =>
      toServerSummary(id, entry),
    ),
  };
}

function buildClientServerConfig(
  entry: McpServerEntry,
):
  | {
      config:
        | { url: URL; requestInit?: RequestInit }
        | { command: string; args: string[]; env?: Record<string, string> };
      missing: string[];
    } {
  const missing = new Set<string>();
  if (entry.transport === "http") {
    const resolvedUrl = interpolateEnv(entry.url, missing);
    const resolvedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(entry.headers ?? {})) {
      resolvedHeaders[k] = interpolateEnv(v, missing);
    }
    if (missing.size > 0) {
      return {
        config: { url: new URL("http://localhost") },
        missing: Array.from(missing),
      };
    }
    const validatedUrl = validateMcpHttpUrl(resolvedUrl);
    if (!validatedUrl) {
      throw new Error("MCP HTTP URL could not be resolved");
    }
    return {
      config: {
        url: validatedUrl,
        requestInit:
          Object.keys(resolvedHeaders).length > 0
            ? { headers: resolvedHeaders }
            : undefined,
      },
      missing: [],
    };
  }

  const resolvedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(entry.env ?? {})) {
    resolvedEnv[k] = interpolateEnv(v, missing);
  }
  return {
    config: {
      command: entry.command,
      args: entry.args,
      env: resolvedEnv,
    },
    missing: Array.from(missing),
  };
}

/**
 * Dry-run probe for a draft MCP server configuration without writing to disk.
 */
export async function probeMcpServerDraft(
  entry: McpServerEntry,
  serverId = "draft_probe",
): Promise<{
  ok: boolean;
  latencyMs: number;
  missingEnvVars: string[];
  tools: Array<{ name: string; description: string; risk: McpToolRisk }>;
  error?: string;
}> {
  const start = Date.now();
  let parsed: McpServerEntry;
  try {
    parsed = mcpServerEntrySchema.parse(entry);
    if (parsed.transport === "http") {
      validateMcpHttpUrl(parsed.url);
    }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      missingEnvVars: [],
      tools: [],
      error: err instanceof Error ? err.message : "Invalid server configuration",
    };
  }

  const built = buildClientServerConfig(parsed);
  if (built.missing.length > 0) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      missingEnvVars: built.missing,
      tools: [],
      error: missingEnvMessage(built.missing),
    };
  }

  const probeId = serverIdSchema.safeParse(serverId).success
    ? serverId
    : "draft_probe";
  const client = new MCPClient({
    id: `nura-probe-${probeId}-${Date.now()}`,
    servers: { [probeId]: built.config },
    timeout: 10_000,
  });

  try {
    const rawTools = (await client.listTools()) as Record<
      string,
      { description?: string }
    >;
    const prefix = `${probeId}_`;
    const tools = Object.entries(rawTools).map(([fullName, t]) => {
      const name = fullName.startsWith(prefix)
        ? fullName.slice(prefix.length)
        : fullName;
      const description =
        typeof t?.description === "string" ? t.description : "";
      return {
        name,
        description,
        risk: classifyToolRisk(name, description),
      };
    });
    return {
      ok: true,
      latencyMs: Date.now() - start,
      missingEnvVars: [],
      tools,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Draft probe failed";
    return {
      ok: false,
      latencyMs: Date.now() - start,
      missingEnvVars: [],
      tools: [],
      error: sanitizeUntrustedContent(msg).sanitized.slice(0, 300),
    };
  } finally {
    try {
      await client.disconnect();
    } catch {
      // Ignore disconnect cleanup error after probe.
    }
  }
}

/**
 * Creates a Mastra MCPClient containing only enabled servers whose env vars resolve.
 * Each tool returned by `listTools()` is automatically namespaced `<serverId>_<toolName>`,
 * preventing collisions across multiple instances of the same platform.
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
    | { url: URL; requestInit?: RequestInit }
    | { command: string; args: string[]; env?: Record<string, string> }
  > = {};
  const activeIds: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];

  for (const [id, entry] of Object.entries(servers)) {
    if (allowSet && !allowSet.has(id)) continue;
    if (!entry.enabled) {
      skipped.push({ id, reason: "disabled" });
      continue;
    }

    try {
      const built = buildClientServerConfig(entry);
      if (built.missing.length > 0) {
        skipped.push({
          id,
          reason: missingEnvMessage(built.missing),
        });
        continue;
      }
      clientServers[id] = built.config;
      activeIds.push(id);
    } catch (err) {
      skipped.push({
        id,
        reason: err instanceof Error ? err.message : "invalid server config",
      });
    }
  }

  if (activeIds.length === 0) {
    return { client: null, activeIds: [], skipped };
  }

  // Unique per call: MCPClient shares instances by id, and closing one run's
  // client must not disconnect another's.
  const client = new MCPClient({
    id: `nura-mcp-${activeIds.sort().join("-")}-${randomUUID()}`,
    servers: clientServers,
    timeout: 15_000,
  });

  return { client, activeIds, skipped };
}

function matchToolToServer(
  namespacedName: string,
  serverIds: string[],
): { serverId: string; toolName: string } | null {
  // Longest serverId prefix wins to avoid ambiguity when IDs share prefixes.
  const sorted = [...serverIds].sort((a, b) => b.length - a.length);
  for (const sid of sorted) {
    const prefix = `${sid}_`;
    if (namespacedName.startsWith(prefix)) {
      return { serverId: sid, toolName: namespacedName.slice(prefix.length) };
    }
  }
  return null;
}

/**
 * Discovers tools across all active MCP servers with fault isolation.
 * `tools` (what agents get) leaves out tools disabled or approval-gated by
 * `toolPolicies` (`toolDetails` lists them all) and is wrapped with
 * `wrapMcpToolsWithGuardrails()`. The caller must `close()` when done, which
 * ends the MCP connections and STDIO processes.
 */
export async function discoverMcpTools(serverNames?: string[]): Promise<{
  tools: ToolsInput;
  toolDetails: McpDiscoveredTool[];
  activeIds: string[];
  skipped: Array<{ id: string; reason: string }>;
  errors: Record<string, string>;
  close: () => Promise<void>;
}> {
  const { servers } = loadMcpRegistryConfig();
  const { client, activeIds, skipped } = createActiveMcpClient(serverNames);
  const close = async () => {
    try {
      await client?.disconnect();
    } catch {
      // Ignore cleanup error: the run or probe already has its result.
    }
  };
  if (!client) {
    return { tools: {}, toolDetails: [], activeIds: [], skipped, errors: {}, close };
  }

  const start = Date.now();
  try {
    const rawTools = (await client.listTools()) as ToolsInput;
    const latencyMs = Date.now() - start;
    const filteredRaw: Record<string, unknown> = {};
    const toolDetails: McpDiscoveredTool[] = [];

    for (const [fullName, tool] of Object.entries(rawTools)) {
      const matched = matchToolToServer(fullName, activeIds);
      const serverId = matched?.serverId ?? activeIds[0] ?? "unknown";
      const toolName = matched?.toolName ?? fullName;
      const policy = servers[serverId]?.toolPolicies?.[toolName];
      const enabled = policy?.enabled !== false;
      const description =
        tool &&
        typeof tool === "object" &&
        "description" in tool &&
        typeof (tool as { description?: unknown }).description === "string"
          ? (tool as { description: string }).description
          : "";
      const risk = classifyToolRisk(toolName, description);
      const requireApproval = policy?.requireApproval ?? risk === "delete";

      toolDetails.push({
        namespacedName: fullName,
        serverId,
        toolName,
        description,
        risk,
        enabled,
        requireApproval,
      });

      // No approval flow exists, so agents never receive a gated tool.
      if (enabled && !requireApproval) {
        filteredRaw[fullName] = tool;
      }
    }

    for (const id of activeIds) {
      recordServerProbe(id, true, latencyMs);
    }

    const tools = wrapMcpToolsWithGuardrails(filteredRaw as ToolsInput);
    return { tools, toolDetails, activeIds, skipped, errors: {}, close };
  } catch (err) {
    await close();
    const latencyMs = Date.now() - start;
    const msg = sanitizeUntrustedContent(
      err instanceof Error ? err.message : "MCP discovery failed",
    ).sanitized.slice(0, 300);
    for (const id of activeIds) {
      recordServerProbe(id, false, latencyMs, msg);
    }
    return {
      tools: {},
      toolDetails: [],
      activeIds,
      skipped,
      errors: {
        discovery: msg,
      },
      close,
    };
  }
}

/**
 * Invokes a single MCP tool safely for the Tool Playground.
 * Enforces `toolPolicies` enablement, wraps output through
 * `sanitizeUntrustedContent()`, and tracks health/latency/JSON-RPC `isError` rate.
 */
export async function invokeMcpToolSafe(
  serverId: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{
  ok: boolean;
  isError: boolean;
  latencyMs: number;
  risk: McpToolRisk;
  output?: unknown;
  error?: string;
  health: McpServerHealth;
}> {
  const { servers } = loadMcpRegistryConfig();
  const entry = servers[serverId];
  if (!entry) {
    throw new Error(`MCP server "${serverId}" not found`);
  }

  const refuse = (error: string, risk = classifyToolRisk(toolName), latencyMs = 0) => ({
    ok: false,
    isError: true,
    latencyMs,
    risk,
    error,
    health: getMcpServerHealth(serverId),
  });

  if (entry.toolPolicies?.[toolName]?.enabled === false) {
    return refuse(`Tool "${toolName}" is disabled by server policy`);
  }
  if (entry.enabled === false) {
    return refuse(`MCP server "${serverId}" is disabled`);
  }

  const built = buildClientServerConfig(entry);
  if (built.missing.length > 0) {
    const msg = missingEnvMessage(built.missing);
    recordServerCall(serverId, true, 0, msg);
    return {
      ok: false,
      isError: true,
      latencyMs: 0,
      risk: classifyToolRisk(toolName),
      error: msg,
      health: getMcpServerHealth(serverId),
    };
  }

  const client = new MCPClient({
    id: `nura-play-${serverId}-${Date.now()}`,
    servers: { [serverId]: built.config },
    timeout: 15_000,
  });

  const start = Date.now();
  try {
    const rawTools = (await client.listTools()) as Record<
      string,
      {
        description?: string;
        execute?: (input: Record<string, unknown>) => Promise<unknown>;
      }
    >;
    const prefix = `${serverId}_`;
    const namespaced = `${prefix}${toolName}`;
    const tool = rawTools[namespaced] ?? rawTools[toolName];
    // Callers may pass the namespaced name; policies are keyed by the bare one.
    const bareName =
      !rawTools[namespaced] && toolName.startsWith(prefix)
        ? toolName.slice(prefix.length)
        : toolName;
    if (!tool || typeof tool.execute !== "function") {
      const latencyMs = Date.now() - start;
      const msg = `Tool "${toolName}" not found on server "${serverId}"`;
      recordServerCall(serverId, true, latencyMs, msg);
      return {
        ok: false,
        isError: true,
        latencyMs,
        risk: classifyToolRisk(toolName),
        error: msg,
        health: getMcpServerHealth(serverId),
      };
    }

    const risk = classifyToolRisk(bareName, tool.description);
    const policy = entry.toolPolicies?.[bareName];
    if (policy?.enabled === false) {
      return refuse(`Tool "${bareName}" is disabled by server policy`, risk, Date.now() - start);
    }
    if (policy?.requireApproval ?? risk === "delete") {
      return refuse(
        `Tool "${bareName}" requires approval and cannot be run from the playground`,
        risk,
        Date.now() - start,
      );
    }
    const rawResult = await tool.execute(args);
    const latencyMs = Date.now() - start;
    const rpcErr = detectJsonRpcError(rawResult);
    const sanitized = sanitizeMcpValue(rawResult, MAX_MCP_TOOL_OUTPUT_CHARS);

    if (rpcErr) {
      const cleanErr = sanitizeUntrustedContent(rpcErr).sanitized.slice(0, 300);
      recordServerCall(serverId, true, latencyMs, cleanErr);
      return {
        ok: false,
        isError: true,
        latencyMs,
        risk,
        output: sanitized,
        error: cleanErr,
        health: getMcpServerHealth(serverId),
      };
    }

    recordServerCall(serverId, false, latencyMs);
    return {
      ok: true,
      isError: false,
      latencyMs,
      risk,
      output: sanitized,
      health: getMcpServerHealth(serverId),
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = sanitizeUntrustedContent(
      err instanceof Error ? err.message : "MCP tool call failed",
    ).sanitized.slice(0, 300);
    recordServerCall(serverId, true, latencyMs, msg);
    return {
      ok: false,
      isError: true,
      latencyMs,
      risk: classifyToolRisk(toolName),
      error: msg,
      health: getMcpServerHealth(serverId),
    };
  } finally {
    try {
      await client.disconnect();
    } catch {
      // Ignore cleanup error after invocation.
    }
  }
}
