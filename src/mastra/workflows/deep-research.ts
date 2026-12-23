import { createStep, createWorkflow } from "@mastra/core/workflows";
import type { ToolsInput } from "@mastra/core/agent";
import { z } from "zod";
import {
  criticAgent,
  orchestratorAgent,
  researcherAgent,
  synthesizerAgent,
} from "../agents";
import { executeWithRoutingChain } from "../models/runner";
import { AGENT_ROLES, type AgentRoleKey } from "../models/config";
import {
  checkGoalDrift,
  sanitizeUntrustedContent,
} from "../security/prompt-guard";
import { getApprovedLessonsForContext } from "@/db/repository";
import {
  CONTEXT_BUDGETS,
  assembleContextBlocks,
  compactFindingsForBudget,
  estimateTokens,
  type AgentRoleBudgetKey,
} from "../context/assembler";
import { discoverMcpTools } from "../mcp/registry";
import {
  citationSchema,
  critiqueResultSchema,
  findingSchema,
  researchPlanSchema,
  researchReportSchema,
  researcherOutputSchema,
  type Citation,
  type Finding,
  type ResearchReport,
  type ResearchStreamEvent,
  type SubQuery,
} from "../schemas/research";
import {
  collectToolSources,
  detectRecencyHours,
  reconcileSources,
  restoreCitations,
} from "./source-reconcile";

const workflowInputSchema = z.object({
  query: z.string().min(3),
  maxSubAgents: z.number().int().min(1).max(5).default(3),
});

const researchStoreSchema = z.object({
  query: z.string(),
  plan: researchPlanSchema,
  findings: z.array(findingSchema),
  citations: z.array(citationSchema),
  summaries: z.array(
    z.object({
      subQueryId: z.string(),
      summary: z.string(),
    }),
  ),
});

function mergeCitations(
  results: Array<{
    subQueryId: string;
    summary: string;
    findings: Finding[];
    citations: Citation[];
  }>,
  existingCitations: Citation[] = [],
  existingFindings: Finding[] = [],
) {
  const urlToId = new Map<string, string>();
  const citations: Citation[] = [...existingCitations];
  for (const c of citations) {
    urlToId.set(c.url, c.id);
  }

  const findings: Finding[] = [...existingFindings];
  const summaries: Array<{ subQueryId: string; summary: string }> = [];

  for (const res of results) {
    const localToGlobal = new Map<string, string>();
    for (const c of res.citations) {
      let globalId = urlToId.get(c.url);
      if (!globalId) {
        globalId = `C${citations.length + 1}`;
        urlToId.set(c.url, globalId);
        citations.push({ ...c, id: globalId });
      }
      localToGlobal.set(c.id, globalId);
    }

    for (const f of res.findings) {
      const mappedIds = Array.from(
        new Set(
          f.citationIds
            .map((id) => localToGlobal.get(id))
            .filter((id): id is string => Boolean(id)),
        ),
      );
      if (mappedIds.length > 0) {
        findings.push({ ...f, citationIds: mappedIds });
      }
    }

    summaries.push({ subQueryId: res.subQueryId, summary: res.summary });
  }

  return { citations, findings, summaries };
}

type StepUsageReport = {
  agentRole: "orchestrator" | "researcher" | "critic" | "synthesizer";
  model: string;
  inputTokens: number;
  outputTokens: number;
  source: "provider" | "estimated";
};

function extractUsageTokens(
  response: unknown,
  fallbackInput: number,
  fallbackOutput: number,
): { inputTokens: number; outputTokens: number; source: "provider" | "estimated" } {
  const usage =
    response && typeof response === "object"
      ? (response as { usage?: Record<string, unknown> }).usage
      : undefined;
  const rawIn = usage?.inputTokens ?? usage?.promptTokens;
  const rawOut = usage?.outputTokens ?? usage?.completionTokens;
  if (
    typeof rawIn === "number" &&
    Number.isFinite(rawIn) &&
    rawIn >= 0 &&
    typeof rawOut === "number" &&
    Number.isFinite(rawOut) &&
    rawOut >= 0
  ) {
    return {
      inputTokens: Math.round(rawIn),
      outputTokens: Math.round(rawOut),
      source: "provider",
    };
  }
  return {
    inputTokens: fallbackInput,
    outputTokens: fallbackOutput,
    source: "estimated",
  };
}

async function runSingleResearcher(
  subQuery: SubQuery,
  mcpTools?: ToolsInput,
  runtimeCtx?: {
    runId?: string;
    actorRole?: string;
    stepsUsed?: number;
    onUsage?: (usage: StepUsageReport) => void;
    rolePrompt?: string;
    modelRole?: AgentRoleKey;
    recencyHours?: number;
  },
) {
  const hasMcp = mcpTools && Object.keys(mcpTools).length > 0;
  const prompt = [
    ...(runtimeCtx?.rolePrompt ? [`Agent Role: ${runtimeCtx.rolePrompt}`] : []),
    `Assigned Sub-Query ID: ${subQuery.id}`,
    `Question: ${subQuery.question}`,
    `Suggested Search Queries: ${subQuery.searchQueries.join(" | ")}`,
    `Rationale: ${subQuery.rationale}`,
    ...(runtimeCtx?.recencyHours
      ? [`Only sources published in the last ${runtimeCtx.recencyHours} hours are accepted: search with topic="news" and days=1.`]
      : []),
    hasMcp
      ? `Internal MCP tools available: ${Object.keys(mcpTools).join(", ")}. Use them when internal Mattermost/GitLab context is relevant.`
      : `Execute up to 3 focused searches and return distilled findings with verified URLs.`,
  ].join("\n");

  const exec = await executeWithRoutingChain({
    role: "researcher",
    chainRole: runtimeCtx?.modelRole,
    runId: runtimeCtx?.runId,
    actorRole: runtimeCtx?.actorRole,
    stepsUsed: runtimeCtx?.stepsUsed,
    execute: () =>
      researcherAgent.generate(prompt, {
        maxSteps: 6,
        ...(hasMcp ? { toolsets: { mcp: mcpTools } } : {}),
        structuredOutput: {
          schema: researcherOutputSchema,
        },
      }),
  });
  const response = exec.value;

  if (!response.object) {
    throw new Error(`Researcher ${subQuery.id} returned empty structured output`);
  }

  const researcherUsage = extractUsageTokens(
    response,
    estimateTokens(prompt),
    estimateTokens(JSON.stringify(response.object)),
  );
  runtimeCtx?.onUsage?.({
    agentRole: "researcher",
    model: exec.model,
    ...researcherUsage,
  });

  const checked = reconcileSources(response.object, collectToolSources(response), {
    recencyHours: runtimeCtx?.recencyHours,
  });
  if (checked.rewritten + checked.unverified + checked.stale > 0) {
    console.warn(
      `[sources] ${subQuery.id}: restored ${checked.rewritten}, unverified ${checked.unverified}, outside window ${checked.stale}`,
    );
  }

  return checked.output;
}

const planStep = createStep({
  id: "plan-research",
  inputSchema: workflowInputSchema,
  outputSchema: z.object({
    query: z.string(),
    plan: researchPlanSchema,
  }),
  execute: async ({ inputData }) => {
    const exec = await executeWithRoutingChain({
      role: "orchestrator",
      execute: () =>
        orchestratorAgent.generate(
          `Research topic: ${inputData.query}\nMaximum parallel sub-queries: ${inputData.maxSubAgents}`,
          {
            structuredOutput: {
              schema: researchPlanSchema,
            },
          },
        ),
    });
    const response = exec.value;

    if (!response.object) {
      throw new Error("Orchestrator failed to generate a research plan");
    }

    return {
      query: inputData.query,
      plan: {
        ...response.object,
        subQueries: response.object.subQueries.slice(0, inputData.maxSubAgents),
      },
    };
  },
});

const parallelResearchStep = createStep({
  id: "parallel-research",
  inputSchema: z.object({
    query: z.string(),
    plan: researchPlanSchema,
  }),
  outputSchema: researchStoreSchema,
  execute: async ({ inputData }) => {
    const settled = await Promise.all(
      inputData.plan.subQueries.map((sq) =>
        runSingleResearcher(sq, undefined, {
          recencyHours: detectRecencyHours(inputData.query),
        }),
      ),
    );
    const merged = mergeCitations(settled);
    return {
      query: inputData.query,
      plan: inputData.plan,
      findings: merged.findings,
      citations: merged.citations,
      summaries: merged.summaries,
    };
  },
});

const critiqueStep = createStep({
  id: "critique-and-refine",
  inputSchema: researchStoreSchema,
  outputSchema: researchStoreSchema.extend({
    critique: critiqueResultSchema,
  }),
  execute: async ({ inputData }) => {
    const exec = await executeWithRoutingChain({
      role: "critic",
      execute: () =>
        criticAgent.generate(
          JSON.stringify(
            {
              objective: inputData.plan.objective,
              scope: inputData.plan.scope,
              findings: inputData.findings,
              citationsCount: inputData.citations.length,
            },
            null,
            2,
          ),
          {
            structuredOutput: {
              schema: critiqueResultSchema,
            },
          },
        ),
    });
    const critiqueResponse = exec.value;

    const critique = critiqueResponse.object;
    if (!critique) {
      throw new Error("Critic failed to produce structured evaluation");
    }

    if (!critique.isSufficient && critique.followUpQueries.length > 0) {
      const extraResults = await Promise.all(
        critique.followUpQueries.slice(0, 2).map((sq) =>
          runSingleResearcher(sq, undefined, {
            recencyHours: detectRecencyHours(inputData.query),
          }),
        ),
      );
      const merged = mergeCitations(
        extraResults,
        inputData.citations,
        inputData.findings,
      );
      return {
        ...inputData,
        findings: merged.findings,
        citations: merged.citations,
        summaries: [...inputData.summaries, ...merged.summaries],
        critique,
      };
    }

    return { ...inputData, critique };
  },
});

const synthesizeStep = createStep({
  id: "synthesize-report",
  inputSchema: researchStoreSchema.extend({
    critique: critiqueResultSchema,
  }),
  outputSchema: researchReportSchema,
  execute: async ({ inputData }) => {
    const exec = await executeWithRoutingChain({
      role: "synthesizer",
      execute: () =>
        synthesizerAgent.generate(
          JSON.stringify(
            {
              originalQuery: inputData.query,
              objective: inputData.plan.objective,
              findings: inputData.findings,
              citations: inputData.citations,
              critiqueNotes: {
                strengths: inputData.critique.strengths,
                gaps: inputData.critique.gaps,
              },
            },
            null,
            2,
          ),
          {
            structuredOutput: {
              schema: researchReportSchema,
            },
          },
        ),
    });
    const response = exec.value;

    if (!response.object) {
      throw new Error("Synthesizer failed to produce a research report");
    }

    // Hard verification: ensure report only returns citations that actually exist in our store
    const allowedUrls = new Set(inputData.citations.map((c) => c.url));
    const verifiedCitations = response.object.citations.filter((c) =>
      allowedUrls.has(c.url),
    );

    return {
      ...response.object,
      citations:
        verifiedCitations.length > 0 ? verifiedCitations : inputData.citations,
    };
  },
});

export const deepResearchWorkflow = createWorkflow({
  id: "deep-research-workflow",
  inputSchema: workflowInputSchema,
  outputSchema: researchReportSchema,
})
  .then(planStep)
  .then(parallelResearchStep)
  .then(critiqueStep)
  .then(synthesizeStep)
  .commit();

export class RunCancelledError extends Error {
  readonly runId?: string;

  constructor(runId?: string, message = "Research run was cancelled") {
    super(message);
    this.name = "RunCancelledError";
    this.runId = runId;
  }
}

/**
 * Streaming runner for Next.js App Router SSE endpoints.
 * Emits granular step events so the UI can show parallel sub-agent progress in real time.
 */
export async function runDeepResearchWithEvents(
  query: string,
  maxSubAgents: number,
  emit: (event: ResearchStreamEvent) => void,
  options?: {
    allowedMcpServers?: string[];
    runId?: string;
    actorRole?: string;
    onUsage?: (usage: StepUsageReport) => void;
    /** Agent instructions added to the planner, researcher and synthesizer. */
    rolePrompt?: string;
    /** Model routing chain for the researcher step. */
    modelRole?: AgentRoleKey;
    /** Ceiling on each step's context input, under `CONTEXT_BUDGETS`. */
    tokenBudget?: number;
    /** AbortSignal triggered by local kill-switch (`abortLocalRun`). */
    signal?: AbortSignal;
    /** DB/external cancellation check executed before each workflow step. */
    isCancelled?: () => Promise<boolean> | boolean;
  },
): Promise<ResearchReport> {
  const now = () => new Date().toISOString();
  const ensureNotCancelled = async () => {
    if (options?.signal?.aborted) {
      throw new RunCancelledError(options?.runId);
    }
    if (options?.isCancelled && (await options.isCancelled())) {
      throw new RunCancelledError(options?.runId);
    }
  };
  let stepsUsed = 0;
  const nextStepCount = () => {
    stepsUsed += 1;
    return stepsUsed;
  };

  // The payload may arrive from an external queue, so check what it carries.
  const rolePrompt = sanitizeUntrustedContent(options?.rolePrompt?.trim() ?? "").sanitized;
  const modelRole = AGENT_ROLES.find((r) => r === options?.modelRole);
  const recencyHours = detectRecencyHours(query);
  const budgetFor = (step: AgentRoleBudgetKey) => {
    const cap = options?.tokenBudget;
    return typeof cap === "number" && cap > 0
      ? Math.min(CONTEXT_BUDGETS[step], cap)
      : CONTEXT_BUDGETS[step];
  };
  // Required, so a small budget trims the elastic blocks and never the role.
  const roleBlocks = rolePrompt
    ? [
        {
          id: "agent-role",
          label: "Agent Role",
          content: rolePrompt,
          priority: 100,
          required: true,
        },
      ]
    : [];

  await ensureNotCancelled();

  emit({
    type: "status",
    step: "plan",
    message: "Lead Orchestrator is decomposing your query into parallel tracks…",
    timestamp: now(),
  });

  await ensureNotCancelled();

  const approvedLessons = await getApprovedLessonsForContext(5).catch(() => []);
  const orchestratorCtx = assembleContextBlocks(
    [
      ...roleBlocks,
      {
        id: "task",
        label: "Research Request",
        content: `Research topic: ${query}\nMaximum parallel sub-queries: ${maxSubAgents}`,
        priority: 100,
        required: true,
      },
      ...(approvedLessons.length > 0
        ? [
            {
              id: "approved-lessons",
              label: "Approved Lessons (follow strictly)",
              content: approvedLessons
                .map((l, idx) => `${idx + 1}. [${l.domain}] ${l.lessonRule}`)
                .join("\n"),
              priority: 80,
            },
          ]
        : []),
    ],
    budgetFor("orchestrator"),
  );

  emit({
    type: "status",
    step: "plan",
    message: `Lead Orchestrator planning (${orchestratorCtx.estimatedTokens}/${orchestratorCtx.maxTokens} tok, ${orchestratorCtx.utilizationPct}%)…`,
    timestamp: now(),
  });

  await ensureNotCancelled();

  const planExec = await executeWithRoutingChain({
    role: "orchestrator",
    runId: options?.runId,
    actorRole: options?.actorRole,
    stepsUsed: nextStepCount(),
    execute: () =>
      orchestratorAgent.generate(orchestratorCtx.text, {
        structuredOutput: { schema: researchPlanSchema },
      }),
  });
  const planRes = planExec.value;

  if (!planRes.object) {
    throw new Error("Orchestrator failed to generate a research plan.");
  }

  const planUsage = extractUsageTokens(
    planRes,
    orchestratorCtx.estimatedTokens,
    estimateTokens(JSON.stringify(planRes.object)),
  );
  options?.onUsage?.({
    agentRole: "orchestrator",
    model: planExec.model,
    ...planUsage,
  });

  const plan = {
    ...planRes.object,
    subQueries: planRes.object.subQueries.slice(0, maxSubAgents),
  };
  emit({ type: "plan", data: plan, timestamp: now() });

  await ensureNotCancelled();

  const scopedServers = options?.allowedMcpServers;
  const mcpDiscovery =
    Array.isArray(scopedServers) && scopedServers.length === 0
      ? { tools: {}, activeIds: [] as string[], skipped: [], errors: {}, close: async () => {} }
      : await discoverMcpTools(scopedServers);
  try {
    const mcpTools = mcpDiscovery.tools;
    const mcpNote =
      mcpDiscovery.activeIds.length > 0
        ? ` (+ MCP: ${mcpDiscovery.activeIds.join(", ")})`
        : "";

    emit({
      type: "status",
      step: "research",
      message: `Running ${plan.subQueries.length} isolated sub-researchers in parallel${mcpNote}…`,
      timestamp: now(),
    });

    const round1Results = await Promise.all(
      plan.subQueries.map(async (sq) => {
        await ensureNotCancelled();
        emit({
          type: "researcher_start",
          subQueryId: sq.id,
          question: sq.question,
          timestamp: now(),
        });
        const res = await runSingleResearcher(sq, mcpTools, {
          runId: options?.runId,
          actorRole: options?.actorRole,
          stepsUsed: nextStepCount(),
          onUsage: options?.onUsage,
          rolePrompt,
          modelRole,
          recencyHours,
        });
        emit({
          type: "researcher_done",
          subQueryId: sq.id,
          summary: res.summary,
          findingsCount: res.findings.length,
          citationsCount: res.citations.length,
          timestamp: now(),
        });
        return res;
      }),
    );

    let store = mergeCitations(round1Results);

    const criticFindings = compactFindingsForBudget(
      store.findings,
      Math.floor(budgetFor("critic") * 0.75),
    );
    const criticCtx = assembleContextBlocks(
      [
        {
          id: "objective",
          label: "Objective & Scope",
          content: `Objective: ${plan.objective}\nScope: ${plan.scope}\nTotal citations: ${store.citations.length}`,
          priority: 100,
          required: true,
        },
        {
          id: "findings",
          label: `Collected Findings (compacted: ${criticFindings.compactedCount}, dropped: ${criticFindings.droppedCount})`,
          content: JSON.stringify(criticFindings.findings, null, 2),
          priority: 90,
          required: true,
        },
      ],
      budgetFor("critic"),
    );

    emit({
      type: "status",
      step: "critique",
      message: `Critic Agent auditing findings (${criticCtx.estimatedTokens}/${criticCtx.maxTokens} tok, ${criticCtx.utilizationPct}%)…`,
      timestamp: now(),
    });

    await ensureNotCancelled();

    const critiqueExec = await executeWithRoutingChain({
      role: "critic",
      runId: options?.runId,
      actorRole: options?.actorRole,
      stepsUsed: nextStepCount(),
      execute: () =>
        criticAgent.generate(criticCtx.text, {
          structuredOutput: { schema: critiqueResultSchema },
        }),
    });
    const critiqueRes = critiqueExec.value;

    if (critiqueRes.object) {
      const criticUsage = extractUsageTokens(
        critiqueRes,
        criticCtx.estimatedTokens,
        estimateTokens(JSON.stringify(critiqueRes.object)),
      );
      options?.onUsage?.({
        agentRole: "critic",
        model: critiqueExec.model,
        ...criticUsage,
      });
      emit({
        type: "critique",
        data: critiqueRes.object,
        round: 1,
        timestamp: now(),
      });

      if (
        !critiqueRes.object.isSufficient &&
        critiqueRes.object.followUpQueries.length > 0
      ) {
        await ensureNotCancelled();
        const followUps = critiqueRes.object.followUpQueries
          .slice(0, 2)
          .filter((sq) => {
            const drift = checkGoalDrift(
              plan.objective,
              `${sq.question} ${sq.rationale} ${sq.searchQueries.join(" ")}`,
            );
            if (drift.drifted) {
              emit({
                type: "status",
                step: "goal_guard",
                message: `Blocked follow-up query "${sq.id}" due to goal-drift/injection signal (${drift.reasons.join(", ")}).`,
                timestamp: now(),
              });
              return false;
            }
            return true;
          });
        if (followUps.length === 0) {
          emit({
            type: "status",
            step: "goal_guard",
            message: "No safe follow-up queries remained after goal-drift check.",
            timestamp: now(),
          });
        } else {
        emit({
          type: "status",
          step: "refine",
          message: `Running ${followUps.length} follow-up researcher(s) to close gaps…`,
          timestamp: now(),
        });

        const round2Results = await Promise.all(
          followUps.map(async (sq) => {
            await ensureNotCancelled();
            emit({
              type: "researcher_start",
              subQueryId: sq.id,
              question: sq.question,
              timestamp: now(),
            });
            const res = await runSingleResearcher(sq, mcpTools, {
              runId: options?.runId,
              actorRole: options?.actorRole,
              stepsUsed: nextStepCount(),
              onUsage: options?.onUsage,
              rolePrompt,
              modelRole,
              recencyHours,
            });
            emit({
              type: "researcher_done",
              subQueryId: sq.id,
              summary: res.summary,
              findingsCount: res.findings.length,
              citationsCount: res.citations.length,
              timestamp: now(),
            });
            return res;
          }),
        );

        store = mergeCitations(round2Results, store.citations, store.findings);
        }
      }
    }

    if (recencyHours && store.citations.length === 0) {
      throw new Error(
        `No verified source published in the last ${recencyHours} hours.`,
      );
    }

    const synthFindings = compactFindingsForBudget(
      store.findings,
      Math.floor(budgetFor("synthesizer") * 0.55),
    );
    const synthCtx = assembleContextBlocks(
      [
        ...roleBlocks,
        {
          id: "objective",
          label: "Report Objective",
          content: `Original Query: ${query}\nObjective: ${plan.objective}`,
          priority: 100,
          required: true,
        },
        {
          id: "citations",
          label: "Verified Citations Store (cite ONLY these IDs)",
          content: JSON.stringify(store.citations, null, 2),
          priority: 95,
          required: true,
        },
        {
          id: "findings",
          label: `Distilled Findings (compacted: ${synthFindings.compactedCount}, dropped: ${synthFindings.droppedCount})`,
          content: JSON.stringify(synthFindings.findings, null, 2),
          priority: 90,
          required: true,
        },
        ...(critiqueRes.object
          ? [
              {
                id: "critique-notes",
                label: "Critic Notes",
                content: JSON.stringify(
                  {
                    strengths: critiqueRes.object.strengths,
                    gaps: critiqueRes.object.gaps,
                  },
                  null,
                  2,
                ),
                priority: 60,
              },
            ]
          : []),
      ],
      budgetFor("synthesizer"),
    );

    emit({
      type: "status",
      step: "synthesize",
      message: `Synthesizer compiling report (${synthCtx.estimatedTokens}/${synthCtx.maxTokens} tok, ${synthCtx.utilizationPct}%)…`,
      timestamp: now(),
    });

    await ensureNotCancelled();

    const reportExec = await executeWithRoutingChain({
      role: "synthesizer",
      runId: options?.runId,
      actorRole: options?.actorRole,
      stepsUsed: nextStepCount(),
      execute: () =>
        synthesizerAgent.generate(synthCtx.text, {
          structuredOutput: { schema: researchReportSchema },
        }),
    });
    const reportRes = reportExec.value;

    if (!reportRes.object) {
      throw new Error("Synthesizer failed to produce a research report.");
    }

    const synthUsage = extractUsageTokens(
      reportRes,
      synthCtx.estimatedTokens,
      estimateTokens(JSON.stringify(reportRes.object)),
    );
    options?.onUsage?.({
      agentRole: "synthesizer",
      model: reportExec.model,
      ...synthUsage,
    });

    const verifiedCitations = restoreCitations(
      reportRes.object.citations,
      store.citations,
    );

    const finalReport: ResearchReport = {
      ...reportRes.object,
      citations:
        verifiedCitations.length > 0 ? verifiedCitations : store.citations,
    };

    await ensureNotCancelled();

    emit({ type: "report", data: finalReport, mode: "live", timestamp: now() });
    return finalReport;
  } finally {
    await mcpDiscovery.close();
  }
}
