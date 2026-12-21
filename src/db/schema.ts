import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * 1) research_runs: The master state record for one Deep Research execution.
 * Stores lifecycle status + JSON snapshots at each major checkpoint so a run
 * can be inspected, audited, or resumed after a failure.
 */
export const researchRuns = sqliteTable("research_runs", {
  id: text("id").primaryKey(),
  query: text("query").notNull(),
  mode: text("mode").$type<"live" | "demo">().notNull(),
  status: text("status")
    .$type<
      | "queued"
      | "planning"
      | "researching"
      | "critiquing"
      | "synthesizing"
      | "completed"
      | "failed"
    >()
    .notNull(),
  maxSubAgents: integer("max_sub_agents").notNull(),
  planJson: text("plan_json"),
  critiqueJson: text("critique_json"),
  reportJson: text("report_json"),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * 2) research_steps: Granular append-only checkpoint/audit log for every phase
 * and every parallel sub-researcher execution.
 */
export const researchSteps = sqliteTable("research_steps", {
  id: text("id").primaryKey(),
  runId: text("run_id")
    .notNull()
    .references(() => researchRuns.id, { onDelete: "cascade" }),
  stepName: text("step_name")
    .$type<"plan" | "researcher" | "critique" | "synthesize">()
    .notNull(),
  subQueryId: text("sub_query_id"),
  status: text("status").$type<"running" | "done" | "failed">().notNull(),
  payloadJson: text("payload_json"),
  createdAt: text("created_at").notNull(),
});

/**
 * 3) research_citations: Normalized evidence table.
 * Separating citations from the report blob lets you query, deduplicate,
 * and verify sources across runs without scanning giant JSON documents.
 */
export const researchCitations = sqliteTable("research_citations", {
  id: text("id").primaryKey(),
  runId: text("run_id")
    .notNull()
    .references(() => researchRuns.id, { onDelete: "cascade" }),
  citationId: text("citation_id").notNull(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  snippet: text("snippet").notNull(),
  publishedDate: text("published_date"),
});

/**
 * 4) agent_lessons: Controlled Self-Learning & Skill Distillation store.
 * Every auto-distilled lesson starts as "draft". Only "approved" lessons
 * are ever injected into future agent contexts (prevents silent drift).
 */
export const agentLessons = sqliteTable("agent_lessons", {
  id: text("id").primaryKey(),
  domain: text("domain").notNull(),
  kind: text("kind").$type<"lesson" | "skill_draft">().notNull(),
  title: text("title").notNull(),
  failurePattern: text("failure_pattern").notNull(),
  lessonRule: text("lesson_rule").notNull(),
  status: text("status")
    .$type<"draft" | "approved" | "rejected">()
    .notNull(),
  sourceRunId: text("source_run_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * 5) research_schedules: Recurring cron schedules bound to explicit timezone
 * and RBAC role. `nextRunAt` + `lastRunAt` prevent double-firing on ticks.
 */
export const researchSchedules = sqliteTable("research_schedules", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  query: text("query").notNull(),
  cronExpression: text("cron_expression").notNull(),
  timeZone: text("time_zone").notNull(),
  role: text("role").$type<"viewer" | "product" | "infra" | "admin">().notNull(),
  maxSubAgents: integer("max_sub_agents").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  lastRunAt: text("last_run_at"),
  lastRunId: text("last_run_id"),
  nextRunAt: text("next_run_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * 6) agent_profiles: Dynamic Agent Registry stored in DB.
 * Supports prompt versioning, per-agent token budgets, skill assignments,
 * and server scopes (always intersected with caller RBAC role at runtime).
 */
export const agentProfiles = sqliteTable("agent_profiles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  rolePrompt: text("role_prompt").notNull(),
  modelRole: text("model_role")
    .$type<"orchestrator" | "researcher" | "critic" | "synthesizer">()
    .notNull(),
  tokenBudget: integer("token_budget").notNull(),
  allowedMcpServersJson: text("allowed_mcp_servers_json").notNull(),
  skillIdsJson: text("skill_ids_json").notNull(),
  promptVersion: integer("prompt_version").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  isSystem: integer("is_system", { mode: "boolean" }).notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * 7) skills: Progressive-disclosure Skills Registry.
 * Only `name` + `description` enter the router context; full `instructions`
 * are loaded on demand when matched to the user's request.
 */
export const skills = sqliteTable("skills", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  instructions: text("instructions").notNull(),
  tagsJson: text("tags_json").notNull(),
  version: integer("version").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * 8) threads & 9) messages: Multi-turn conversation threads linked to runs.
 */
export const threads = sqliteTable("threads", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  agentProfileId: text("agent_profile_id"),
  role: text("role").$type<"viewer" | "product" | "infra" | "admin">().notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  threadId: text("thread_id")
    .notNull()
    .references(() => threads.id, { onDelete: "cascade" }),
  sender: text("sender").$type<"user" | "assistant" | "system">().notNull(),
  content: text("content").notNull(),
  runId: text("run_id"),
  metaJson: text("meta_json"),
  createdAt: text("created_at").notNull(),
});

export type ResearchRunRow = typeof researchRuns.$inferSelect;
export type ResearchStepRow = typeof researchSteps.$inferSelect;
export type ResearchCitationRow = typeof researchCitations.$inferSelect;
export type AgentLessonRow = typeof agentLessons.$inferSelect;
export type ResearchScheduleRow = typeof researchSchedules.$inferSelect;
export type AgentProfileRow = typeof agentProfiles.$inferSelect;
export type SkillRow = typeof skills.$inferSelect;
export type ThreadRow = typeof threads.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
