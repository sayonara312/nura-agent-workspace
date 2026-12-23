import { z } from "zod";
import { criticAgent } from "@/mastra/agents";
import type { ResearchReport } from "@/mastra/schemas/research";

export const groundednessJudgeSchema = z.object({
  groundednessScore: z
    .number()
    .min(0)
    .max(100)
    .describe("Semantic groundedness score on a 0-100 scale (e.g. 100 = all claims supported; do NOT use 0-1 or 0-10)"),
  unsupportedClaims: z.array(z.string()),
  reasoning: z.string(),
});

export type GroundednessJudgeResult = z.infer<typeof groundednessJudgeSchema> & {
  mode: "llm" | "skipped";
};

function hasJudgeKey(): boolean {
  return Boolean(
    process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.GOOGLE_API_KEY,
  );
}

/**
 * Tier-2 Semantic Evaluation (LLM-as-a-Judge).
 * Checks whether claims in the report are semantically supported by the
 * cited source snippets — catching subtle distortion that rule-based regex cannot.
 * Gracefully skips when no LLM provider key is configured.
 */
export async function judgeReportGroundedness(
  report: ResearchReport,
): Promise<GroundednessJudgeResult> {
  if (!hasJudgeKey()) {
    return {
      mode: "skipped",
      groundednessScore: 0,
      unsupportedClaims: [],
      reasoning:
        "No LLM provider key configured. Set OPENAI_API_KEY / ANTHROPIC_API_KEY / GOOGLE_API_KEY to enable Tier-2 semantic judging.",
    };
  }

  const prompt = [
    "Audit whether every factual claim in this report is supported by its cited snippets.",
    "Report JSON:",
    JSON.stringify({
      title: report.title,
      executiveSummary: report.executiveSummary,
      sections: report.sections,
      citations: report.citations,
    }),
  ].join("\n\n");

  const res = await criticAgent.generate(prompt, {
    structuredOutput: { schema: groundednessJudgeSchema },
  });

  if (!res.object) {
    throw new Error("LLM Judge failed to return structured groundedness output.");
  }

  return { mode: "llm", ...res.object };
}
