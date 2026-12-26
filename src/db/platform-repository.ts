import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import {
  ActorForbiddenError,
  canDeleteThread,
  canReadThread,
  canWriteThread,
  type ActorContext,
  type ThreadVisibility,
} from "@/mastra/auth/actor";
import type { AgentRole } from "@/mastra/auth/scopes";
import { db, ensureDbInitialized } from "./index";
import {
  agentProfiles,
  messages,
  promptVersions,
  skills,
  threads,
  type AgentProfileRow,
  type MessageRow,
  type PromptVersionRow,
  type SkillRow,
  type ThreadRow,
} from "./schema";

export interface PromptVersionRecord {
  id: string;
  agentId: string;
  version: number;
  rolePrompt: string;
  createdByRole: string;
  changeNote: string | null;
  gateStatus: PromptVersionRow["gateStatus"];
  createdAt: string;
}

export interface AgentProfileRecord {
  id: string;
  name: string;
  description: string;
  rolePrompt: string;
  modelRole: AgentProfileRow["modelRole"];
  tokenBudget: number;
  allowedMcpServers: string[];
  allowedTools: string[];
  skillIds: string[];
  allowDynamicSubAgents: boolean;
  maxSubAgents: number;
  promptVersion: number;
  enabled: boolean;
  isSystem: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SkillRecord {
  id: string;
  name: string;
  description: string;
  instructions: string;
  tags: string[];
  version: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadMessageRecord {
  id: string;
  threadId: string;
  sender: MessageRow["sender"];
  content: string;
  runId: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

function parseArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function toAgentRecord(row: AgentProfileRow): AgentProfileRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    rolePrompt: row.rolePrompt,
    modelRole: row.modelRole,
    tokenBudget: row.tokenBudget,
    allowedMcpServers: parseArray(row.allowedMcpServersJson),
    allowedTools: parseArray(row.allowedToolsJson),
    skillIds: parseArray(row.skillIdsJson),
    allowDynamicSubAgents: Boolean(row.allowDynamicSubAgents),
    maxSubAgents: Math.max(1, Math.min(5, Math.trunc(row.maxSubAgents ?? 5))),
    promptVersion: row.promptVersion,
    enabled: row.enabled,
    isSystem: row.isSystem,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSkillRecord(row: SkillRow): SkillRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    tags: parseArray(row.tagsJson),
    version: row.version,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toMessageRecord(row: MessageRow): ThreadMessageRecord {
  let meta: Record<string, unknown> | null = null;
  if (row.metaJson) {
    try {
      meta = JSON.parse(row.metaJson) as Record<string, unknown>;
    } catch {
      meta = null;
    }
  }
  return {
    id: row.id,
    threadId: row.threadId,
    sender: row.sender,
    content: row.content,
    runId: row.runId,
    meta,
    createdAt: row.createdAt,
  };
}

function slugifyId(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || crypto.randomUUID().slice(0, 8)
  );
}

// === Agent Profiles ===

export async function listAgentProfiles(): Promise<AgentProfileRecord[]> {
  await ensureDbInitialized();
  const rows = await db
    .select()
    .from(agentProfiles)
    .orderBy(desc(agentProfiles.isSystem), asc(agentProfiles.name));
  return rows.map(toAgentRecord);
}

export async function getAgentProfileById(
  id: string,
): Promise<AgentProfileRecord | null> {
  await ensureDbInitialized();
  const [row] = await db
    .select()
    .from(agentProfiles)
    .where(eq(agentProfiles.id, id))
    .limit(1);
  return row ? toAgentRecord(row) : null;
}

export async function createAgentProfile(input: {
  id?: string;
  name: string;
  description: string;
  rolePrompt: string;
  modelRole?: AgentProfileRow["modelRole"];
  tokenBudget?: number;
  allowedMcpServers?: string[];
  allowedTools?: string[];
  skillIds?: string[];
  allowDynamicSubAgents?: boolean;
  maxSubAgents?: number;
}): Promise<AgentProfileRecord> {
  await ensureDbInitialized();
  const now = new Date().toISOString();
  const id = input.id?.trim() ? slugifyId(input.id) : slugifyId(input.name);
  const clampedMaxSub = Math.max(1, Math.min(5, Math.trunc(input.maxSubAgents ?? 5)));
  const row: AgentProfileRow = {
    id,
    name: input.name.trim(),
    description: input.description.trim(),
    rolePrompt: input.rolePrompt.trim(),
    modelRole: input.modelRole ?? "researcher",
    tokenBudget: input.tokenBudget ?? 6000,
    allowedMcpServersJson: JSON.stringify(input.allowedMcpServers ?? []),
    allowedToolsJson: JSON.stringify(input.allowedTools ?? ["*"]),
    skillIdsJson: JSON.stringify(input.skillIds ?? []),
    allowDynamicSubAgents: input.allowDynamicSubAgents ?? true,
    maxSubAgents: clampedMaxSub,
    promptVersion: 1,
    enabled: true,
    isSystem: false,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(agentProfiles).values(row);
  await db
    .insert(promptVersions)
    .values({
      id: `${id}:v1`,
      agentId: id,
      version: 1,
      rolePrompt: row.rolePrompt,
      createdByRole: "admin",
      changeNote: "Initial prompt",
      gateStatus: "seed",
      createdAt: now,
    })
    .onConflictDoNothing();
  return toAgentRecord(row);
}

export async function updateAgentProfile(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    rolePrompt: string;
    modelRole: AgentProfileRow["modelRole"];
    tokenBudget: number;
    allowedMcpServers: string[];
    allowedTools: string[];
    skillIds: string[];
    allowDynamicSubAgents: boolean;
    maxSubAgents: number;
    enabled: boolean;
  }>,
): Promise<AgentProfileRecord | null> {
  await ensureDbInitialized();
  const existing = await getAgentProfileById(id);
  if (!existing) return null;

  const promptChanged =
    patch.rolePrompt !== undefined &&
    patch.rolePrompt.trim() !== existing.rolePrompt;
  const nextVersion = promptChanged
    ? existing.promptVersion + 1
    : existing.promptVersion;
  const now = new Date().toISOString();

  const [updated] = await db
    .update(agentProfiles)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description.trim() }
        : {}),
      ...(patch.rolePrompt !== undefined
        ? { rolePrompt: patch.rolePrompt.trim() }
        : {}),
      ...(patch.modelRole !== undefined ? { modelRole: patch.modelRole } : {}),
      ...(patch.tokenBudget !== undefined
        ? { tokenBudget: patch.tokenBudget }
        : {}),
      ...(patch.allowedMcpServers !== undefined
        ? { allowedMcpServersJson: JSON.stringify(patch.allowedMcpServers) }
        : {}),
      ...(patch.allowedTools !== undefined
        ? { allowedToolsJson: JSON.stringify(patch.allowedTools) }
        : {}),
      ...(patch.skillIds !== undefined
        ? { skillIdsJson: JSON.stringify(patch.skillIds) }
        : {}),
      ...(patch.allowDynamicSubAgents !== undefined
        ? { allowDynamicSubAgents: patch.allowDynamicSubAgents }
        : {}),
      ...(patch.maxSubAgents !== undefined
        ? { maxSubAgents: Math.max(1, Math.min(5, Math.trunc(patch.maxSubAgents))) }
        : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      promptVersion: nextVersion,
      updatedAt: now,
    })
    .where(eq(agentProfiles.id, id))
    .returning();

  if (updated && promptChanged) {
    await db
      .insert(promptVersions)
      .values({
        id: `${id}:v${nextVersion}`,
        agentId: id,
        version: nextVersion,
        rolePrompt: updated.rolePrompt,
        createdByRole: "system",
        changeNote: "Updated via agent profile",
        gateStatus: "passed",
        createdAt: now,
      })
      .onConflictDoNothing();
  }

  return updated ? toAgentRecord(updated) : null;
}

// === Immutable Prompt Versions ===

export async function listPromptVersions(
  agentId: string,
): Promise<PromptVersionRecord[]> {
  await ensureDbInitialized();
  const rows = await db
    .select()
    .from(promptVersions)
    .where(eq(promptVersions.agentId, agentId))
    .orderBy(desc(promptVersions.version));
  return rows.map((row) => ({
    id: row.id,
    agentId: row.agentId,
    version: row.version,
    rolePrompt: row.rolePrompt,
    createdByRole: row.createdByRole,
    changeNote: row.changeNote,
    gateStatus: row.gateStatus,
    createdAt: row.createdAt,
  }));
}

export async function publishPromptVersion(input: {
  agentId: string;
  rolePrompt: string;
  createdByRole: string;
  changeNote?: string | null;
  gateStatus?: PromptVersionRow["gateStatus"];
}): Promise<{ agent: AgentProfileRecord; version: PromptVersionRecord } | null> {
  await ensureDbInitialized();
  const existing = await getAgentProfileById(input.agentId);
  if (!existing) return null;

  const trimmed = input.rolePrompt.trim();
  const now = new Date().toISOString();
  const nextVersion = existing.promptVersion + 1;
  const gateStatus = input.gateStatus ?? "passed";

  const versionRow: PromptVersionRow = {
    id: `${existing.id}:v${nextVersion}`,
    agentId: existing.id,
    version: nextVersion,
    rolePrompt: trimmed,
    createdByRole: input.createdByRole,
    changeNote: input.changeNote?.trim() || null,
    gateStatus,
    createdAt: now,
  };

  await db.insert(promptVersions).values(versionRow);
  const [updated] = await db
    .update(agentProfiles)
    .set({
      rolePrompt: trimmed,
      promptVersion: nextVersion,
      updatedAt: now,
    })
    .where(eq(agentProfiles.id, existing.id))
    .returning();

  if (!updated) return null;
  return {
    agent: toAgentRecord(updated),
    version: {
      id: versionRow.id,
      agentId: versionRow.agentId,
      version: versionRow.version,
      rolePrompt: versionRow.rolePrompt,
      createdByRole: versionRow.createdByRole,
      changeNote: versionRow.changeNote,
      gateStatus: versionRow.gateStatus,
      createdAt: versionRow.createdAt,
    },
  };
}

export async function rollbackPromptVersion(input: {
  agentId: string;
  targetVersion: number;
  createdByRole: string;
}): Promise<{ agent: AgentProfileRecord; version: PromptVersionRecord } | null> {
  await ensureDbInitialized();
  const history = await listPromptVersions(input.agentId);
  const target = history.find((h) => h.version === input.targetVersion);
  if (!target) return null;

  return publishPromptVersion({
    agentId: input.agentId,
    rolePrompt: target.rolePrompt,
    createdByRole: input.createdByRole,
    changeNote: `Rollback to v${input.targetVersion}`,
    gateStatus: "rollback",
  });
}

export async function deleteAgentProfile(id: string): Promise<boolean> {
  await ensureDbInitialized();
  const existing = await getAgentProfileById(id);
  if (!existing || existing.isSystem) return false;
  const deleted = await db
    .delete(agentProfiles)
    .where(eq(agentProfiles.id, id))
    .returning({ id: agentProfiles.id });
  return deleted.length > 0;
}

// === Skills ===

export async function listSkills(): Promise<SkillRecord[]> {
  await ensureDbInitialized();
  const rows = await db.select().from(skills).orderBy(asc(skills.name));
  return rows.map(toSkillRecord);
}

export async function createSkill(input: {
  id?: string;
  name: string;
  description: string;
  instructions: string;
  tags?: string[];
}): Promise<SkillRecord> {
  await ensureDbInitialized();
  const now = new Date().toISOString();
  const id = input.id?.trim() ? slugifyId(input.id) : slugifyId(input.name);
  const row: SkillRow = {
    id,
    name: input.name.trim(),
    description: input.description.trim(),
    instructions: input.instructions.trim(),
    tagsJson: JSON.stringify(input.tags ?? []),
    version: 1,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(skills).values(row);
  return toSkillRecord(row);
}

export async function updateSkill(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    instructions: string;
    tags: string[];
    enabled: boolean;
  }>,
): Promise<SkillRecord | null> {
  await ensureDbInitialized();
  const [existing] = await db
    .select()
    .from(skills)
    .where(eq(skills.id, id))
    .limit(1);
  if (!existing) return null;

  const instructionsChanged =
    patch.instructions !== undefined &&
    patch.instructions.trim() !== existing.instructions;

  const [updated] = await db
    .update(skills)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description.trim() }
        : {}),
      ...(patch.instructions !== undefined
        ? { instructions: patch.instructions.trim() }
        : {}),
      ...(patch.tags !== undefined ? { tagsJson: JSON.stringify(patch.tags) } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      version: instructionsChanged ? existing.version + 1 : existing.version,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(skills.id, id))
    .returning();

  return updated ? toSkillRecord(updated) : null;
}

export async function deleteSkill(id: string): Promise<boolean> {
  await ensureDbInitialized();
  const deleted = await db
    .delete(skills)
    .where(eq(skills.id, id))
    .returning({ id: skills.id });
  return deleted.length > 0;
}

// === Multi-turn Threads & Messages ===

export async function createThread(input: {
  title: string;
  agentProfileId?: string | null;
  role?: AgentRole;
  ownerUserId?: string | null;
  teamId?: string | null;
  visibility?: ThreadVisibility;
  platform?: string;
  connectionId?: string | null;
  externalChannelId?: string | null;
  externalThreadId?: string | null;
  externalUserId?: string | null;
}): Promise<ThreadRow> {
  await ensureDbInitialized();
  const now = new Date().toISOString();
  const row: ThreadRow = {
    id: crypto.randomUUID(),
    title: input.title.trim().slice(0, 120) || "New thread",
    agentProfileId: input.agentProfileId ?? "deep-researcher",
    role: input.role ?? "viewer",
    ownerUserId: input.ownerUserId ?? null,
    teamId: input.teamId ?? null,
    visibility: input.visibility ?? "private",
    platform: input.platform?.trim() || "web",
    connectionId: input.connectionId ?? null,
    externalChannelId: input.externalChannelId ?? null,
    externalThreadId: input.externalThreadId ?? null,
    externalUserId: input.externalUserId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(threads).values(row);
  return row;
}

/**
 * Finds an existing cross-platform thread by `(connectionId, externalThreadId)`
 * or creates one idempotently so multi-turn replies share one thread.
 */
export async function findOrCreateExternalThread(input: {
  platform: string;
  connectionId: string;
  externalChannelId: string;
  externalThreadId: string;
  externalUserId?: string | null;
  ownerUserId?: string | null;
  teamId?: string | null;
  visibility?: ThreadVisibility;
  title: string;
  agentProfileId?: string | null;
  role?: AgentRole;
}): Promise<ThreadRow> {
  await ensureDbInitialized();
  const [existing] = await db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.connectionId, input.connectionId),
        eq(threads.externalThreadId, input.externalThreadId),
      ),
    )
    .limit(1);
  if (existing) return existing;

  const now = new Date().toISOString();
  const row: ThreadRow = {
    id: crypto.randomUUID(),
    title: input.title.trim().slice(0, 120) || `${input.platform} thread`,
    agentProfileId: input.agentProfileId ?? null,
    role: input.role ?? "viewer",
    ownerUserId: input.ownerUserId ?? input.externalUserId ?? null,
    teamId: input.teamId ?? null,
    visibility: input.visibility ?? "channel",
    platform: input.platform.trim() || "external",
    connectionId: input.connectionId,
    externalChannelId: input.externalChannelId,
    externalThreadId: input.externalThreadId,
    externalUserId: input.externalUserId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(threads).values(row).onConflictDoNothing();

  const [resolved] = await db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.connectionId, input.connectionId),
        eq(threads.externalThreadId, input.externalThreadId),
      ),
    )
    .limit(1);
  return resolved ?? row;
}

export interface ListThreadsFilter {
  limit?: number;
  platform?: string;
  agentProfileId?: string;
  visibility?: ThreadVisibility | "all";
  q?: string;
  actor?: ActorContext;
}

export async function listThreads(
  limitOrFilter: number | ListThreadsFilter = 40,
): Promise<ThreadRow[]> {
  await ensureDbInitialized();
  const filter: ListThreadsFilter =
    typeof limitOrFilter === "number" ? { limit: limitOrFilter } : limitOrFilter;
  const limit = Math.min(Math.max(filter.limit ?? 40, 1), 200);
  const conditions = [];

  if (filter.platform && filter.platform !== "all") {
    conditions.push(eq(threads.platform, filter.platform.trim().toLowerCase()));
  }
  if (filter.agentProfileId && filter.agentProfileId !== "all") {
    conditions.push(eq(threads.agentProfileId, filter.agentProfileId.trim()));
  }
  if (filter.visibility && filter.visibility !== "all") {
    conditions.push(eq(threads.visibility, filter.visibility));
  }
  const search = filter.q?.trim();
  if (search) {
    const pattern = `%${search.replace(/[%_]/g, "")}%`;
    const matchingMsgRows = await db
      .select({ threadId: messages.threadId })
      .from(messages)
      .where(like(messages.content, pattern))
      .limit(200);
    const msgThreadIds = Array.from(
      new Set(matchingMsgRows.map((r) => r.threadId)),
    );
    if (msgThreadIds.length > 0) {
      conditions.push(
        or(
          like(sql`lower(${threads.title})`, pattern.toLowerCase()),
          inArray(threads.id, msgThreadIds),
        ),
      );
    } else {
      conditions.push(like(sql`lower(${threads.title})`, pattern.toLowerCase()));
    }
  }

  const rows = await db
    .select()
    .from(threads)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(threads.updatedAt))
    .limit(filter.actor ? Math.min(limit * 4, 500) : limit);

  if (!filter.actor) return rows;
  return rows.filter((row) => canReadThread(filter.actor!, row)).slice(0, limit);
}

export async function getThreadWithMessages(
  threadId: string,
  actor?: ActorContext,
): Promise<{
  thread: ThreadRow;
  messages: ThreadMessageRecord[];
} | null> {
  await ensureDbInitialized();
  const [thread] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, threadId))
    .limit(1);
  if (!thread) return null;

  if (actor && !canReadThread(actor, thread)) {
    throw new ActorForbiddenError("thread", threadId);
  }

  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.threadId, threadId))
    .orderBy(asc(messages.createdAt));

  return { thread, messages: rows.map(toMessageRecord) };
}

export async function addThreadMessage(input: {
  threadId: string;
  sender: MessageRow["sender"];
  content: string;
  runId?: string | null;
  meta?: Record<string, unknown> | null;
}): Promise<ThreadMessageRecord> {
  await ensureDbInitialized();
  const now = new Date().toISOString();
  const row: MessageRow = {
    id: crypto.randomUUID(),
    threadId: input.threadId,
    sender: input.sender,
    content: input.content,
    runId: input.runId ?? null,
    metaJson: input.meta ? JSON.stringify(input.meta) : null,
    createdAt: now,
  };
  await db.insert(messages).values(row);
  await db
    .update(threads)
    .set({ updatedAt: now })
    .where(eq(threads.id, input.threadId));
  return toMessageRecord(row);
}

export async function updateThreadTitle(
  threadId: string,
  title: string,
  actor?: ActorContext,
): Promise<ThreadRow | null> {
  await ensureDbInitialized();
  const normalized = title.trim().slice(0, 120);
  if (!normalized) return null;
  if (actor) {
    const [existing] = await db
      .select()
      .from(threads)
      .where(eq(threads.id, threadId))
      .limit(1);
    if (!existing) return null;
    if (!canWriteThread(actor, existing)) {
      throw new ActorForbiddenError("thread", threadId);
    }
  }
  const [updated] = await db
    .update(threads)
    .set({ title: normalized, updatedAt: new Date().toISOString() })
    .where(eq(threads.id, threadId))
    .returning();
  return updated ?? null;
}

export async function deleteThread(
  threadId: string,
  actor?: ActorContext,
): Promise<boolean> {
  await ensureDbInitialized();
  if (actor) {
    const [existing] = await db
      .select()
      .from(threads)
      .where(eq(threads.id, threadId))
      .limit(1);
    if (!existing) return false;
    if (!canDeleteThread(actor, existing)) {
      throw new ActorForbiddenError("thread", threadId);
    }
  }
  const deleted = await db
    .delete(threads)
    .where(eq(threads.id, threadId))
    .returning({ id: threads.id });
  return deleted.length > 0;
}
