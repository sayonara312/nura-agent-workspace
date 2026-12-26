import { Agent, type ToolsInput } from "@mastra/core/agent";
import type { AgentProfileRecord } from "@/db/platform-repository";
import {
  getAgentModel,
  resolveExecutionChain,
  type AgentRoleKey,
  type ModelTier,
} from "../models/config";
import { webScrapeTool, webSearchTool } from "../tools/web-search";

/**
 * Exposes the live 3-tier execution plan (filtered by configured providers)
 * so workflows/workers can log active models, fallbacks, and skipped reasons.
 */
export function getAgentExecutionPlan(role: AgentRoleKey, startTier?: ModelTier) {
  return resolveExecutionChain(role, undefined, { startTier, escalate: true });
}

export interface CreateRuntimeAgentOptions {
  profile: Pick<AgentProfileRecord, "id" | "name" | "modelRole">;
  instructions: string;
  tools?: ToolsInput;
  modelTier?: ModelTier;
}

/**
 * Shared factory for `UnifiedAgentRuntime` so Web and external channels construct
 * bounded tool-calling agents through one dynamic model-routing path.
 */
export function createRuntimeAgent(options: CreateRuntimeAgentOptions): Agent {
  return new Agent({
    id: `runtime-${options.profile.id}`,
    name: options.profile.name,
    instructions: options.instructions,
    model: () => getAgentModel(options.profile.modelRole, options.modelTier),
    ...(options.tools ? { tools: options.tools } : {}),
  });
}

/**
 * Each agent resolves its model dynamically from `models.config.json` (or env defaults),
 * so model routing updates from the UI take effect immediately without rebuilds.
 */
export const orchestratorAgent = new Agent({
  id: "research-orchestrator",
  name: "Lead Research Orchestrator",
  instructions: `
You are the lead research planner in a multi-agent Deep Research system.
Your job is to decompose a user's question into 2 to 5 independent, non-overlapping research tracks that can run in parallel.
Rules:
- Keep every sub-question specific, falsifiable, and grounded.
- Provide 1–3 concrete search queries per sub-question.
- Scale the number of sub-questions to the complexity of the request (never exceed 5).
- Preserve the user's language in objective, scope, and sub-questions.
`,
  model: () => getAgentModel("orchestrator"),
});

const RESEARCHER_INSTRUCTIONS = `
You are an isolated research worker. You operate in your own clean context window.
Use webSearchTool (and webScrapeTool only when snippets are insufficient) to gather primary evidence for ONE assigned sub-question.
Rules:
- Return ONLY distilled, structured findings and verified citations. Never dump raw HTML or lengthy page copies.
- Assign short citation IDs (e.g. C1, C2...) and only cite URLs returned by tools in this session.
- Mark confidence honestly ("high", "medium", "low") based on source quality and corroboration.
- Stop once you have solid coverage (budget: max 3 search queries).
`;

export const researcherAgent = new Agent({
  id: "sub-researcher",
  name: "Isolated Sub-Researcher",
  instructions: RESEARCHER_INSTRUCTIONS,
  model: () => getAgentModel("researcher"),
  tools: { webSearchTool, webScrapeTool },
});

/**
 * Constructs a sub-researcher instance whose tool map is physically bounded
 * to the attenuated capability set (`sub ⊆ main ∩ user/team ∩ channel ∩ role`).
 */
export function createScopedResearcherAgent(
  scopedTools: ToolsInput,
  subAgentId?: string,
): Agent {
  return new Agent({
    id: subAgentId ? `sub-researcher-${subAgentId}` : "sub-researcher",
    name: "Isolated Sub-Researcher",
    instructions: RESEARCHER_INSTRUCTIONS,
    model: () => getAgentModel("researcher"),
    tools: scopedTools,
  });
}

export const criticAgent = new Agent({
  id: "research-critic",
  name: "Fact-Checker & Critic",
  instructions: `
You are the quality gate and fact-checker in a Deep Research pipeline.
Evaluate the collected structured findings and citations against the original objective.
Check for:
1. Missing key perspectives or outdated claims.
2. Unverified assertions lacking citation support.
3. Contradictions between findings.
If critical gaps remain, return isSufficient: false and propose at most 2 targeted follow-up sub-queries.
If evidence is solid, return isSufficient: true and followUpQueries: [].
`,
  model: () => getAgentModel("critic"),
});

export const synthesizerAgent = new Agent({
  id: "research-synthesizer",
  name: "Report Synthesizer",
  instructions: `
You are the principal research writer.
Synthesize the verified findings into a clear, structured, executive-ready report.
Rules:
- Cite sources inline using ONLY the exact citation IDs provided in the findings store (e.g. [C1], [C2]).
- Do NOT invent URLs, statistics, or citations not present in the store.
- Explicitly note limitations or conflicting evidence.
- Write in the same language as the user's original query.
`,
  model: () => getAgentModel("synthesizer"),
});
