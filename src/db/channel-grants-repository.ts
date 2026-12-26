import crypto from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { ChannelPlatform } from "@/mastra/auth/capabilities";
import type { AgentRole } from "@/mastra/auth/scopes";
import { db, ensureDbInitialized } from "./index";
import { channelGrants, type ChannelGrantRow } from "./schema";

export const CORE_DEFAULT_CHANNEL_GRANT_IDS = new Set([
  "web_default",
  "api_research",
  "mattermost_default",
  "telegram_default",
  "webhook_default",
  "schedule_default",
]);

/**
 * Returns true when a database error represents a SQLite/libsql PRIMARY KEY
 * or UNIQUE constraint violation.
 */
export function isSqliteUniqueConstraintError(err: unknown): boolean {
  const candidates: unknown[] = [err];
  if (err && typeof err === "object" && "cause" in err) {
    candidates.push((err as { cause?: unknown }).cause);
  }
  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { code?: unknown; message?: unknown };
    const code = typeof rec.code === "string" ? rec.code : "";
    if (
      code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
      code === "SQLITE_CONSTRAINT_UNIQUE" ||
      code === "SQLITE_CONSTRAINT"
    ) {
      return true;
    }
    const msg = typeof rec.message === "string" ? rec.message : "";
    if (/UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(msg)) {
      return true;
    }
  }
  return false;
}

export interface ChannelGrantRecord {
  id: string;
  name: string;
  platform: ChannelPlatform;
  connectionId: string | null;
  scopeLabel: string;
  userId: string | null;
  teamId: string | null;
  defaultRole: AgentRole;
  allowedAgents: string[];
  allowedMcpServers: string[];
  allowedTools: string[];
  allowedSkills: string[];
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export class ChannelGrantVersionConflictError extends Error {
  readonly statusCode = 409;
  readonly grantId: string;
  readonly expectedVersion: number;
  readonly currentVersion: number;

  constructor(grantId: string, expectedVersion: number, currentVersion: number) {
    super(
      `Channel grant "${grantId}" version conflict: expected v${expectedVersion}, current is v${currentVersion}. Reload and retry.`,
    );
    this.name = "ChannelGrantVersionConflictError";
    this.grantId = grantId;
    this.expectedVersion = expectedVersion;
    this.currentVersion = currentVersion;
  }
}

function cleanStringArray(values: readonly string[] | undefined): string[] {
  if (!values) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const id = String(raw).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function parseArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? cleanStringArray(parsed.map(String)) : [];
  } catch {
    return [];
  }
}

function slugifyGrantId(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || `grant_${crypto.randomUUID().slice(0, 8)}`
  );
}

function toGrantRecord(row: ChannelGrantRow): ChannelGrantRecord {
  return {
    id: row.id,
    name: row.name,
    platform: row.platform as ChannelPlatform,
    connectionId: row.connectionId,
    scopeLabel: row.scopeLabel,
    userId: row.userId,
    teamId: row.teamId,
    defaultRole: row.defaultRole,
    allowedAgents: parseArray(row.allowedAgentsJson),
    allowedMcpServers: parseArray(row.allowedMcpServersJson),
    allowedTools: parseArray(row.allowedToolsJson),
    allowedSkills: parseArray(row.allowedSkillsJson),
    enabled: row.enabled,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function normOpt(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export async function listChannelGrants(): Promise<ChannelGrantRecord[]> {
  await ensureDbInitialized();
  const rows = await db
    .select()
    .from(channelGrants)
    .orderBy(asc(channelGrants.platform), asc(channelGrants.id));
  return rows.map(toGrantRecord);
}

export async function getChannelGrantById(
  id: string,
): Promise<ChannelGrantRecord | null> {
  await ensureDbInitialized();
  const [row] = await db
    .select()
    .from(channelGrants)
    .where(eq(channelGrants.id, id))
    .limit(1);
  return row ? toGrantRecord(row) : null;
}

export async function findEffectiveChannelGrant(match: {
  platform: ChannelPlatform;
  connectionId?: string | null;
  userId?: string | null;
  teamId?: string | null;
}): Promise<ChannelGrantRecord | null> {
  await ensureDbInitialized();
  const platform = match.platform.trim().toLowerCase();
  const connId = normOpt(match.connectionId);
  const userId = normOpt(match.userId);
  const teamId = normOpt(match.teamId)?.toLowerCase() ?? null;

  const rows = await db
    .select()
    .from(channelGrants)
    .where(eq(channelGrants.platform, platform));

  let best: { score: number; id: string; record: ChannelGrantRecord } | null = null;

  for (const row of rows) {
    const rowConn = normOpt(row.connectionId);
    const rowUser = normOpt(row.userId);
    const rowTeam = normOpt(row.teamId)?.toLowerCase() ?? null;

    if (rowConn !== null && rowConn !== connId) continue;
    if (rowUser !== null && rowUser !== userId) continue;
    if (rowTeam !== null && rowTeam !== teamId) continue;

    let score = 0;
    if (rowConn !== null && rowConn === connId) score += 8;
    if (rowUser !== null && rowUser === userId) score += 4;
    if (rowTeam !== null && rowTeam === teamId) score += 2;
    if (rowConn === null && rowUser === null && rowTeam === null) score = 1;

    if (
      !best ||
      score > best.score ||
      (score === best.score && row.id.localeCompare(best.id) < 0)
    ) {
      best = { score, id: row.id, record: toGrantRecord(row) };
    }
  }

  return best ? best.record : null;
}

export async function createChannelGrant(input: {
  id?: string;
  name: string;
  platform: ChannelPlatform;
  connectionId?: string | null;
  scopeLabel?: string;
  userId?: string | null;
  teamId?: string | null;
  defaultRole?: AgentRole;
  allowedAgents: string[];
  allowedMcpServers: string[];
  allowedTools: string[];
  allowedSkills: string[];
  enabled?: boolean;
}): Promise<ChannelGrantRecord> {
  await ensureDbInitialized();
  const now = new Date().toISOString();
  const id = input.id?.trim()
    ? slugifyGrantId(input.id)
    : slugifyGrantId(`${input.platform}_${input.name}`);

  const row: ChannelGrantRow = {
    id,
    name: input.name.trim(),
    platform: input.platform.trim().toLowerCase(),
    connectionId: normOpt(input.connectionId),
    scopeLabel: (input.scopeLabel ?? "").trim(),
    userId: normOpt(input.userId),
    teamId: normOpt(input.teamId),
    defaultRole: input.defaultRole ?? "viewer",
    allowedAgentsJson: JSON.stringify(cleanStringArray(input.allowedAgents)),
    allowedMcpServersJson: JSON.stringify(cleanStringArray(input.allowedMcpServers)),
    allowedToolsJson: JSON.stringify(cleanStringArray(input.allowedTools)),
    allowedSkillsJson: JSON.stringify(cleanStringArray(input.allowedSkills)),
    enabled: input.enabled ?? true,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };

  await db.insert(channelGrants).values(row);
  return toGrantRecord(row);
}

export async function updateChannelGrant(
  id: string,
  patch: Partial<{
    name: string;
    platform: ChannelPlatform;
    connectionId: string | null;
    scopeLabel: string;
    userId: string | null;
    teamId: string | null;
    defaultRole: AgentRole;
    allowedAgents: string[];
    allowedMcpServers: string[];
    allowedTools: string[];
    allowedSkills: string[];
    enabled: boolean;
  }>,
  expectedVersion: number,
): Promise<ChannelGrantRecord | null> {
  await ensureDbInitialized();
  const now = new Date().toISOString();

  const updateFields: Partial<ChannelGrantRow> = {
    version: expectedVersion + 1,
    updatedAt: now,
  };
  if (patch.name !== undefined) updateFields.name = patch.name.trim();
  if (patch.platform !== undefined) {
    updateFields.platform = patch.platform.trim().toLowerCase();
  }
  if (patch.connectionId !== undefined) {
    updateFields.connectionId = normOpt(patch.connectionId);
  }
  if (patch.scopeLabel !== undefined) updateFields.scopeLabel = patch.scopeLabel.trim();
  if (patch.userId !== undefined) updateFields.userId = normOpt(patch.userId);
  if (patch.teamId !== undefined) updateFields.teamId = normOpt(patch.teamId);
  if (patch.defaultRole !== undefined) updateFields.defaultRole = patch.defaultRole;
  if (patch.allowedAgents !== undefined) {
    updateFields.allowedAgentsJson = JSON.stringify(
      cleanStringArray(patch.allowedAgents),
    );
  }
  if (patch.allowedMcpServers !== undefined) {
    updateFields.allowedMcpServersJson = JSON.stringify(
      cleanStringArray(patch.allowedMcpServers),
    );
  }
  if (patch.allowedTools !== undefined) {
    updateFields.allowedToolsJson = JSON.stringify(
      cleanStringArray(patch.allowedTools),
    );
  }
  if (patch.allowedSkills !== undefined) {
    updateFields.allowedSkillsJson = JSON.stringify(
      cleanStringArray(patch.allowedSkills),
    );
  }
  if (patch.enabled !== undefined) updateFields.enabled = patch.enabled;

  const [updated] = await db
    .update(channelGrants)
    .set(updateFields)
    .where(and(eq(channelGrants.id, id), eq(channelGrants.version, expectedVersion)))
    .returning();

  if (updated) {
    return toGrantRecord(updated);
  }

  const [existing] = await db
    .select({ id: channelGrants.id, version: channelGrants.version })
    .from(channelGrants)
    .where(eq(channelGrants.id, id))
    .limit(1);

  if (!existing) return null;
  throw new ChannelGrantVersionConflictError(id, expectedVersion, existing.version);
}

export async function deleteChannelGrant(id: string): Promise<boolean> {
  await ensureDbInitialized();
  const deleted = await db
    .delete(channelGrants)
    .where(eq(channelGrants.id, id))
    .returning({ id: channelGrants.id });
  return deleted.length > 0;
}
