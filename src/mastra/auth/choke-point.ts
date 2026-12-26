/**
 * Single DB-backed execution choke-point across ALL 6 entrypoints:
 *   Web Chat, Direct API, Mattermost, Telegram, Webhook, Schedules.
 *
 * Loads the most specific persisted `channel_grants` row (if any) and the
 * `agent_profiles` record (if not pre-loaded), runs `resolveEffectiveCapabilities`,
 * writes audit logs on every deny (and optionally on allow), and throws
 * `CapabilityDeniedError` when `throwOnDeny !== false`.
 */
import {
  findEffectiveChannelGrant,
  type ChannelGrantRecord,
} from "@/db/channel-grants-repository";
import { appendAuditLog } from "@/db/governance-repository";
import {
  getAgentProfileById,
  type AgentProfileRecord,
} from "@/db/platform-repository";
import {
  BUILTIN_TOOL_IDS,
  CapabilityDeniedError,
  buildCapabilityAuditDetail,
  normalizeAgentRole,
  resolveEffectiveCapabilities,
  type CapabilityGrant,
  type ChannelPlatform,
  type EffectiveCapabilities,
} from "./capabilities";
import type { AgentRole } from "./scopes";

export interface AuthorizeAgentExecutionInput {
  actor: {
    role: AgentRole | string;
    userId?: string | null;
    teamId?: string | null;
  };
  channel: {
    platform: ChannelPlatform;
    connectionId?: string | null;
  };
  /** Agent ID (used to load profile when `agent` is omitted). */
  agentId?: string;
  /** Pre-loaded agent capability request (skips DB lookup when provided). */
  agent?: {
    id: string;
    enabled: boolean;
    requestedMcpServers: string[];
    requestedTools?: string[];
    requestedSkills?: string[];
    allowDynamicSubAgents?: boolean;
    maxSubAgents?: number;
  };
  /** Optional explicit MCP request override (e.g. API `serverIds: []`). */
  requestedMcpServers?: string[];
  requestedTools?: string[];
  requestedSkills?: string[];
  allowDynamicSubAgents?: boolean;
  maxSubAgents?: number;
  /** When true, missing `agent_profiles` row denies execution instead of using defaults. */
  requireAgentProfile?: boolean;
  /** Optional pre-resolved grant (mainly for tests). */
  channelGrant?: CapabilityGrant;
  deniedAuditAction?: string;
  allowedAuditAction?: string;
  throwOnDeny?: boolean;
}

export interface AuthorizeAgentExecutionDeps {
  findGrant?: (match: {
    platform: ChannelPlatform;
    connectionId?: string | null;
    userId?: string | null;
    teamId?: string | null;
  }) => Promise<ChannelGrantRecord | null>;
  getAgent?: (id: string) => Promise<AgentProfileRecord | null>;
  auditLog?: (entry: {
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    detail?: Record<string, unknown>;
  }) => Promise<unknown>;
}

const DENY_ALL_GRANT: CapabilityGrant = {
  allowedAgents: [],
  allowedMcpServers: [],
  allowedTools: [],
  allowedSkills: [],
};

function intersectExplicitRequest(
  profileList: readonly string[],
  callerRequest: readonly string[] | undefined,
): string[] {
  if (callerRequest === undefined) return [...profileList];
  if (callerRequest.length === 0) return [];
  const cleanProfile = profileList.map((s) => s.trim()).filter(Boolean);
  const cleanCaller = Array.from(
    new Set(callerRequest.map((s) => s.trim()).filter(Boolean)),
  );
  if (cleanCaller.length === 0) return [];
  if (cleanProfile.includes("*")) return cleanCaller;
  if (cleanCaller.includes("*")) return cleanProfile;
  const profileSet = new Set(cleanProfile);
  return cleanCaller.filter((id) => profileSet.has(id));
}

export async function authorizeAgentExecution(
  input: AuthorizeAgentExecutionInput,
  deps: AuthorizeAgentExecutionDeps = {},
): Promise<EffectiveCapabilities> {
  const findGrant = deps.findGrant ?? findEffectiveChannelGrant;
  const getAgent = deps.getAgent ?? getAgentProfileById;
  const auditLog = deps.auditLog ?? appendAuditLog;

  const effectiveRole = normalizeAgentRole(input.actor.role);
  const agentId = (input.agent?.id ?? input.agentId ?? "deep-researcher").trim();

  // 1. Resolve channel grant from DB unless explicitly supplied.
  // Note: `channel_grants.defaultRole` is a channel/simulation fallback label
  // and never overrides the verified `actor.role` resolved by the entrypoint.
  let channelGrant: CapabilityGrant | undefined = input.channelGrant;
  let grantMeta: { id?: string; version?: number; disabled?: boolean } | undefined;

  if (!channelGrant) {
    const dbGrant = await findGrant({
      platform: input.channel.platform,
      connectionId: input.channel.connectionId ?? null,
      userId: input.actor.userId ?? null,
      teamId: input.actor.teamId ?? null,
    });
    if (dbGrant) {
      grantMeta = {
        id: dbGrant.id,
        version: dbGrant.version,
        disabled: !dbGrant.enabled,
      };
      channelGrant = dbGrant.enabled
        ? {
            allowedAgents: dbGrant.allowedAgents,
            allowedMcpServers: dbGrant.allowedMcpServers,
            allowedTools: dbGrant.allowedTools,
            allowedSkills: dbGrant.allowedSkills,
          }
        : DENY_ALL_GRANT;
    }
  }

  // 2. Resolve agent configuration from pre-loaded object or DB
  let agentConfig: {
    id: string;
    enabled: boolean;
    requestedMcpServers: string[];
    requestedTools: string[];
    requestedSkills: string[];
    allowDynamicSubAgents: boolean;
    maxSubAgents: number;
  };

  if (input.agent) {
    agentConfig = {
      id: input.agent.id,
      enabled: input.agent.enabled,
      requestedMcpServers: intersectExplicitRequest(
        input.agent.requestedMcpServers,
        input.requestedMcpServers,
      ),
      requestedTools: intersectExplicitRequest(
        input.agent.requestedTools ?? ["*"],
        input.requestedTools,
      ),
      requestedSkills: intersectExplicitRequest(
        input.agent.requestedSkills ?? ["*"],
        input.requestedSkills,
      ),
      allowDynamicSubAgents:
        input.allowDynamicSubAgents ?? input.agent.allowDynamicSubAgents ?? true,
      maxSubAgents: Math.min(
        input.maxSubAgents ?? input.agent.maxSubAgents ?? 5,
        input.agent.maxSubAgents ?? 5,
      ),
    };
  } else {
    const profile = agentId ? await getAgent(agentId) : null;
    if (profile) {
      agentConfig = {
        id: profile.id,
        enabled: profile.enabled,
        requestedMcpServers: intersectExplicitRequest(
          profile.allowedMcpServers,
          input.requestedMcpServers,
        ),
        requestedTools: intersectExplicitRequest(
          profile.allowedTools,
          input.requestedTools,
        ),
        requestedSkills: intersectExplicitRequest(
          profile.skillIds,
          input.requestedSkills,
        ),
        allowDynamicSubAgents:
          input.allowDynamicSubAgents ?? profile.allowDynamicSubAgents,
        maxSubAgents: Math.min(
          input.maxSubAgents ?? profile.maxSubAgents,
          profile.maxSubAgents,
        ),
      };
    } else if (input.requireAgentProfile) {
      agentConfig = {
        id: agentId,
        enabled: false,
        requestedMcpServers: [],
        requestedTools: [],
        requestedSkills: [],
        allowDynamicSubAgents: false,
        maxSubAgents: 1,
      };
    } else {
      agentConfig = {
        id: agentId,
        enabled: true,
        requestedMcpServers:
          input.requestedMcpServers !== undefined
            ? [...input.requestedMcpServers]
            : ["*"],
        requestedTools:
          input.requestedTools !== undefined ? [...input.requestedTools] : ["*"],
        requestedSkills:
          input.requestedSkills !== undefined
            ? [...input.requestedSkills]
            : ["*"],
        allowDynamicSubAgents: input.allowDynamicSubAgents ?? true,
        maxSubAgents: input.maxSubAgents ?? 5,
      };
    }
  }

  // 3. Single decision point
  const decision = resolveEffectiveCapabilities({
    actor: {
      role: effectiveRole,
      ...(input.actor.userId ? { userId: input.actor.userId } : {}),
      ...(input.actor.teamId ? { teamId: input.actor.teamId } : {}),
    },
    channel: {
      platform: input.channel.platform,
      ...(input.channel.connectionId
        ? { connectionId: input.channel.connectionId }
        : {}),
    },
    agent: agentConfig,
    system: {
      registeredTools: [...BUILTIN_TOOL_IDS],
    },
    channelGrant,
    grantMeta,
  });

  // 4. Audit trail
  if (!decision.allowed) {
    await auditLog({
      actorRole: decision.effectiveRole,
      action: input.deniedAuditAction ?? "capability.execution_denied",
      targetType: "agent",
      targetId: decision.agentId || "unknown",
      detail: buildCapabilityAuditDetail(decision),
    });
    if (input.throwOnDeny !== false) {
      throw new CapabilityDeniedError(decision);
    }
  } else if (input.allowedAuditAction) {
    await auditLog({
      actorRole: decision.effectiveRole,
      action: input.allowedAuditAction,
      targetType: "agent",
      targetId: decision.agentId,
      detail: buildCapabilityAuditDetail(decision),
    });
  }

  return decision;
}
