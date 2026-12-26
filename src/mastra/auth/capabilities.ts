/**
 * Unified, code-enforced capability authorization layer:
 *
 *   (Channel, User/Team) ∩ Role Policy ∩ Agent Policy ∩ System Registry
 *
 * Enforces least privilege across all 4 layers:
 *   1. Agent invocation permission
 *   2. MCP server access (delegates to `resolveAllowedMcpServers` in `scopes.ts`)
 *   3. Tool access
 *   4. Skill access
 *
 * And enforces monotonic attenuation for dynamic sub-agent delegation:
 *   effective(subAgent) ⊆ effective(mainAgent) ∩ effective(user) ∩ effective(channel)
 *
 * Deny-by-default: unknown roles fall back to `"viewer"`, disabled agents are
 * always denied, and any requested capability outside the intersection is
 * stripped before it ever reaches an LLM context.
 */
import {
  ROLE_POLICIES,
  getRolePolicy,
  resolveAllowedMcpServers,
  type AgentRole,
} from "./scopes";

export const BUILTIN_TOOL_IDS = ["web-search", "web-scrape"] as const;
export type BuiltinToolId = (typeof BUILTIN_TOOL_IDS)[number];

export type ChannelPlatform =
  | "web"
  | "mattermost"
  | "telegram"
  | "slack"
  | "discord"
  | "teams"
  | "custom"
  | "webhook"
  | "schedule"
  | "system";

export interface CapabilityGrant {
  /** Agent IDs allowed to run (`"*"` = any enabled agent within lower layers). */
  allowedAgents: string[];
  /** MCP server IDs allowed (`"*"` = any registered server within role policy). */
  allowedMcpServers: string[];
  /** Tool IDs allowed (`"*"` = any registered tool within role policy). */
  allowedTools: string[];
  /** Skill IDs allowed (`"*"` = any registered skill within role policy). */
  allowedSkills: string[];
}

export interface CapabilityResolutionContext {
  actor: {
    role: AgentRole | string;
    userId?: string;
    teamId?: string;
  };
  channel: {
    platform: ChannelPlatform;
    connectionId?: string;
  };
  agent: {
    id: string;
    enabled: boolean;
    requestedMcpServers: string[];
    requestedTools?: string[];
    requestedSkills?: string[];
    allowDynamicSubAgents?: boolean;
    maxSubAgents?: number;
  };
  system?: {
    registeredMcpServers?: string[];
    registeredTools?: string[];
    registeredSkills?: string[];
  };
  /**
   * Explicit grant bound to `(channel, user/team)`. When omitted, defaults to
   * the least-privilege grant derived from `actor.role`.
   */
  channelGrant?: CapabilityGrant;
  grantMeta?: {
    id?: string;
    version?: number;
    disabled?: boolean;
  };
}

export interface DeniedCapabilities {
  mcpServers: string[];
  tools: string[];
  skills: string[];
}

export interface EffectiveCapabilities {
  allowed: boolean;
  effectiveRole: AgentRole;
  agentId: string;
  channel: {
    platform: ChannelPlatform;
    connectionId?: string;
  };
  actorUserId?: string;
  actorTeamId?: string;
  allowedMcpServers: string[];
  allowedTools: string[];
  allowedSkills: string[];
  allowDynamicSubAgents: boolean;
  maxSubAgents: number;
  grantId?: string;
  grantVersion?: number;
  deniedReasons: string[];
  deniedItems: DeniedCapabilities;
}

export class CapabilityDeniedError extends Error {
  readonly code = "CAPABILITY_DENIED" as const;
  readonly statusCode = 403 as const;
  readonly decision: EffectiveCapabilities;

  constructor(decision: EffectiveCapabilities, message?: string) {
    super(
      message ??
        `Capability denied for agent "${decision.agentId}" on ${decision.channel.platform} (${decision.deniedReasons.join(", ") || "unauthorized"}).`,
    );
    this.name = "CapabilityDeniedError";
    this.decision = decision;
  }
}

export interface SubAgentCapabilityRequest {
  parent: EffectiveCapabilities;
  subAgentId: string;
  requestedMcpServers?: string[];
  requestedTools?: string[];
  requestedSkills?: string[];
}

export interface SubAgentCapabilitiesResult {
  allowed: boolean;
  subAgentId: string;
  parentAgentId: string;
  effectiveRole: AgentRole;
  allowedMcpServers: string[];
  allowedTools: string[];
  allowedSkills: string[];
  clampedItems: DeniedCapabilities;
  deniedReason?: string;
}

const VALID_ROLE_SET = new Set<AgentRole>(Object.keys(ROLE_POLICIES) as AgentRole[]);

export function normalizeAgentRole(raw: string | undefined | null): AgentRole {
  if (!raw) return "viewer";
  const normalized = raw.trim().toLowerCase() as AgentRole;
  return VALID_ROLE_SET.has(normalized) ? normalized : "viewer";
}

function cleanIds(values: readonly string[] | undefined): string[] {
  if (!values) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function hasWildcard(list: readonly string[]): boolean {
  return list.includes("*");
}

/**
 * Default deny-by-default capability grant for each RBAC role.
 * `viewer` may invoke enabled agents without MCP servers; higher roles receive
 * their role policy's MCP scope while remaining bounded by agent & system lists.
 */
export function getDefaultRoleCapabilityGrant(role: AgentRole): CapabilityGrant {
  const safeRole = normalizeAgentRole(role);
  const policy = getRolePolicy(safeRole);
  return {
    allowedAgents: ["*"],
    allowedMcpServers: [...policy.allowedMcpServers],
    allowedTools: ["*"],
    allowedSkills: ["*"],
  };
}

function intersectList(
  candidate: readonly string[],
  constraint: readonly string[] | undefined,
): { allowed: string[]; denied: string[] } {
  const cleanCandidate = cleanIds(candidate);
  if (constraint === undefined) {
    return { allowed: cleanCandidate, denied: [] };
  }
  const cleanConstraint = cleanIds(constraint);
  if (hasWildcard(cleanConstraint)) {
    return { allowed: cleanCandidate, denied: [] };
  }
  const constraintSet = new Set(cleanConstraint);
  if (hasWildcard(cleanCandidate)) {
    return { allowed: cleanConstraint, denied: [] };
  }
  const allowed: string[] = [];
  const denied: string[] = [];
  for (const id of cleanCandidate) {
    if (constraintSet.has(id)) allowed.push(id);
    else denied.push(id);
  }
  return { allowed, denied };
}

function isAgentPermitted(agentId: string, allowlist: readonly string[]): boolean {
  const clean = cleanIds(allowlist);
  return clean.includes("*") || clean.includes(agentId);
}

/**
 * Single decision point answering:
 *   "May this (user, role) on this (channel, connection) invoke this agent,
 *    and which MCP servers, tools, and skills may enter its LLM context?"
 */
export function resolveEffectiveCapabilities(
  ctx: CapabilityResolutionContext,
): EffectiveCapabilities {
  const effectiveRole = normalizeAgentRole(ctx.actor.role);
  const rolePolicy = getRolePolicy(effectiveRole);
  const agentId = ctx.agent.id.trim();
  const grant = ctx.channelGrant ?? getDefaultRoleCapabilityGrant(effectiveRole);
  const deniedReasons: string[] = [];

  if (!agentId) {
    deniedReasons.push("missing_agent_id");
  }
  if (!ctx.agent.enabled) {
    deniedReasons.push("agent_disabled");
  }
  if (ctx.grantMeta?.disabled) {
    deniedReasons.push("channel_grant_disabled");
  }
  if (!isAgentPermitted(agentId, grant.allowedAgents)) {
    deniedReasons.push("agent_not_allowed_on_channel");
  }

  // --- MCP servers: System ∩ Agent ∩ Channel/User Grant ∩ Role Policy ---
  const requestedMcp = cleanIds(ctx.agent.requestedMcpServers);
  const mcpAfterChannel = intersectList(requestedMcp, grant.allowedMcpServers);
  const mcpAfterSystem = intersectList(
    mcpAfterChannel.allowed,
    ctx.system?.registeredMcpServers,
  );
  // Final hard floor: ROLE_POLICIES[effectiveRole].allowedMcpServers
  const roleAllowedMcp =
    mcpAfterSystem.allowed.length === 0
      ? []
      : resolveAllowedMcpServers(
          effectiveRole,
          hasWildcard(mcpAfterSystem.allowed)
            ? ctx.system?.registeredMcpServers
            : mcpAfterSystem.allowed,
        );
  const roleMcpCheck = intersectList(
    mcpAfterSystem.allowed,
    rolePolicy.allowedMcpServers,
  );

  // --- Tools: System ∩ Agent ∩ Channel/User Grant ---
  const requestedTools = cleanIds(ctx.agent.requestedTools);
  const toolsAfterChannel = intersectList(requestedTools, grant.allowedTools);
  const toolsAfterSystem = intersectList(
    toolsAfterChannel.allowed,
    ctx.system?.registeredTools,
  );

  // --- Skills: System ∩ Agent ∩ Channel/User Grant ---
  const requestedSkills = cleanIds(ctx.agent.requestedSkills);
  const skillsAfterChannel = intersectList(requestedSkills, grant.allowedSkills);
  const skillsAfterSystem = intersectList(
    skillsAfterChannel.allowed,
    ctx.system?.registeredSkills,
  );

  const deniedItems: DeniedCapabilities = {
    mcpServers: cleanIds([
      ...mcpAfterChannel.denied,
      ...mcpAfterSystem.denied,
      ...roleMcpCheck.denied,
    ]),
    tools: cleanIds([...toolsAfterChannel.denied, ...toolsAfterSystem.denied]),
    skills: cleanIds([...skillsAfterChannel.denied, ...skillsAfterSystem.denied]),
  };

  const allowed = deniedReasons.length === 0;
  const allowDynamicSubAgents = allowed
    ? Boolean(ctx.agent.allowDynamicSubAgents ?? true)
    : false;
  const maxSubAgents = allowed
    ? Math.max(1, Math.min(5, Math.trunc(ctx.agent.maxSubAgents ?? 5)))
    : 0;

  return {
    allowed,
    effectiveRole,
    agentId,
    channel: {
      platform: ctx.channel.platform,
      ...(ctx.channel.connectionId ? { connectionId: ctx.channel.connectionId } : {}),
    },
    ...(ctx.actor.userId ? { actorUserId: ctx.actor.userId } : {}),
    ...(ctx.actor.teamId ? { actorTeamId: ctx.actor.teamId } : {}),
    allowedMcpServers: allowed ? (roleAllowedMcp ?? mcpAfterSystem.allowed) : [],
    allowedTools: allowed ? toolsAfterSystem.allowed : [],
    allowedSkills: allowed ? skillsAfterSystem.allowed : [],
    allowDynamicSubAgents,
    maxSubAgents,
    ...(ctx.grantMeta?.id ? { grantId: ctx.grantMeta.id } : {}),
    ...(ctx.grantMeta?.version !== undefined
      ? { grantVersion: ctx.grantMeta.version }
      : {}),
    deniedReasons,
    deniedItems,
  };
}

/**
 * Monotonic permission attenuation for dynamic sub-agents spawned/proposed by
 * a main agent. A sub-agent can ONLY narrow the parent's effective capabilities;
 * anything requested beyond `parent` is stripped and reported in `clampedItems`.
 */
export function attenuateSubAgentCapabilities(
  req: SubAgentCapabilityRequest,
): SubAgentCapabilitiesResult {
  const { parent } = req;
  const subAgentId = req.subAgentId.trim();

  if (!parent.allowed) {
    return {
      allowed: false,
      subAgentId,
      parentAgentId: parent.agentId,
      effectiveRole: parent.effectiveRole,
      allowedMcpServers: [],
      allowedTools: [],
      allowedSkills: [],
      clampedItems: {
        mcpServers: cleanIds(req.requestedMcpServers),
        tools: cleanIds(req.requestedTools),
        skills: cleanIds(req.requestedSkills),
      },
      deniedReason: "parent_not_allowed",
    };
  }

  if (!parent.allowDynamicSubAgents) {
    return {
      allowed: false,
      subAgentId,
      parentAgentId: parent.agentId,
      effectiveRole: parent.effectiveRole,
      allowedMcpServers: [],
      allowedTools: [],
      allowedSkills: [],
      clampedItems: {
        mcpServers: cleanIds(req.requestedMcpServers),
        tools: cleanIds(req.requestedTools),
        skills: cleanIds(req.requestedSkills),
      },
      deniedReason: "sub_agent_spawning_disabled",
    };
  }

  const mcp =
    req.requestedMcpServers === undefined
      ? { allowed: [...parent.allowedMcpServers], denied: [] }
      : intersectList(req.requestedMcpServers, parent.allowedMcpServers);
  const tools =
    req.requestedTools === undefined
      ? { allowed: [...parent.allowedTools], denied: [] }
      : intersectList(req.requestedTools, parent.allowedTools);
  const skills =
    req.requestedSkills === undefined
      ? { allowed: [...parent.allowedSkills], denied: [] }
      : intersectList(req.requestedSkills, parent.allowedSkills);

  return {
    allowed: true,
    subAgentId,
    parentAgentId: parent.agentId,
    effectiveRole: parent.effectiveRole,
    allowedMcpServers: mcp.allowed,
    allowedTools: tools.allowed,
    allowedSkills: skills.allowed,
    clampedItems: {
      mcpServers: mcp.denied,
      tools: tools.denied,
      skills: skills.denied,
    },
  };
}

export function hasClampedCapabilities(clamped: DeniedCapabilities): boolean {
  return (
    clamped.mcpServers.length > 0 ||
    clamped.tools.length > 0 ||
    clamped.skills.length > 0
  );
}

/** Produces a redacted audit detail payload for allow/deny authorization decisions. */
export function buildCapabilityAuditDetail(
  decision: EffectiveCapabilities,
): Record<string, unknown> {
  return {
    allowed: decision.allowed,
    effectiveRole: decision.effectiveRole,
    agentId: decision.agentId,
    platform: decision.channel.platform,
    ...(decision.channel.connectionId
      ? { connectionId: decision.channel.connectionId }
      : {}),
    ...(decision.grantId ? { grantId: decision.grantId } : {}),
    ...(decision.grantVersion !== undefined
      ? { grantVersion: decision.grantVersion }
      : {}),
    ...(decision.actorUserId ? { actorUserId: decision.actorUserId } : {}),
    ...(decision.actorTeamId ? { actorTeamId: decision.actorTeamId } : {}),
    allowDynamicSubAgents: decision.allowDynamicSubAgents,
    maxSubAgents: decision.maxSubAgents,
    allowedMcpCount: decision.allowedMcpServers.length,
    allowedToolCount: decision.allowedTools.length,
    allowedSkillCount: decision.allowedSkills.length,
    ...(decision.deniedReasons.length > 0
      ? { deniedReasons: decision.deniedReasons }
      : {}),
    ...(hasClampedCapabilities(decision.deniedItems)
      ? { deniedItems: decision.deniedItems }
      : {}),
  };
}

/** Produces a redacted audit detail payload for sub-agent attenuation/denial. */
export function buildSubAgentAuditDetail(
  result: SubAgentCapabilitiesResult,
): Record<string, unknown> {
  return {
    allowed: result.allowed,
    subAgentId: result.subAgentId,
    parentAgentId: result.parentAgentId,
    effectiveRole: result.effectiveRole,
    allowedMcpCount: result.allowedMcpServers.length,
    allowedToolCount: result.allowedTools.length,
    allowedSkillCount: result.allowedSkills.length,
    ...(result.deniedReason ? { deniedReason: result.deniedReason } : {}),
    ...(hasClampedCapabilities(result.clampedItems)
      ? { clampedItems: result.clampedItems }
      : {}),
  };
}
