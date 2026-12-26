import { getAgentProfileById } from "@/db/platform-repository";
import type { ResearchScheduleRow } from "@/db/schema";
import { resolveRunMcpScope } from "@/mastra/auth/effective-mcp";
import { minAgentRole, resolveAllowedMcpServers } from "@/mastra/auth/scopes";
import type { ResearchJobPayload } from "@/worker/research-worker";

export interface ResolvedScheduleJob {
  job: Omit<ResearchJobPayload, "runId">;
  resolvedQuery: string;
  effectiveRole: ReturnType<typeof minAgentRole>;
  agentId: string | null;
  promptVersion: number | null;
}

export const SCHEDULE_SYSTEM_PARAM_KEYS = [
  "today",
  "yesterday",
  "startDate",
  "endDate",
  "timeZone",
  "runAt",
] as const;

const TEMPLATE_TOKEN_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

function normalizeTimeZone(raw: string | null | undefined): string {
  const candidate = raw?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: candidate });
    return candidate;
  } catch {
    return "UTC";
  }
}

function formatDateInTimeZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function buildSystemScheduleParams(
  now: Date,
  rawTimeZone?: string | null,
): Record<string, string> {
  const timeZone = normalizeTimeZone(rawTimeZone);
  const today = formatDateInTimeZone(now, timeZone);
  const yesterday = formatDateInTimeZone(
    new Date(now.getTime() - 24 * 60 * 60 * 1000),
    timeZone,
  );
  return {
    today,
    yesterday,
    startDate: yesterday,
    endDate: today,
    timeZone,
    runAt: now.toISOString(),
  };
}

export function parseScheduleParams(
  paramsJson: string | null | undefined,
): Record<string, string> {
  if (!paramsJson || !paramsJson.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(paramsJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const key = k.trim();
      if (!key) continue;
      if (typeof v === "string") {
        result[key] = v;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function findUnresolvedTemplateKeys(
  query: string,
  availableKeys: ReadonlySet<string>,
): string[] {
  const missing = new Set<string>();
  TEMPLATE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TEMPLATE_TOKEN_RE.exec(query)) !== null) {
    const key = match[1];
    if (!availableKeys.has(key)) {
      missing.add(key);
    }
  }
  return Array.from(missing);
}

export function validateScheduleTemplate(
  query: string,
  params?: Record<string, string> | null,
): { ok: true } | { ok: false; missingKeys: string[] } {
  const available = new Set<string>(SCHEDULE_SYSTEM_PARAM_KEYS);
  if (params) {
    for (const key of Object.keys(params)) {
      if (key.trim()) available.add(key.trim());
    }
  }
  const missingKeys = findUnresolvedTemplateKeys(query, available);
  return missingKeys.length === 0 ? { ok: true } : { ok: false, missingKeys };
}

/**
 * Expands `{{key}}` placeholders in a schedule prompt using built-in
 * timezone-aware system variables merged with per-schedule `params`.
 * Custom param values may reference built-in system variables once
 * (e.g. `{ "startDate": "{{yesterday}}" }`), with no recursive expansion.
 * Fails closed when any `{{key}}` placeholder remains unresolved.
 */
export function expandScheduleQueryTemplate(
  query: string,
  options?: {
    timeZone?: string | null;
    now?: Date;
    params?: Record<string, string> | null;
  },
): string {
  const now = options?.now ?? new Date();
  const systemVars = buildSystemScheduleParams(now, options?.timeZone);
  const merged: Record<string, string> = { ...systemVars };

  if (options?.params) {
    for (const [rawKey, rawVal] of Object.entries(options.params)) {
      const key = rawKey.trim();
      if (!key) continue;
      merged[key] = rawVal.replace(TEMPLATE_TOKEN_RE, (full, token: string) =>
        Object.prototype.hasOwnProperty.call(systemVars, token)
          ? systemVars[token]
          : full,
      );
    }
  }

  const missingKeys = new Set<string>();
  const expanded = query.replace(TEMPLATE_TOKEN_RE, (full, token: string) => {
    if (Object.prototype.hasOwnProperty.call(merged, token)) {
      return merged[token];
    }
    missingKeys.add(token);
    return full;
  });

  if (missingKeys.size > 0) {
    throw new Error(
      `Unresolved schedule template parameter(s): ${Array.from(missingKeys)
        .map((k) => `{{${k}}}`)
        .join(", ")}`,
    );
  }
  return expanded;
}

/**
 * Resolves a schedule row into a least-privilege ResearchJobPayload.
 * When `schedule.agentId` is bound, loads the active agent profile (whose
 * `rolePrompt` mirrors the latest published/rolled-back immutable version in
 * `prompt_versions`) and intersects its MCP scope with `effectiveRole`.
 * Fails closed if a bound agent has been deleted/disabled or if any `{{key}}`
 * template parameter is unresolved.
 */
export async function resolveScheduleJob(
  schedule: ResearchScheduleRow,
  now: Date = new Date(),
): Promise<ResolvedScheduleJob> {
  const effectiveRole = minAgentRole(schedule.role, schedule.createdByRole);
  const boundAgentId = schedule.agentId?.trim() || null;
  const resolvedQuery = expandScheduleQueryTemplate(schedule.query, {
    timeZone: schedule.timeZone,
    now,
    params: parseScheduleParams(schedule.paramsJson),
  });

  if (!boundAgentId) {
    return {
      job: {
        query: `[Schedule:${schedule.name}] ${resolvedQuery}`,
        maxSubAgents: schedule.maxSubAgents,
        mode: "live",
        role: effectiveRole,
        agentId: "deep-researcher",
        platform: "schedule",
        connectionId: schedule.id,
        allowedMcpServers: resolveAllowedMcpServers(effectiveRole),
      },
      resolvedQuery,
      effectiveRole,
      agentId: null,
      promptVersion: null,
    };
  }

  const agent = await getAgentProfileById(boundAgentId);
  if (!agent || !agent.enabled) {
    throw new Error(
      `Bound agent "${boundAgentId}" is missing or disabled for schedule "${schedule.name}".`,
    );
  }

  return {
    job: {
      query: `[Schedule:${schedule.name}] ${resolvedQuery}`,
      maxSubAgents: Math.min(schedule.maxSubAgents, agent.maxSubAgents),
      mode: "live",
      role: effectiveRole,
      agentId: agent.id,
      platform: "schedule",
      connectionId: schedule.id,
      allowedMcpServers: resolveRunMcpScope(
        effectiveRole,
        agent.allowedMcpServers,
      ),
      allowedTools: agent.allowedTools,
      allowedSkills: agent.skillIds,
      allowDynamicSubAgents: agent.allowDynamicSubAgents,
      rolePrompt: agent.rolePrompt,
      modelRole: agent.modelRole,
      tokenBudget: agent.tokenBudget,
    },
    resolvedQuery,
    effectiveRole,
    agentId: agent.id,
    promptVersion: agent.promptVersion,
  };
}
