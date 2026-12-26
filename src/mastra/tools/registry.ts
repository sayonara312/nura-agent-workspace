import type { ToolsInput } from "@mastra/core/agent";
import { z } from "zod";
import type { AgentProfileRecord } from "@/db/platform-repository";
import type { ActorContext } from "@/mastra/auth/actor";
import {
  computeEffectiveMcpAccess,
  resolveRunMcpScope,
} from "@/mastra/auth/effective-mcp";
import { getRolePolicy, type AgentRole } from "@/mastra/auth/scopes";
import { listMcpServerSummaries } from "@/mastra/mcp/registry";
import { webScrapeTool, webSearchTool } from "@/mastra/tools/web-search";

export interface RuntimeToolSelection {
  /** Built-in read-only tools exposed to every enabled runtime agent. */
  builtinTools: ToolsInput;
  /** Intersected MCP server IDs (`undefined` = all allowed for admin, `[]` = none). */
  allowedMcpServers: string[] | undefined;
  /** Effective registered MCP server IDs matching both actor role and agent profile. */
  effectiveMcpServerIds: string[];
  /** Servers denied by RBAC intersection or missing/disabled in the registry. */
  blockedMcpServerIds: string[];
}

/**
 * Shared tool & MCP scope resolver used by both `/connections` inspection and
 * `UnifiedAgentRuntime` so UI and execution always apply the exact same
 * `actor.role ∩ agent.allowedMcpServers` least-privilege intersection.
 */
export function resolveRuntimeToolSelection(
  actor: Pick<ActorContext, "role">,
  profile: Pick<AgentProfileRecord, "allowedMcpServers">,
): RuntimeToolSelection {
  const registeredServers = listMcpServerSummaries().servers;
  const allowedMcpServers = resolveRunMcpScope(
    actor.role,
    profile.allowedMcpServers,
  );
  const effective = computeEffectiveMcpAccess({
    requestedServers: profile.allowedMcpServers,
    registeredServers,
    role: actor.role,
  });

  return {
    builtinTools: {
      webSearchTool,
      webScrapeTool,
    },
    allowedMcpServers,
    effectiveMcpServerIds: effective.effectiveServerIds,
    blockedMcpServerIds: effective.blocked.map((b) => b.id),
  };
}

export interface UnifiedToolEntry {
  id: string;
  name: string;
  source: "builtin" | "mcp";
  description: string;
  configured: boolean;
  enabled: boolean;
  risk: "read" | "write" | "delete";
  envVar: string | null;
  schemaSummary: string;
  guardrails: string[];
  allowedRoles: AgentRole[];
  boundAgentIds: string[];
  healthStatus?: string;
  platform?: string;
  transport?: string;
}

const ALL_ROLES: readonly AgentRole[] = ["viewer", "product", "infra", "admin"];

function builtinEntries(agents: AgentProfileRecord[]): UnifiedToolEntry[] {
  const defaultBound = agents
    .filter((a) => a.enabled && a.modelRole === "researcher" || a.id === "deep-researcher")
    .map((a) => a.id);

  return [
    {
      id: webSearchTool.id,
      name: "Web Search",
      source: "builtin",
      description: webSearchTool.description ?? "Public web search returning bounded snippets and URLs.",
      configured: Boolean(process.env.TAVILY_API_KEY?.trim()),
      enabled: true,
      risk: "read",
      envVar: "TAVILY_API_KEY",
      schemaSummary: "in: { query (2..500), maxResults (1..8) } -> out: { results[] (http/https only, snippet<=600) }",
      guardrails: [
        "http/https scheme only",
        "sanitizeUntrustedContent + secret redaction",
        "query <= 500 chars, snippet <= 600 chars",
        "abortSignal support",
      ],
      allowedRoles: [...ALL_ROLES],
      boundAgentIds: defaultBound,
    },
    {
      id: webScrapeTool.id,
      name: "Web Scrape",
      source: "builtin",
      description: webScrapeTool.description ?? "Extract bounded Markdown from an HTTP/HTTPS URL.",
      configured: true, // Falls back to Jina Reader when FIRECRAWL_API_KEY is unset
      enabled: true,
      risk: "read",
      envVar: "FIRECRAWL_API_KEY",
      schemaSummary: "in: { url (http/https), maxChars (500..12000) } -> out: { markdown<=12000, truncated }",
      guardrails: [
        "http/https scheme only",
        "sanitizeUntrustedContent + secret redaction",
        "markdown <= 12,000 chars truncation",
        "abortSignal support",
      ],
      allowedRoles: [...ALL_ROLES],
      boundAgentIds: defaultBound,
    },
  ];
}

const unifiedToolEntrySchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(160),
  source: z.enum(["builtin", "mcp"]),
  description: z.string().max(1000),
  configured: z.boolean(),
  enabled: z.boolean(),
  risk: z.enum(["read", "write", "delete"]),
  envVar: z.string().max(240).nullable(),
  schemaSummary: z.string().max(400),
  guardrails: z.array(z.string().max(200)).max(20),
  allowedRoles: z.array(z.enum(["viewer", "product", "infra", "admin"])).max(8),
  boundAgentIds: z.array(z.string().max(120)).max(100),
  healthStatus: z.string().max(64).optional(),
  platform: z.string().max(64).optional(),
  transport: z.string().max(64).optional(),
});

/**
 * Single live Tool Registry combining 100% built-in tools and 100% registered MCP servers.
 * Computes RBAC role visibility and real agent bindings directly from registry & DB state.
 */
export function buildUnifiedToolRegistry(
  agents: AgentProfileRecord[],
): UnifiedToolEntry[] {
  const mcpServers = listMcpServerSummaries().servers;
  const builtins = builtinEntries(agents);

  const mcpEntries: UnifiedToolEntry[] = mcpServers.map((srv) => {
    const allowedRoles = ALL_ROLES.filter((role) => {
      const policy = getRolePolicy(role);
      return (
        policy.allowedMcpServers.includes("*") ||
        policy.allowedMcpServers.includes(srv.id)
      );
    });

    const boundAgentIds = agents
      .filter((a) => {
        const eff = computeEffectiveMcpAccess({
          requestedServers: a.allowedMcpServers,
          registeredServers: mcpServers,
          role: "admin",
        });
        return eff.effectiveServerIds.includes(srv.id);
      })
      .map((a) => a.id);

    const policyEntries = Object.values(srv.toolPolicies ?? {});
    const requiresApproval = policyEntries.some((p) => p.requireApproval);
    const risk: "read" | "write" | "delete" = requiresApproval ? "write" : "read";

    const missingEnvText =
      srv.missingEnvVars.length > 0 ? srv.missingEnvVars.join(", ") : null;

    return {
      id: srv.id,
      name: srv.label,
      source: "mcp",
      description:
        srv.description?.trim() ||
        `${srv.platform} MCP server (${srv.transport}) — ${policyEntries.length} tool policy override(s).`,
      configured: srv.missingEnvVars.length === 0,
      enabled: srv.enabled,
      risk,
      envVar: missingEnvText,
      schemaSummary: `transport: ${srv.transport} · toolPolicies: ${policyEntries.length}`,
      guardrails: [
        "RBAC strict intersection (role ∩ agent)",
        "Output cap 12,000 chars + secret redaction",
        "SSRF baseUrl guard",
        ...(risk !== "read" ? ["HITL approval required for write/delete"] : []),
      ],
      allowedRoles,
      boundAgentIds,
      healthStatus: srv.health.status,
      platform: srv.platform,
      transport: srv.transport,
    };
  });

  return [...builtins, ...mcpEntries].map((entry) =>
    unifiedToolEntrySchema.parse({
      ...entry,
      description: entry.description.slice(0, 1000),
      schemaSummary: entry.schemaSummary.slice(0, 400),
      envVar: entry.envVar === null ? null : entry.envVar.slice(0, 240),
    }),
  );
}
