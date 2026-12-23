import crypto from "node:crypto";

export type AgentRole = "viewer" | "product" | "infra" | "admin";

export interface RolePolicy {
  role: AgentRole;
  allowedMcpServers: string[];
  canManageMcp: boolean;
  canApproveLessons: boolean;
  canManageModels: boolean;
  canDecideApprovals: boolean;
  canManageDatabase: boolean;
}

/**
 * Code-enforced RBAC Scope Matrix (Least Privilege).
 * Sub-agents only discover MCP tools inside `allowedMcpServers` —
 * unauthorized servers are never even loaded into the LLM context.
 */
export const ROLE_POLICIES: Record<AgentRole, RolePolicy> = {
  viewer: {
    role: "viewer",
    allowedMcpServers: [],
    canManageMcp: false,
    canApproveLessons: false,
    canManageModels: false,
    canDecideApprovals: false,
    canManageDatabase: false,
  },
  product: {
    role: "product",
    allowedMcpServers: ["mattermost_local_1", "gitlab_local_1"],
    canManageMcp: false,
    canApproveLessons: false,
    canManageModels: false,
    canDecideApprovals: false,
    canManageDatabase: false,
  },
  infra: {
    role: "infra",
    allowedMcpServers: [
      "mattermost_local_1",
      "mattermost_local_2",
      "gitlab_local_1",
      "gitlab_local_2",
    ],
    canManageMcp: true,
    canApproveLessons: true,
    canManageModels: false,
    canDecideApprovals: true,
    canManageDatabase: false,
  },
  admin: {
    role: "admin",
    allowedMcpServers: ["*"],
    canManageMcp: true,
    canApproveLessons: true,
    canManageModels: true,
    canDecideApprovals: true,
    canManageDatabase: true,
  },
};

const VALID_ROLES = new Set<AgentRole>(["viewer", "product", "infra", "admin"]);

const ROLE_RANK: Record<AgentRole, number> = {
  viewer: 0,
  product: 1,
  infra: 2,
  admin: 3,
};

/** Returns the least-privileged role between `a` and `b`. Unknown values fall back to `"viewer"`. */
export function minAgentRole(a: AgentRole, b: AgentRole): AgentRole {
  const safeA: AgentRole = VALID_ROLES.has(a) ? a : "viewer";
  const safeB: AgentRole = VALID_ROLES.has(b) ? b : "viewer";
  return ROLE_RANK[safeA] <= ROLE_RANK[safeB] ? safeA : safeB;
}

export function getRolePolicy(role: AgentRole): RolePolicy {
  return ROLE_POLICIES[role] ?? ROLE_POLICIES.viewer;
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Returns true when `NURA_AUTH_PROXY_SECRET` is configured (non-empty after trim).
 */
export function isAuthProxySecretConfigured(): boolean {
  return Boolean(process.env.NURA_AUTH_PROXY_SECRET?.trim());
}

/**
 * Resolves the caller's role from an upstream auth proxy header (`x-nura-role`),
 * falling back to `NURA_DEFAULT_ROLE` (defaults to least-privilege "viewer").
 * - When `NURA_AUTH_PROXY_SECRET` is configured, `x-nura-role` is trusted ONLY if
 *   `x-nura-proxy-secret` matches in constant time (fail-closed to "viewer").
 * - When `NODE_ENV === "production"` and `NURA_AUTH_PROXY_SECRET` is missing,
 *   `x-nura-role` is never trusted (fail-closed to "viewer").
 */
export function resolveRoleFromHeaders(headers: Headers): AgentRole {
  const proxySecret = process.env.NURA_AUTH_PROXY_SECRET?.trim();
  const isProduction = process.env.NODE_ENV === "production";
  const fromHeader = headers.get("x-nura-role")?.trim().toLowerCase() as
    | AgentRole
    | undefined;
  if (fromHeader && VALID_ROLES.has(fromHeader)) {
    if (!proxySecret) {
      if (isProduction) {
        return "viewer";
      }
      return fromHeader;
    }
    const provided = headers.get("x-nura-proxy-secret")?.trim() ?? "";
    if (!provided || !constantTimeEqual(provided, proxySecret)) {
      return "viewer";
    }
    return fromHeader;
  }
  const fallback = process.env.NURA_DEFAULT_ROLE?.trim().toLowerCase() as
    | AgentRole
    | undefined;
  if (fallback && VALID_ROLES.has(fallback)) {
    return fallback;
  }
  return "viewer";
}

/**
 * Maps Mattermost team_domain values to workspace roles.
 * Override via `MATTERMOST_INFRA_TEAMS` / `MATTERMOST_PRODUCT_TEAMS` env vars.
 */
export function resolveRoleFromMattermost(teamDomain: string): AgentRole {
  const normalized = teamDomain.trim().toLowerCase();
  const infraTeams = (process.env.MATTERMOST_INFRA_TEAMS ?? "infra,ops,platform")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const productTeams = (process.env.MATTERMOST_PRODUCT_TEAMS ?? "product,hq,core")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  if (infraTeams.includes(normalized)) return "infra";
  if (productTeams.includes(normalized)) return "product";
  return "viewer";
}

/**
 * Computes the strict intersection between requested server IDs and the role's allowed set.
 * Guarantees no privilege escalation (child/request scope ⊆ role policy).
 * Returns `undefined` ONLY for `admin` with no explicit filter (meaning all enabled servers).
 */
export function resolveAllowedMcpServers(
  role: AgentRole,
  requestedServerIds?: string[],
): string[] | undefined {
  const policy = getRolePolicy(role);
  const isWildcard = policy.allowedMcpServers.includes("*");

  if (isWildcard) {
    if (!requestedServerIds || requestedServerIds.length === 0) {
      return undefined;
    }
    const sanitized = Array.from(
      new Set(requestedServerIds.map((id) => id.trim()).filter(Boolean)),
    );
    return sanitized.length > 0 ? sanitized : undefined;
  }

  if (!requestedServerIds || requestedServerIds.length === 0) {
    return [...policy.allowedMcpServers];
  }

  const allowedSet = new Set(policy.allowedMcpServers);
  return Array.from(
    new Set(
      requestedServerIds
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && allowedSet.has(id)),
    ),
  );
}
