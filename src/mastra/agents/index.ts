import { Agent } from "@mastra/core/agent";
import { webScrapeTool, webSearchTool } from "../tools/web-search";

/**
 * Model routing defaults follow Mastra 1.91 provider/model format.
 * Override any role via environment variables without changing code.
 */
const ORCHESTRATOR_MODEL = process.env.ORCHESTRATOR_MODEL ?? "openai/gpt-6.2-sol";
const RESEARCHER_MODEL = process.env.RESEARCHER_MODEL ?? "google/gemini-3.8-flash";
const CRITIC_MODEL = process.env.CRITIC_MODEL ?? "anthropic/claude-sonnet-5-5";
const SYNTHESIZER_MODEL = process.env.SYNTHESIZER_MODEL ?? "anthropic/claude-sonnet-5-5";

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
  model: ORCHESTRATOR_MODEL,
});

export const researcherAgent = new Agent({
  id: "sub-researcher",
  name: "Isolated Sub-Researcher",
  instructions: `
You are an isolated research worker. You operate in your own clean context window.
Use webSearchTool (and webScrapeTool only when snippets are insufficient) to gather primary evidence for ONE assigned sub-question.
Rules:
- Return ONLY distilled, structured findings and verified citations. Never dump raw HTML or lengthy page copies.
- Assign short citation IDs (e.g. C1, C2...) and only cite URLs returned by tools in this session.
- Mark confidence honestly ("high", "medium", "low") based on source quality and corroboration.
- Stop once you have solid coverage (budget: max 3 search queries).
`,
  model: RESEARCHER_MODEL,
  tools: { webSearchTool, webScrapeTool },
});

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
  model: CRITIC_MODEL,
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
  model: SYNTHESIZER_MODEL,
});
