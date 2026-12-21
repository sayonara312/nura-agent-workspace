import { createStep, createWorkflow } from "@mastra/core/workflows";
import type { ToolsInput } from "@mastra/core/agent";
import { z } from "zod";
import {
  criticAgent,
  orchestratorAgent,
  researcherAgent,
  synthesizerAgent,
} from "../agents";
import { getApprovedLessonsForContext } from "@/db/repository";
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

async function runSingleResearcher(subQuery: SubQuery, mcpTools?: ToolsInput) {
  const hasMcp = mcpTools && Object.keys(mcpTools).length > 0;
  const prompt = [
    `Assigned Sub-Query ID: ${subQuery.id}`,
    `Question: ${subQuery.question}`,
    `Suggested Search Queries: ${subQuery.searchQueries.join(" | ")}`,
    `Rationale: ${subQuery.rationale}`,
    hasMcp
      ? `Internal MCP tools available: ${Object.keys(mcpTools).join(", ")}. Use them when internal Mattermost/GitLab context is relevant.`
      : `Execute up to 3 focused searches and return distilled findings with verified URLs.`,
  ].join("\n");

  const response = await researcherAgent.generate(prompt, {
    maxSteps: 6,
    ...(hasMcp ? { toolsets: { mcp: mcpTools } } : {}),
    structuredOutput: {
      schema: researcherOutputSchema,
    },
  });

  if (!response.object) {
    throw new Error(`Researcher ${subQuery.id} returned empty structured output`);
  }

  return response.object;
}

const planStep = createStep({
  id: "plan-research",
  inputSchema: workflowInputSchema,
  outputSchema: z.object({
    query: z.string(),
    plan: researchPlanSchema,
  }),
  execute: async ({ inputData }) => {
    const response = await orchestratorAgent.generate(
      `Research topic: ${inputData.query}\nMaximum parallel sub-queries: ${inputData.maxSubAgents}`,
      {
        structuredOutput: {
          schema: researchPlanSchema,
        },
      },
    );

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
      inputData.plan.subQueries.map((sq) => runSingleResearcher(sq)),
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
    const critiqueResponse = await criticAgent.generate(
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
    );

    const critique = critiqueResponse.object;
    if (!critique) {
      throw new Error("Critic failed to produce structured evaluation");
    }

    if (!critique.isSufficient && critique.followUpQueries.length > 0) {
      const extraResults = await Promise.all(
        critique.followUpQueries.slice(0, 2).map((sq) => runSingleResearcher(sq)),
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
    const response = await synthesizerAgent.generate(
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
    );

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

/**
 * Streaming runner for Next.js App Router SSE endpoints.
 * Emits granular step events so the UI can show parallel sub-agent progress in real time.
 */
export async function runDeepResearchWithEvents(
  query: string,
  maxSubAgents: number,
  emit: (event: ResearchStreamEvent) => void,
  options?: { allowedMcpServers?: string[] },
): Promise<ResearchReport> {
  const now = () => new Date().toISOString();

  emit({
    type: "status",
    step: "plan",
    message: "Lead Orchestrator is decomposing your query into parallel tracks…",
    timestamp: now(),
  });

  const approvedLessons = await getApprovedLessonsForContext(5).catch(() => []);
  const lessonsBlock =
    approvedLessons.length > 0
      ? `\n\nApproved lessons from previous runs (follow strictly):\n${approvedLessons
          .map((l, idx) => `${idx + 1}. [${l.domain}] ${l.lessonRule}`)
          .join("\n")}`
      : "";

  const planRes = await orchestratorAgent.generate(
    `Research topic: ${query}\nMaximum parallel sub-queries: ${maxSubAgents}${lessonsBlock}`,
    { structuredOutput: { schema: researchPlanSchema } },
  );

  if (!planRes.object) {
    throw new Error("Orchestrator failed to generate a research plan.");
  }

  const plan = {
    ...planRes.object,
    subQueries: planRes.object.subQueries.slice(0, maxSubAgents),
  };
  emit({ type: "plan", data: plan, timestamp: now() });

  const scopedServers = options?.allowedMcpServers;
  const mcpDiscovery =
    Array.isArray(scopedServers) && scopedServers.length === 0
      ? { tools: {}, activeIds: [] as string[], skipped: [], errors: {} }
      : await discoverMcpTools(scopedServers);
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
      emit({
        type: "researcher_start",
        subQueryId: sq.id,
        question: sq.question,
        timestamp: now(),
      });
      const res = await runSingleResearcher(sq, mcpTools);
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

  emit({
    type: "status",
    step: "critique",
    message: "Critic Agent is auditing findings for gaps and citation accuracy…",
    timestamp: now(),
  });

  const critiqueRes = await criticAgent.generate(
    JSON.stringify(
      {
        objective: plan.objective,
        scope: plan.scope,
        findings: store.findings,
        citationsCount: store.citations.length,
      },
      null,
      2,
    ),
    { structuredOutput: { schema: critiqueResultSchema } },
  );

  if (critiqueRes.object) {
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
      const followUps = critiqueRes.object.followUpQueries.slice(0, 2);
      emit({
        type: "status",
        step: "refine",
        message: `Running ${followUps.length} follow-up researcher(s) to close gaps…`,
        timestamp: now(),
      });

      const round2Results = await Promise.all(
        followUps.map(async (sq) => {
          emit({
            type: "researcher_start",
            subQueryId: sq.id,
            question: sq.question,
            timestamp: now(),
          });
          const res = await runSingleResearcher(sq);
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

  emit({
    type: "status",
    step: "synthesize",
    message: "Synthesizer Agent is compiling the cited report…",
    timestamp: now(),
  });

  const reportRes = await synthesizerAgent.generate(
    JSON.stringify(
      {
        originalQuery: query,
        objective: plan.objective,
        findings: store.findings,
        citations: store.citations,
        critiqueNotes: critiqueRes.object
          ? {
              strengths: critiqueRes.object.strengths,
              gaps: critiqueRes.object.gaps,
            }
          : null,
      },
      null,
      2,
    ),
    { structuredOutput: { schema: researchReportSchema } },
  );

  if (!reportRes.object) {
    throw new Error("Synthesizer failed to produce a research report.");
  }

  const allowedUrls = new Set(store.citations.map((c) => c.url));
  const verifiedCitations = reportRes.object.citations.filter((c) =>
    allowedUrls.has(c.url),
  );

  const finalReport: ResearchReport = {
    ...reportRes.object,
    citations:
      verifiedCitations.length > 0 ? verifiedCitations : store.citations,
  };

  emit({ type: "report", data: finalReport, mode: "live", timestamp: now() });
  return finalReport;
}
