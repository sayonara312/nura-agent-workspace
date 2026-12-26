import crypto from "node:crypto";
import { Cron } from "croner";
import { and, asc, desc, eq, gte, lte, ne } from "drizzle-orm";
import {
  ActorForbiddenError,
  canReadRun,
  type ActorContext,
  type ThreadVisibility,
} from "@/mastra/auth/actor";
import type { AgentRole } from "@/mastra/auth/scopes";
import { sanitizeUntrustedContent } from "@/mastra/security/prompt-guard";
import type {
  Citation,
  CritiqueResult,
  ResearchPlan,
  ResearchReport,
} from "@/mastra/schemas/research";
import { db, ensureDbInitialized } from "./index";
import {
  agentLessons,
  researchCitations,
  researchRuns,
  researchSchedules,
  researchSteps,
  type AgentLessonRow,
  type ResearchRunRow,
  type ResearchScheduleRow,
} from "./schema";

export type RunStatus = ResearchRunRow["status"];

export interface RunSummary {
  id: string;
  query: string;
  mode: "live" | "demo";
  status: RunStatus;
  maxSubAgents: number;
  ownerUserId: string | null;
  role: AgentRole;
  visibility: ThreadVisibility;
  title: string | null;
  score: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunDetail extends RunSummary {
  plan: ResearchPlan | null;
  critique: CritiqueResult | null;
  report: ResearchReport | null;
  errorMessage: string | null;
  steps: Array<{
    id: string;
    stepName: "plan" | "researcher" | "critique" | "synthesize";
    subQueryId: string | null;
    status: "running" | "done" | "failed";
    payload: unknown;
    createdAt: string;
  }>;
  citations: Citation[];
}

function safeJsonParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function createResearchRun(input: {
  query: string;
  mode: "live" | "demo";
  maxSubAgents: number;
  ownerUserId?: string | null;
  role?: AgentRole;
  visibility?: ThreadVisibility;
}): Promise<string> {
  await ensureDbInitialized();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await db.insert(researchRuns).values({
    id,
    query: sanitizeUntrustedContent(input.query).sanitized,
    mode: input.mode,
    status: "queued",
    maxSubAgents: input.maxSubAgents,
    ownerUserId: input.ownerUserId ?? null,
    role: input.role ?? "viewer",
    visibility: input.visibility ?? "private",
    createdAt: now,
    updatedAt: now,
  });

  return id;
}

export async function updateRunCheckpoint(
  runId: string,
  patch: {
    status?: RunStatus;
    plan?: ResearchPlan;
    critique?: CritiqueResult;
    report?: ResearchReport;
    errorMessage?: string;
  },
): Promise<void> {
  await ensureDbInitialized();
  const now = new Date().toISOString();

  await db
    .update(researchRuns)
    .set({
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.plan ? { planJson: JSON.stringify(patch.plan) } : {}),
      ...(patch.critique ? { critiqueJson: JSON.stringify(patch.critique) } : {}),
      ...(patch.report ? { reportJson: JSON.stringify(patch.report) } : {}),
      ...(patch.errorMessage !== undefined
        ? { errorMessage: patch.errorMessage }
        : {}),
      updatedAt: now,
    })
    .where(and(eq(researchRuns.id, runId), ne(researchRuns.status, "cancelled")));
}

export async function logResearchStep(input: {
  runId: string;
  stepName: "plan" | "researcher" | "critique" | "synthesize";
  subQueryId?: string;
  status: "running" | "done" | "failed";
  payload?: unknown;
  idempotencyKey?: string;
}): Promise<void> {
  await ensureDbInitialized();
  const deterministicId =
    input.idempotencyKey ??
    `${input.runId}:${input.stepName}:${input.subQueryId ?? "main"}:${input.status}`;
  await db
    .insert(researchSteps)
    .values({
      id: deterministicId,
      runId: input.runId,
      stepName: input.stepName,
      subQueryId: input.subQueryId ?? null,
      status: input.status,
      payloadJson:
        input.payload !== undefined ? JSON.stringify(input.payload) : null,
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing();
}

export async function saveRunCitations(
  runId: string,
  citations: Citation[],
): Promise<void> {
  await ensureDbInitialized();
  if (citations.length === 0) return;

  for (const c of citations) {
    await db
      .insert(researchCitations)
      .values({
        id: `${runId}:${c.id}`,
        runId,
        citationId: c.id,
        title: c.title,
        url: c.url,
        snippet: c.snippet,
        publishedDate: c.publishedDate ?? null,
      })
      .onConflictDoNothing();
  }
}

export async function listResearchRuns(
  limit = 20,
  actor?: ActorContext,
): Promise<RunSummary[]> {
  await ensureDbInitialized();
  const rows = await db
    .select()
    .from(researchRuns)
    .orderBy(desc(researchRuns.createdAt))
    .limit(actor ? Math.min(limit * 4, 200) : limit);

  const visible = actor ? rows.filter((row) => canReadRun(actor, row)).slice(0, limit) : rows;
  return visible.map((row) => {
    const report = safeJsonParse<ResearchReport>(row.reportJson);
    const critique = safeJsonParse<CritiqueResult>(row.critiqueJson);
    return {
      id: row.id,
      query: row.query,
      mode: row.mode,
      status: row.status,
      maxSubAgents: row.maxSubAgents,
      ownerUserId: row.ownerUserId,
      role: row.role,
      visibility: row.visibility,
      title: report?.title ?? null,
      score: critique?.score ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });
}

export async function getResearchRunById(
  runId: string,
  actor?: ActorContext,
): Promise<RunDetail | null> {
  await ensureDbInitialized();
  const [row] = await db
    .select()
    .from(researchRuns)
    .where(eq(researchRuns.id, runId))
    .limit(1);

  if (!row) return null;
  if (actor && !canReadRun(actor, row)) {
    throw new ActorForbiddenError("run", runId);
  }

  const [steps, citations] = await Promise.all([
    db
      .select()
      .from(researchSteps)
      .where(eq(researchSteps.runId, runId))
      .orderBy(asc(researchSteps.createdAt)),
    db
      .select()
      .from(researchCitations)
      .where(eq(researchCitations.runId, runId))
      .orderBy(asc(researchCitations.citationId)),
  ]);

  const report = safeJsonParse<ResearchReport>(row.reportJson);
  const critique = safeJsonParse<CritiqueResult>(row.critiqueJson);
  const plan = safeJsonParse<ResearchPlan>(row.planJson);

  return {
    id: row.id,
    query: row.query,
    mode: row.mode,
    status: row.status,
    maxSubAgents: row.maxSubAgents,
    ownerUserId: row.ownerUserId,
    role: row.role,
    visibility: row.visibility,
    title: report?.title ?? null,
    score: critique?.score ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    plan,
    critique,
    report,
    errorMessage: row.errorMessage,
    steps: steps.map((s) => ({
      id: s.id,
      stepName: s.stepName,
      subQueryId: s.subQueryId,
      status: s.status,
      payload: safeJsonParse(s.payloadJson),
      createdAt: s.createdAt,
    })),
    citations: citations.map((c) => ({
      id: c.citationId,
      title: c.title,
      url: c.url,
      snippet: c.snippet,
      publishedDate: c.publishedDate ?? undefined,
    })),
  };
}

export async function deleteResearchRun(runId: string): Promise<boolean> {
  await ensureDbInitialized();
  const deleted = await db
    .delete(researchRuns)
    .where(eq(researchRuns.id, runId))
    .returning({ id: researchRuns.id });
  return deleted.length > 0;
}

export type LessonStatus = AgentLessonRow["status"];
export type LessonKind = AgentLessonRow["kind"];

function normalizeLessonField(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function normalizeLessonDedupKey(input: {
  domain: string;
  kind?: LessonKind;
  title: string;
  lessonRule: string;
}): string {
  return [
    normalizeLessonField(input.domain || "general"),
    normalizeLessonField(input.kind ?? "lesson"),
    normalizeLessonField(input.title),
    normalizeLessonField(input.lessonRule),
  ].join("||");
}

export async function createAgentLessonWithMeta(input: {
  domain: string;
  kind?: LessonKind;
  title: string;
  failurePattern: string;
  lessonRule: string;
  status?: LessonStatus;
  sourceRunId?: string | null;
}): Promise<{ lesson: AgentLessonRow; duplicate: boolean }> {
  await ensureDbInitialized();
  const normalizedDomain = input.domain.trim() || "general";
  const normalizedKind: LessonKind = input.kind ?? "lesson";
  const dedupKey = normalizeLessonDedupKey({
    domain: normalizedDomain,
    kind: normalizedKind,
    title: input.title,
    lessonRule: input.lessonRule,
  });

  const existingRows = await db
    .select()
    .from(agentLessons)
    .orderBy(desc(agentLessons.updatedAt));
  const match = existingRows.find(
    (row) => normalizeLessonDedupKey(row) === dedupKey,
  );
  if (match) {
    return { lesson: match, duplicate: true };
  }

  const now = new Date().toISOString();
  const row: AgentLessonRow = {
    id: crypto.randomUUID(),
    domain: normalizedDomain,
    kind: normalizedKind,
    title: input.title.trim(),
    failurePattern: input.failurePattern.trim(),
    lessonRule: input.lessonRule.trim(),
    status: input.status ?? "draft",
    sourceRunId: input.sourceRunId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(agentLessons).values(row);
  return { lesson: row, duplicate: false };
}

export async function createAgentLesson(input: {
  domain: string;
  kind?: LessonKind;
  title: string;
  failurePattern: string;
  lessonRule: string;
  status?: LessonStatus;
  sourceRunId?: string | null;
}): Promise<AgentLessonRow> {
  const { lesson } = await createAgentLessonWithMeta(input);
  return lesson;
}

export async function listAgentLessons(
  status?: LessonStatus,
  limit = 50,
): Promise<AgentLessonRow[]> {
  await ensureDbInitialized();
  if (status) {
    return db
      .select()
      .from(agentLessons)
      .where(eq(agentLessons.status, status))
      .orderBy(desc(agentLessons.updatedAt))
      .limit(limit);
  }
  return db
    .select()
    .from(agentLessons)
    .orderBy(desc(agentLessons.updatedAt))
    .limit(limit);
}

export const DEFAULT_LESSON_TTL_DAYS = 90;

/**
 * Progressive Disclosure: returns ONLY human-approved, non-expired lessons,
 * capped at `limit` so context windows never bloat or suffer from poisoned
 * drafts or stale rules (LLM04 / ASI06).
 */
export async function getApprovedLessonsForContext(
  limit = 5,
  maxAgeDays = DEFAULT_LESSON_TTL_DAYS,
  now: Date = new Date(),
): Promise<AgentLessonRow[]> {
  await ensureDbInitialized();
  const safeTtlDays =
    Number.isFinite(maxAgeDays) && maxAgeDays > 0
      ? maxAgeDays
      : DEFAULT_LESSON_TTL_DAYS;
  const cutoffIso = new Date(
    now.getTime() - safeTtlDays * 24 * 60 * 60 * 1000,
  ).toISOString();
  return db
    .select()
    .from(agentLessons)
    .where(
      and(
        eq(agentLessons.status, "approved"),
        gte(agentLessons.updatedAt, cutoffIso),
      ),
    )
    .orderBy(desc(agentLessons.updatedAt))
    .limit(limit);
}

export async function updateAgentLesson(
  id: string,
  patch: {
    domain?: string;
    kind?: LessonKind;
    title?: string;
    failurePattern?: string;
    lessonRule?: string;
    status?: LessonStatus;
  },
): Promise<AgentLessonRow | null> {
  await ensureDbInitialized();
  const updates: Partial<AgentLessonRow> = {
    updatedAt: new Date().toISOString(),
  };
  if (patch.domain !== undefined) updates.domain = patch.domain.trim() || "general";
  if (patch.kind !== undefined) updates.kind = patch.kind;
  if (patch.title !== undefined) updates.title = patch.title.trim();
  if (patch.failurePattern !== undefined) updates.failurePattern = patch.failurePattern.trim();
  if (patch.lessonRule !== undefined) updates.lessonRule = patch.lessonRule.trim();
  if (patch.status !== undefined) updates.status = patch.status;

  const [updated] = await db
    .update(agentLessons)
    .set(updates)
    .where(eq(agentLessons.id, id))
    .returning();
  return updated ?? null;
}

export async function updateAgentLessonStatus(
  id: string,
  status: LessonStatus,
): Promise<AgentLessonRow | null> {
  return updateAgentLesson(id, { status });
}

export async function deleteAgentLesson(id: string): Promise<boolean> {
  await ensureDbInitialized();
  const deleted = await db
    .delete(agentLessons)
    .where(eq(agentLessons.id, id))
    .returning({ id: agentLessons.id });
  return deleted.length > 0;
}

export function computeNextRunIso(
  cronExpression: string,
  timeZone: string,
  fromDate: Date = new Date(),
): string {
  const job = new Cron(cronExpression, { timezone: timeZone });
  const next = job.nextRun(fromDate);
  if (!next) {
    throw new Error(
      `Invalid or unreachable cron expression: "${cronExpression}" (${timeZone})`,
    );
  }
  return next.toISOString();
}

export async function createSchedule(input: {
  name: string;
  query: string;
  cronExpression: string;
  timeZone?: string;
  role?: AgentRole;
  createdByRole?: AgentRole;
  maxSubAgents?: number;
  agentId?: string | null;
  paramsJson?: string | null;
  enabled?: boolean;
}): Promise<ResearchScheduleRow> {
  await ensureDbInitialized();
  const now = new Date();
  const timeZone = input.timeZone?.trim() || "Asia/Ho_Chi_Minh";
  const nextRunAt = computeNextRunIso(input.cronExpression, timeZone, now);
  const role = input.role ?? "viewer";

  const row: ResearchScheduleRow = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    query: input.query.trim(),
    cronExpression: input.cronExpression.trim(),
    timeZone,
    role,
    createdByRole: input.createdByRole ?? role,
    maxSubAgents: input.maxSubAgents ?? 3,
    agentId: input.agentId?.trim() || null,
    paramsJson: input.paramsJson ?? null,
    enabled: input.enabled ?? true,
    lastRunAt: null,
    lastRunId: null,
    nextRunAt,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };

  await db.insert(researchSchedules).values(row);
  return row;
}

export async function listSchedules(): Promise<ResearchScheduleRow[]> {
  await ensureDbInitialized();
  return db
    .select()
    .from(researchSchedules)
    .orderBy(desc(researchSchedules.createdAt));
}

export async function getScheduleById(
  id: string,
): Promise<ResearchScheduleRow | null> {
  await ensureDbInitialized();
  const [row] = await db
    .select()
    .from(researchSchedules)
    .where(eq(researchSchedules.id, id))
    .limit(1);
  return row ?? null;
}

export async function getDueSchedules(
  nowIso: string = new Date().toISOString(),
): Promise<ResearchScheduleRow[]> {
  await ensureDbInitialized();
  return db
    .select()
    .from(researchSchedules)
    .where(
      and(
        eq(researchSchedules.enabled, true),
        lte(researchSchedules.nextRunAt, nowIso),
      ),
    );
}

export async function updateSchedule(
  id: string,
  patch: {
    enabled?: boolean;
    name?: string;
    query?: string;
    cronExpression?: string;
    timeZone?: string;
    role?: AgentRole;
    maxSubAgents?: number;
    agentId?: string | null;
    paramsJson?: string | null;
  },
): Promise<ResearchScheduleRow | null> {
  await ensureDbInitialized();
  const existing = await getScheduleById(id);
  if (!existing) return null;

  const cronExpression = patch.cronExpression ?? existing.cronExpression;
  const timeZone = patch.timeZone ?? existing.timeZone;
  const shouldRecompute =
    patch.cronExpression !== undefined ||
    patch.timeZone !== undefined ||
    (patch.enabled === true && !existing.enabled);

  const nextRunAt = shouldRecompute
    ? computeNextRunIso(cronExpression, timeZone, new Date())
    : existing.nextRunAt;

  const [updated] = await db
    .update(researchSchedules)
    .set({
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.query !== undefined ? { query: patch.query.trim() } : {}),
      cronExpression,
      timeZone,
      ...(patch.role !== undefined ? { role: patch.role } : {}),
      ...(patch.maxSubAgents !== undefined
        ? { maxSubAgents: patch.maxSubAgents }
        : {}),
      ...(patch.agentId !== undefined
        ? { agentId: patch.agentId?.trim() || null }
        : {}),
      ...(patch.paramsJson !== undefined
        ? { paramsJson: patch.paramsJson }
        : {}),
      nextRunAt,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(researchSchedules.id, id))
    .returning();

  return updated ?? null;
}

export async function markScheduleTriggered(
  schedule: ResearchScheduleRow,
  runId: string,
  triggeredAt: Date = new Date(),
): Promise<ResearchScheduleRow | null> {
  await ensureDbInitialized();
  const nextRunAt = computeNextRunIso(
    schedule.cronExpression,
    schedule.timeZone,
    triggeredAt,
  );
  const [updated] = await db
    .update(researchSchedules)
    .set({
      lastRunAt: triggeredAt.toISOString(),
      lastRunId: runId,
      nextRunAt,
      updatedAt: triggeredAt.toISOString(),
    })
    .where(eq(researchSchedules.id, schedule.id))
    .returning();
  return updated ?? null;
}

export async function deleteSchedule(id: string): Promise<boolean> {
  await ensureDbInitialized();
  const deleted = await db
    .delete(researchSchedules)
    .where(eq(researchSchedules.id, id))
    .returning({ id: researchSchedules.id });
  return deleted.length > 0;
}
