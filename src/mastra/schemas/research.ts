import { z } from "zod";

export const subQuerySchema = z.object({
  id: z.string(),
  question: z.string().describe("Specific, focused research sub-question"),
  searchQueries: z
    .array(z.string())
    .min(1)
    .max(3)
    .describe("Concrete web search queries to execute"),
  rationale: z.string().describe("Why this sub-question matters for the report"),
});

export const researchPlanSchema = z.object({
  objective: z.string().describe("Refined core research objective"),
  scope: z.string().describe("Boundaries, timeframe, or assumptions"),
  subQueries: z
    .array(subQuerySchema)
    .min(1)
    .max(5)
    .describe("Independent research tracks to execute in parallel"),
});

const httpUrlSchema = z
  .string()
  .url()
  .refine(
    (val) => {
      try {
        const protocol = new URL(val).protocol;
        return protocol === "https:" || protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "Citation URL must use http: or https: scheme" },
  );

export const citationSourceTypeSchema = z.enum(["news", "official", "social"]);
export type CitationSourceType = z.infer<typeof citationSourceTypeSchema>;

export const citationSchema = z.object({
  id: z.string().min(1).max(32).describe("Stable citation identifier, e.g. C1, C2"),
  title: z.string().max(300),
  url: httpUrlSchema,
  snippet: z.string().max(2000),
  sourceType: citationSourceTypeSchema
    .optional()
    .describe("Source classification: news, official, or social"),
  publishedAt: z.string().optional(),
  publishedDate: z.string().optional(),
});

export const findingSchema = z.object({
  subQueryId: z.string(),
  claim: z.string().max(600).describe("Concise, factual finding"),
  evidence: z.string().max(2000).describe("Supporting detail, number, or quote summary"),
  citationIds: z.array(z.string().min(1).max(32)).min(1),
  confidence: z.enum(["high", "medium", "low"]),
});

export const researcherOutputSchema = z.object({
  subQueryId: z.string(),
  summary: z.string().max(3000),
  findings: z.array(findingSchema),
  citations: z.array(citationSchema),
});

export const critiqueResultSchema = z.object({
  isSufficient: z
    .boolean()
    .describe("Whether the collected evidence is sufficient for a high-confidence report"),
  score: z
    .number()
    .min(0)
    .max(100)
    .describe("Evidence sufficiency score on a 0-100 integer/numeric scale (not 0-1 or 0-10)"),
  strengths: z.array(z.string()),
  gaps: z.array(z.string()).describe("Missing angles, unverified claims, or contradictions"),
  followUpQueries: z
    .array(subQuerySchema)
    .max(2)
    .describe("Optional targeted queries to fill critical gaps (max 2)"),
});

export const reportSectionSchema = z.object({
  heading: z.string().max(300),
  bodyMarkdown: z
    .string()
    .max(20000)
    .describe("Markdown content citing sources using [C1], [C2] format"),
});

export const researchReportSchema = z.object({
  title: z.string().max(300),
  executiveSummary: z.string().max(5000),
  sections: z.array(reportSectionSchema).min(1),
  keyTakeaways: z.array(z.string().max(1000)).min(1),
  limitations: z.array(z.string().max(1000)),
  citations: z.array(citationSchema),
});

export type SubQuery = z.infer<typeof subQuerySchema>;
export type ResearchPlan = z.infer<typeof researchPlanSchema>;
export type Citation = z.infer<typeof citationSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type ResearcherOutput = z.infer<typeof researcherOutputSchema>;
export type CritiqueResult = z.infer<typeof critiqueResultSchema>;
export type ResearchReport = z.infer<typeof researchReportSchema>;

export type ResearchStreamEvent =
  | { type: "run_created"; runId: string; mode: "live" | "demo"; timestamp: string }
  | { type: "status"; step: string; message: string; timestamp: string }
  | { type: "plan"; data: ResearchPlan; timestamp: string }
  | { type: "researcher_start"; subQueryId: string; question: string; timestamp: string }
  | {
      type: "researcher_done";
      subQueryId: string;
      summary: string;
      findingsCount: number;
      citationsCount: number;
      timestamp: string;
    }
  | {
      type: "researcher_failed";
      subQueryId: string;
      question: string;
      error: string;
      timestamp: string;
    }
  | { type: "critique"; data: CritiqueResult; round: number; timestamp: string }
  | { type: "report"; data: ResearchReport; mode: "live" | "demo"; timestamp: string }
  | { type: "error"; message: string; timestamp: string };
