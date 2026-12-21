import crypto from "node:crypto";
import { asc, desc, eq } from "drizzle-orm";
import type {
  Citation,
  CritiqueResult,
  ResearchPlan,
  ResearchReport,
} from "@/mastra/schemas/research";
import { db, ensureDbInitialized } from "./index";
import {
  researchCitations,
  researchRuns,
  researchSteps,
  type ResearchRunRow,
} from "./schema";

export type RunStatus = ResearchRunRow["status"];

export interface RunSummary {
  id: string;
  query: string;
  mode: "live" | "demo";
  status: RunStatus;
  maxSubAgents: number;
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
}): Promise<string> {
  await ensureDbInitialized();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await db.insert(researchRuns).values({
    id,
    query: input.query,
    mode: input.mode,
    status: "planning",
    maxSubAgents: input.maxSubAgents,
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
    .where(eq(researchRuns.id, runId));
}

export async function logResearchStep(input: {
  runId: string;
  stepName: "plan" | "researcher" | "critique" | "synthesize";
  subQueryId?: string;
  status: "running" | "done" | "failed";
  payload?: unknown;
}): Promise<void> {
  await ensureDbInitialized();
  await db.insert(researchSteps).values({
    id: crypto.randomUUID(),
    runId: input.runId,
    stepName: input.stepName,
    subQueryId: input.subQueryId ?? null,
    status: input.status,
    payloadJson:
      input.payload !== undefined ? JSON.stringify(input.payload) : null,
    createdAt: new Date().toISOString(),
  });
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

export async function listResearchRuns(limit = 20): Promise<RunSummary[]> {
  await ensureDbInitialized();
  const rows = await db
    .select()
    .from(researchRuns)
    .orderBy(desc(researchRuns.createdAt))
    .limit(limit);

  return rows.map((row) => {
    const report = safeJsonParse<ResearchReport>(row.reportJson);
    const critique = safeJsonParse<CritiqueResult>(row.critiqueJson);
    return {
      id: row.id,
      query: row.query,
      mode: row.mode,
      status: row.status,
      maxSubAgents: row.maxSubAgents,
      title: report?.title ?? null,
      score: critique?.score ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });
}

export async function getResearchRunById(
  runId: string,
): Promise<RunDetail | null> {
  await ensureDbInitialized();
  const [row] = await db
    .select()
    .from(researchRuns)
    .where(eq(researchRuns.id, runId))
    .limit(1);

  if (!row) return null;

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
