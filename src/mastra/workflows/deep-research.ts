import { createStep, createWorkflow } from "@mastra/core/workflows";
import type { ToolsInput } from "@mastra/core/agent";
import { z } from "zod";
import {
  createScopedResearcherAgent,
  criticAgent,
  orchestratorAgent,
  researcherAgent,
  synthesizerAgent,
} from "../agents";
import {
  BUILTIN_TOOL_IDS,
  CapabilityDeniedError,
  attenuateSubAgentCapabilities,
  buildCapabilityAuditDetail,
  buildSubAgentAuditDetail,
  hasClampedCapabilities,
  resolveEffectiveCapabilities,
  type ChannelPlatform,
  type EffectiveCapabilities,
  type SubAgentCapabilitiesResult,
} from "../auth/capabilities";
import { appendAuditLog } from "@/db/governance-repository";
import { webScrapeTool, webSearchTool } from "../tools/web-search";
import { executeStructuredWithRoutingChain } from "../models/runner";
import { BudgetExceededError } from "../governance/budget";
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
import { discoverMcpTools, type McpDiscoveredTool } from "../mcp/registry";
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
  type ResearcherOutput,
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

const failedBranchSchema = z.object({
  subQueryId: z.string(),
  question: z.string(),
  error: z.string(),
});

export type FailedResearchBranch = z.infer<typeof failedBranchSchema>;

function formatFailedBranchLimitation(branch: FailedResearchBranch): string {
  const shortErr = branch.error.replace(/\s+/g, " ").trim().slice(0, 220);
  return `Sub-query "${branch.subQueryId}" (${branch.question.slice(0, 120)}) failed and was excluded: ${shortErr}`;
}

export async function runResearchersFaultTolerant(
  subQueries: SubQuery[],
  runOne: (sq: SubQuery) => Promise<ResearcherOutput>,
  options?: {
    allowAllFailed?: boolean;
    onFailure?: (sq: SubQuery, errorMessage: string) => void;
  },
): Promise<{ succeeded: ResearcherOutput[]; failed: FailedResearchBranch[] }> {
  const settled = await Promise.allSettled(
    subQueries.map((sq) => runOne(sq)),
  );

  const succeeded: ResearcherOutput[] = [];
  const failed: FailedResearchBranch[] = [];

  for (let i = 0; i < settled.length; i += 1) {
    const result = settled[i];
    const sq = subQueries[i];
    if (result.status === "fulfilled") {
      succeeded.push(result.value);
      continue;
    }

    const reason = result.reason;
    if (reason instanceof RunCancelledError || reason instanceof BudgetExceededError) {
      throw reason;
    }

    const message =
      reason instanceof Error ? reason.message : String(reason ?? "Unknown error");
    failed.push({
      subQueryId: sq.id,
      question: sq.question,
      error: message,
    });
    options?.onFailure?.(sq, message);
  }

  if (
    succeeded.length === 0 &&
    failed.length > 0 &&
    !options?.allowAllFailed
  ) {
    const summary = failed
      .map((f) => `${f.subQueryId}: ${f.error}`)
      .join(" | ");
    throw new Error(
      `All ${failed.length} researcher branch(es) failed: ${summary}`,
    );
  }

  return { succeeded, failed };
}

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
  failedBranches: z.array(failedBranchSchema).default([]),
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

export interface ScopedSkillInput {
  id: string;
  name: string;
  version: number;
  instructions: string;
}

export interface SubAgentRuntimeBundle {
  subCaps: SubAgentCapabilitiesResult;
  scopedBuiltinTools: ToolsInput;
  scopedMcpTools: ToolsInput;
  scopedSkills: ScopedSkillInput[];
  hasClamped: boolean;
}

function resolveMcpToolServerId(
  namespacedName: string,
  detailMap: Map<string, McpDiscoveredTool>,
  activeIds: readonly string[],
): string | null {
  const detail = detailMap.get(namespacedName);
  if (detail) return detail.serverId;
  const sorted = [...activeIds].sort((a, b) => b.length - a.length);
  for (const id of sorted) {
    if (namespacedName.startsWith(`${id}_`)) return id;
  }
  return null;
}

/**
 * Pure, testable runtime attenuation helper enforcing:
 *   effective(subAgent) ⊆ effective(mainAgent) ∩ user/team ∩ channel ∩ role
 *
 * Physically strips disallowed built-in tools, MCP tools, and skills before
 * they can ever reach a sub-researcher LLM context.
 */
export function resolveSubAgentRuntimeBundle(input: {
  parentCapabilities: EffectiveCapabilities;
  subAgentId: string;
  requestedMcpServers?: string[];
  requestedTools?: string[];
  requestedSkills?: string[];
  allBuiltinTools?: Record<string, { id?: string }>;
  mcpTools?: Record<string, unknown>;
  mcpToolDetails?: McpDiscoveredTool[];
  mcpActiveIds?: string[];
  loadedSkills?: ScopedSkillInput[];
}): SubAgentRuntimeBundle {
  const subCaps = attenuateSubAgentCapabilities({
    parent: input.parentCapabilities,
    subAgentId: input.subAgentId,
    requestedMcpServers: input.requestedMcpServers,
    requestedTools: input.requestedTools,
    requestedSkills: input.requestedSkills,
  });

  if (!subCaps.allowed) {
    return {
      subCaps,
      scopedBuiltinTools: {},
      scopedMcpTools: {},
      scopedSkills: [],
      hasClamped: true,
    };
  }

  const allBuiltins =
    input.allBuiltinTools ??
    ({
      webSearchTool,
      webScrapeTool,
    } as Record<string, { id?: string }>);
  const allowAllTools = subCaps.allowedTools.includes("*");
  const allowedToolSet = new Set(subCaps.allowedTools);
  const scopedBuiltinTools: Record<string, unknown> = {};
  for (const [key, tool] of Object.entries(allBuiltins)) {
    const toolId = typeof tool?.id === "string" ? tool.id : key;
    if (allowAllTools || allowedToolSet.has(toolId) || allowedToolSet.has(key)) {
      scopedBuiltinTools[key] = tool;
    }
  }

  const allowAllMcp = subCaps.allowedMcpServers.includes("*");
  const allowedMcpSet = new Set(subCaps.allowedMcpServers);
  const detailMap = new Map<string, McpDiscoveredTool>(
    (input.mcpToolDetails ?? []).map((d) => [d.namespacedName, d]),
  );
  const activeIds = input.mcpActiveIds ?? [];
  const scopedMcpTools: Record<string, unknown> = {};
  for (const [namespacedName, tool] of Object.entries(input.mcpTools ?? {})) {
    const serverId = resolveMcpToolServerId(namespacedName, detailMap, activeIds);
    if (allowAllMcp || (serverId && allowedMcpSet.has(serverId))) {
      scopedMcpTools[namespacedName] = tool;
    }
  }

  const allowAllSkills = subCaps.allowedSkills.includes("*");
  const allowedSkillSet = new Set(subCaps.allowedSkills);
  const scopedSkills = (input.loadedSkills ?? []).filter(
    (s) => allowAllSkills || allowedSkillSet.has(s.id),
  );

  return {
    subCaps,
    scopedBuiltinTools: scopedBuiltinTools as ToolsInput,
    scopedMcpTools: scopedMcpTools as ToolsInput,
    scopedSkills,
    hasClamped: hasClampedCapabilities(subCaps.clampedItems),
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
    builtinTools?: ToolsInput;
    skills?: ScopedSkillInput[];
  },
) {
  const hasMcp = mcpTools && Object.keys(mcpTools).length > 0;
  const skillBlock =
    runtimeCtx?.skills && runtimeCtx.skills.length > 0
      ? runtimeCtx.skills
          .map((s) => `### Skill: ${s.name} (v${s.version})\n${s.instructions.trim()}`)
          .join("\n\n")
      : "";
  const builtinTools: ToolsInput =
    runtimeCtx?.builtinTools ?? ({ webSearchTool, webScrapeTool } as ToolsInput);
  const builtinKeys = Object.keys(builtinTools);
  const hasFullDefaultBuiltins =
    builtinKeys.length === 2 &&
    "webSearchTool" in builtinTools &&
    "webScrapeTool" in builtinTools;
  // Reuse the shared `researcherAgent` when no built-in tool was stripped so
  // runtime stubs remain compatible; physically instantiate a scoped Agent
  // whenever any built-in tool is attenuated.
  const scopedAgent = hasFullDefaultBuiltins
    ? researcherAgent
    : createScopedResearcherAgent(builtinTools, subQuery.id);
  const prompt = [
    ...(runtimeCtx?.rolePrompt ? [`Agent Role: ${runtimeCtx.rolePrompt}`] : []),
    ...(skillBlock ? [skillBlock] : []),
    `Assigned Sub-Query ID: ${subQuery.id}`,
    `Question: ${subQuery.question}`,
    `Suggested Search Queries: ${subQuery.searchQueries.join(" | ")}`,
    `Rationale: ${subQuery.rationale}`,
    ...(runtimeCtx?.recencyHours
      ? [`Only sources published in the last ${runtimeCtx.recencyHours} hours are accepted: search with topic="news" and days=1.`]
      : []),
    hasMcp
      ? `Internal MCP tools available: ${Object.keys(mcpTools).join(", ")}. Use them when internal Mattermost/GitLab context is relevant.`
      : Object.keys(builtinTools).length > 0
        ? `Execute up to 3 focused searches and return distilled findings with verified URLs.`
        : `No search tools are permitted for this scope; report findings strictly from provided context and mark gaps clearly.`,
  ].join("\n");

  const exec = await executeStructuredWithRoutingChain({
    role: "researcher",
    chainRole: runtimeCtx?.modelRole,
    label: `Researcher ${subQuery.id}`,
    runId: runtimeCtx?.runId,
    actorRole: runtimeCtx?.actorRole,
    stepsUsed: runtimeCtx?.stepsUsed,
    execute: () =>
      scopedAgent.generate(prompt, {
        maxSteps: 6,
        ...(hasMcp ? { toolsets: { mcp: mcpTools } } : {}),
        structuredOutput: {
          schema: researcherOutputSchema,
        },
      }),
  });
  const response = exec.value.raw;
  const output = exec.value.object;

  const researcherUsage = extractUsageTokens(
    response,
    estimateTokens(prompt),
    estimateTokens(JSON.stringify(output)),
  );
  runtimeCtx?.onUsage?.({
    agentRole: "researcher",
    model: exec.model,
    ...researcherUsage,
  });

  const checked = reconcileSources(output, collectToolSources(response), {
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
    const exec = await executeStructuredWithRoutingChain({
      role: "orchestrator",
      label: "Orchestrator",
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
    const planObj = exec.value.object;

    return {
      query: inputData.query,
      plan: {
        ...planObj,
        subQueries: planObj.subQueries.slice(0, inputData.maxSubAgents),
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
    const batch = await runResearchersFaultTolerant(
      inputData.plan.subQueries,
      (sq) =>
        runSingleResearcher(sq, undefined, {
          recencyHours: detectRecencyHours(inputData.query),
        }),
      {
        onFailure: (sq, error) => {
          console.warn(`[research] ${sq.id} failed: ${error}`);
        },
      },
    );
    const merged = mergeCitations(batch.succeeded);
    return {
      query: inputData.query,
      plan: inputData.plan,
      findings: merged.findings,
      citations: merged.citations,
      summaries: merged.summaries,
      failedBranches: batch.failed,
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
    const exec = await executeStructuredWithRoutingChain({
      role: "critic",
      label: "Critic",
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
    const critique = exec.value.object;

    if (!critique.isSufficient && critique.followUpQueries.length > 0) {
      const batch = await runResearchersFaultTolerant(
        critique.followUpQueries.slice(0, 2),
        (sq) =>
          runSingleResearcher(sq, undefined, {
            recencyHours: detectRecencyHours(inputData.query),
          }),
        {
          allowAllFailed: true,
          onFailure: (sq, error) => {
            console.warn(`[refine] ${sq.id} failed: ${error}`);
          },
        },
      );
      const merged = mergeCitations(
        batch.succeeded,
        inputData.citations,
        inputData.findings,
      );
      return {
        ...inputData,
        findings: merged.findings,
        citations: merged.citations,
        summaries: [...inputData.summaries, ...merged.summaries],
        failedBranches: [...inputData.failedBranches, ...batch.failed],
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
    const exec = await executeStructuredWithRoutingChain({
      role: "synthesizer",
      label: "Synthesizer",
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
    const reportObj = exec.value.object;

    // Hard verification: ensure report only returns citations that actually exist in our store
    const allowedUrls = new Set(inputData.citations.map((c) => c.url));
    const verifiedCitations = reportObj.citations.filter((c) =>
      allowedUrls.has(c.url),
    );
    const failureLimitations = inputData.failedBranches.map(
      formatFailedBranchLimitation,
    );

    return {
      ...reportObj,
      limitations: [...reportObj.limitations, ...failureLimitations],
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
    capabilities?: EffectiveCapabilities;
    agentId?: string;
    platform?: ChannelPlatform;
    connectionId?: string;
    allowedMcpServers?: string[];
    allowedTools?: string[];
    allowedSkills?: string[];
    allowDynamicSubAgents?: boolean;
    loadedSkills?: ScopedSkillInput[];
    auditLog?: typeof appendAuditLog;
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
  const auditLog = options?.auditLog ?? appendAuditLog;

  // Hard capability choke-point at workflow boundary (zero bypass even if called directly)
  const parentCapabilities: EffectiveCapabilities =
    options?.capabilities ??
    resolveEffectiveCapabilities({
      actor: { role: options?.actorRole ?? "viewer" },
      channel: {
        platform: options?.platform ?? "web",
        ...(options?.connectionId ? { connectionId: options.connectionId } : {}),
      },
      agent: {
        id: options?.agentId ?? "deep-researcher",
        enabled: true,
        requestedMcpServers:
          options?.allowedMcpServers ??
          (options?.actorRole === "admin" ? ["*"] : []),
        requestedTools: options?.allowedTools ?? [...BUILTIN_TOOL_IDS],
        requestedSkills: options?.allowedSkills ?? ["*"],
        allowDynamicSubAgents: options?.allowDynamicSubAgents ?? true,
        maxSubAgents,
      },
    });

  if (!parentCapabilities.allowed) {
    await auditLog({
      actorRole: parentCapabilities.effectiveRole,
      action: "workflow.capability_denied",
      targetType: "agent",
      targetId: parentCapabilities.agentId || "unknown",
      detail: {
        ...(options?.runId ? { runId: options.runId } : {}),
        ...buildCapabilityAuditDetail(parentCapabilities),
      },
    }).catch(() => {});
    throw new CapabilityDeniedError(parentCapabilities);
  }

  const effectiveMaxSubAgents = parentCapabilities.allowDynamicSubAgents
    ? Math.max(1, Math.min(maxSubAgents, parentCapabilities.maxSubAgents))
    : 1;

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
        content: `Research topic: ${query}\nMaximum parallel sub-queries: ${effectiveMaxSubAgents}`,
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

  const planExec = await executeStructuredWithRoutingChain({
    role: "orchestrator",
    label: "Orchestrator",
    runId: options?.runId,
    actorRole: options?.actorRole,
    stepsUsed: nextStepCount(),
    execute: () =>
      orchestratorAgent.generate(orchestratorCtx.text, {
        structuredOutput: { schema: researchPlanSchema },
      }),
  });
  const planRes = planExec.value.raw;
  const planObj = planExec.value.object;

  const planUsage = extractUsageTokens(
    planRes,
    orchestratorCtx.estimatedTokens,
    estimateTokens(JSON.stringify(planObj)),
  );
  options?.onUsage?.({
    agentRole: "orchestrator",
    model: planExec.model,
    ...planUsage,
  });

  const plan = {
    ...planObj,
    subQueries: planObj.subQueries.slice(0, effectiveMaxSubAgents),
  };
  emit({ type: "plan", data: plan, timestamp: now() });

  await ensureNotCancelled();

  const scopedServers = parentCapabilities.allowedMcpServers.includes("*")
    ? options?.allowedMcpServers
    : parentCapabilities.allowedMcpServers;
  const mcpDiscovery =
    Array.isArray(scopedServers) && scopedServers.length === 0
      ? {
          tools: {},
          toolDetails: [] as McpDiscoveredTool[],
          activeIds: [] as string[],
          skipped: [],
          errors: {},
          close: async () => {},
        }
      : await discoverMcpTools(scopedServers);
  try {
    const mcpTools = mcpDiscovery.tools;
    const mcpToolDetails =
      "toolDetails" in mcpDiscovery && Array.isArray(mcpDiscovery.toolDetails)
        ? mcpDiscovery.toolDetails
        : [];
    const mcpNote =
      mcpDiscovery.activeIds.length > 0
        ? ` (+ MCP: ${mcpDiscovery.activeIds.join(", ")})`
        : "";

    // In Round 1, when dynamic sub-agent spawning is disabled, execute the single
    // capped primary track directly using parentCapabilities (never extra spawns).
    const round1ParentCapabilities: EffectiveCapabilities =
      parentCapabilities.allowDynamicSubAgents
        ? parentCapabilities
        : { ...parentCapabilities, allowDynamicSubAgents: true };

    emit({
      type: "status",
      step: "research",
      message: `Running ${plan.subQueries.length} isolated sub-researchers in parallel${mcpNote}…`,
      timestamp: now(),
    });

    const failedBranches: FailedResearchBranch[] = [];
    const round1Batch = await runResearchersFaultTolerant(
      plan.subQueries,
      async (sq) => {
        await ensureNotCancelled();
        const bundle = resolveSubAgentRuntimeBundle({
          parentCapabilities: round1ParentCapabilities,
          subAgentId: sq.id,
          mcpTools,
          mcpToolDetails,
          mcpActiveIds: mcpDiscovery.activeIds,
          loadedSkills: options?.loadedSkills,
        });
        if (bundle.hasClamped) {
          await auditLog({
            actorRole: parentCapabilities.effectiveRole,
            action: "workflow.sub_agent_attenuated",
            targetType: "sub_agent",
            targetId: sq.id,
            detail: {
              ...(options?.runId ? { runId: options.runId } : {}),
              round: 1,
              ...buildSubAgentAuditDetail(bundle.subCaps),
            },
          }).catch(() => {});
        }
        emit({
          type: "researcher_start",
          subQueryId: sq.id,
          question: sq.question,
          timestamp: now(),
        });
        const res = await runSingleResearcher(sq, bundle.scopedMcpTools, {
          runId: options?.runId,
          actorRole: parentCapabilities.effectiveRole,
          stepsUsed: nextStepCount(),
          onUsage: options?.onUsage,
          rolePrompt,
          modelRole,
          recencyHours,
          builtinTools: bundle.scopedBuiltinTools,
          skills: bundle.scopedSkills,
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
      },
      {
        onFailure: (sq, error) => {
          console.warn(`[research] ${sq.id} failed: ${error}`);
          emit({
            type: "researcher_failed",
            subQueryId: sq.id,
            question: sq.question,
            error,
            timestamp: now(),
          });
        },
      },
    );
    failedBranches.push(...round1Batch.failed);

    let store = mergeCitations(round1Batch.succeeded);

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

    const critiqueExec = await executeStructuredWithRoutingChain({
      role: "critic",
      label: "Critic",
      runId: options?.runId,
      actorRole: options?.actorRole,
      stepsUsed: nextStepCount(),
      execute: () =>
        criticAgent.generate(criticCtx.text, {
          structuredOutput: { schema: critiqueResultSchema },
        }),
    });
    const critiqueRes = critiqueExec.value.raw;
    const critiqueObj = critiqueExec.value.object;

    {
      const criticUsage = extractUsageTokens(
        critiqueRes,
        criticCtx.estimatedTokens,
        estimateTokens(JSON.stringify(critiqueObj)),
      );
      options?.onUsage?.({
        agentRole: "critic",
        model: critiqueExec.model,
        ...criticUsage,
      });
      emit({
        type: "critique",
        data: critiqueObj,
        round: 1,
        timestamp: now(),
      });

      if (
        !critiqueObj.isSufficient &&
        critiqueObj.followUpQueries.length > 0
      ) {
        await ensureNotCancelled();
        const followUps = critiqueObj.followUpQueries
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
        } else if (!parentCapabilities.allowDynamicSubAgents) {
          const deniedSub = attenuateSubAgentCapabilities({
            parent: parentCapabilities,
            subAgentId: followUps[0]!.id,
            requestedMcpServers: parentCapabilities.allowedMcpServers,
            requestedTools: parentCapabilities.allowedTools,
            requestedSkills: parentCapabilities.allowedSkills,
          });
          await auditLog({
            actorRole: parentCapabilities.effectiveRole,
            action: "workflow.sub_agent_denied",
            targetType: "sub_agent",
            targetId: deniedSub.subAgentId,
            detail: {
              ...(options?.runId ? { runId: options.runId } : {}),
              round: 2,
              ...buildSubAgentAuditDetail(deniedSub),
            },
          }).catch(() => {});
          emit({
            type: "status",
            step: "capability_guard",
            message: "Dynamic follow-up sub-agents disabled by agent policy; skipping round 2.",
            timestamp: now(),
          });
        } else {
        emit({
          type: "status",
          step: "refine",
          message: `Running ${followUps.length} follow-up researcher(s) to close gaps…`,
          timestamp: now(),
        });

        const round2Batch = await runResearchersFaultTolerant(
          followUps.slice(0, effectiveMaxSubAgents),
          async (sq) => {
            await ensureNotCancelled();
            const bundle = resolveSubAgentRuntimeBundle({
              parentCapabilities,
              subAgentId: sq.id,
              mcpTools,
              mcpToolDetails,
              mcpActiveIds: mcpDiscovery.activeIds,
              loadedSkills: options?.loadedSkills,
            });
            if (!bundle.subCaps.allowed) {
              await auditLog({
                actorRole: parentCapabilities.effectiveRole,
                action: "workflow.sub_agent_denied",
                targetType: "sub_agent",
                targetId: sq.id,
                detail: {
                  ...(options?.runId ? { runId: options.runId } : {}),
                  round: 2,
                  ...buildSubAgentAuditDetail(bundle.subCaps),
                },
              }).catch(() => {});
              throw new Error(
                `Sub-agent "${sq.id}" denied (${bundle.subCaps.deniedReason ?? "policy"})`,
              );
            }
            if (bundle.hasClamped) {
              await auditLog({
                actorRole: parentCapabilities.effectiveRole,
                action: "workflow.sub_agent_attenuated",
                targetType: "sub_agent",
                targetId: sq.id,
                detail: {
                  ...(options?.runId ? { runId: options.runId } : {}),
                  round: 2,
                  ...buildSubAgentAuditDetail(bundle.subCaps),
                },
              }).catch(() => {});
            }
            emit({
              type: "researcher_start",
              subQueryId: sq.id,
              question: sq.question,
              timestamp: now(),
            });
            const res = await runSingleResearcher(sq, bundle.scopedMcpTools, {
              runId: options?.runId,
              actorRole: parentCapabilities.effectiveRole,
              stepsUsed: nextStepCount(),
              onUsage: options?.onUsage,
              rolePrompt,
              modelRole,
              recencyHours,
              builtinTools: bundle.scopedBuiltinTools,
              skills: bundle.scopedSkills,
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
          },
          {
            allowAllFailed: true,
            onFailure: (sq, error) => {
              console.warn(`[refine] ${sq.id} failed: ${error}`);
              emit({
                type: "researcher_failed",
                subQueryId: sq.id,
                question: sq.question,
                error,
                timestamp: now(),
              });
            },
          },
        );
        failedBranches.push(...round2Batch.failed);

        store = mergeCitations(round2Batch.succeeded, store.citations, store.findings);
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

    const reportExec = await executeStructuredWithRoutingChain({
      role: "synthesizer",
      label: "Synthesizer",
      runId: options?.runId,
      actorRole: options?.actorRole,
      stepsUsed: nextStepCount(),
      execute: () =>
        synthesizerAgent.generate(synthCtx.text, {
          structuredOutput: { schema: researchReportSchema },
        }),
    });
    const reportRes = reportExec.value.raw;
    const reportObj = reportExec.value.object;

    const synthUsage = extractUsageTokens(
      reportRes,
      synthCtx.estimatedTokens,
      estimateTokens(JSON.stringify(reportObj)),
    );
    options?.onUsage?.({
      agentRole: "synthesizer",
      model: reportExec.model,
      ...synthUsage,
    });

    const verifiedCitations = restoreCitations(
      reportObj.citations,
      store.citations,
    );
    const failureLimitations = failedBranches.map(formatFailedBranchLimitation);

    const finalReport: ResearchReport = {
      ...reportObj,
      limitations: [...reportObj.limitations, ...failureLimitations],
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
