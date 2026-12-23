import { getRolePolicy, type AgentRole } from "./scopes";

export type McpBlockReason =
  | "unknown_server"
  | "disabled"
  | "missing_env"
  | "blocked_by_role";

export interface McpServerRef {
  id: string;
  enabled: boolean;
  missingEnvVars: string[];
}

export interface BlockedMcpEntry {
  id: string;
  reason: McpBlockReason;
  missingEnvVars?: string[];
}

export interface EffectiveMcpAccess {
  effectiveServerIds: string[];
  blocked: BlockedMcpEntry[];
  hasWildcard: boolean;
}

/**
 * Computes the effective MCP server access as the strict intersection of:
 *   (Registered & enabled & env-ready Connections)
 *   ∩ (Agent requested allowedMcpServers)
 *   ∩ (ROLE_POLICIES[role].allowedMcpServers)
 */
export function computeEffectiveMcpAccess(params: {
  requestedServers: string[];
  registeredServers: McpServerRef[];
  role: AgentRole;
}): EffectiveMcpAccess {
  const { requestedServers, registeredServers, role } = params;
  const policy = getRolePolicy(role);
  const roleWildcard = policy.allowedMcpServers.includes("*");
  const roleSet = new Set(policy.allowedMcpServers);
  const serverMap = new Map(registeredServers.map((s) => [s.id, s]));

  const cleanRequested = Array.from(
    new Set(requestedServers.map((s) => s.trim()).filter(Boolean)),
  );
  const hasWildcard = cleanRequested.includes("*");

  const candidateIds = hasWildcard
    ? registeredServers.map((s) => s.id)
    : cleanRequested;

  const effectiveServerIds: string[] = [];
  const blocked: BlockedMcpEntry[] = [];

  for (const id of candidateIds) {
    if (id === "*") continue;

    if (!roleWildcard && !roleSet.has(id)) {
      blocked.push({ id, reason: "blocked_by_role" });
      continue;
    }

    const server = serverMap.get(id);
    if (!server) {
      blocked.push({ id, reason: "unknown_server" });
      continue;
    }

    if (!server.enabled) {
      blocked.push({ id, reason: "disabled" });
      continue;
    }

    if (server.missingEnvVars.length > 0) {
      blocked.push({
        id,
        reason: "missing_env",
        missingEnvVars: server.missingEnvVars,
      });
      continue;
    }

    effectiveServerIds.push(id);
  }

  return { effectiveServerIds, blocked, hasWildcard };
}

export type AgentServerValidationResult =
  | { ok: true; sanitized: string[] }
  | {
      ok: false;
      status: 400 | 403;
      reason: "wildcard_mcp_requires_admin" | "unknown_server" | "exceeds_role_scope";
      message: string;
      invalidIds: string[];
    };

/**
 * Validates that an agent's requested `allowedMcpServers`:
 * 1. Never grants wildcard `"*"` unless caller is `admin` (403)
 * 2. Only references MCP servers that actually exist in the registry (400)
 * 3. Never exceeds the caller role's own `ROLE_POLICIES` ceiling (403)
 */
export function validateAgentServerAssignment(
  role: AgentRole,
  requestedServers: string[],
  registeredServerIds: string[],
): AgentServerValidationResult {
  const sanitized = Array.from(
    new Set(requestedServers.map((s) => s.trim()).filter(Boolean)),
  );

  if (sanitized.length === 0) {
    return { ok: true, sanitized: [] };
  }

  if (sanitized.includes("*") && role !== "admin") {
    return {
      ok: false,
      status: 403,
      reason: "wildcard_mcp_requires_admin",
      message: "Forbidden: only admin can grant wildcard MCP server access.",
      invalidIds: ["*"],
    };
  }

  const nonWildcard = sanitized.filter((id) => id !== "*");
  const policy = getRolePolicy(role);
  const roleWildcard = policy.allowedMcpServers.includes("*");
  const roleSet = new Set(policy.allowedMcpServers);

  if (!roleWildcard) {
    const forbidden = nonWildcard.filter((id) => !roleSet.has(id));
    if (forbidden.length > 0) {
      return {
        ok: false,
        status: 403,
        reason: "exceeds_role_scope",
        message: `Forbidden: role "${role}" cannot assign MCP server(s): ${forbidden.join(", ")}.`,
        invalidIds: forbidden,
      };
    }
  }

  const registeredSet = new Set(registeredServerIds);
  const unknown = nonWildcard.filter((id) => !registeredSet.has(id));
  if (unknown.length > 0) {
    return {
      ok: false,
      status: 400,
      reason: "unknown_server",
      message: `Unknown MCP server(s): ${unknown.join(", ")}. Add them in /connections first.`,
      invalidIds: unknown,
    };
  }

  return { ok: true, sanitized };
}
