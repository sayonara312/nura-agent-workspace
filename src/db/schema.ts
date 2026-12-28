import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { ActionKind } from "@/mastra/autopilot/types";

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
      | "cancelled"
    >()
    .notNull(),
  maxSubAgents: integer("max_sub_agents").notNull(),
  ownerUserId: text("owner_user_id"),
  role: text("role")
    .$type<"viewer" | "product" | "infra" | "admin">()
    .notNull()
    .default("viewer"),
  visibility: text("visibility")
    .$type<"private" | "channel" | "team" | "schedule">()
    .notNull()
    .default("private"),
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
  createdByRole: text("created_by_role")
    .$type<"viewer" | "product" | "infra" | "admin">()
    .notNull()
    .default("viewer"),
  maxSubAgents: integer("max_sub_agents").notNull(),
  agentId: text("agent_id"),
  paramsJson: text("params_json"),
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
  allowedToolsJson: text("allowed_tools_json").notNull().default('["*"]'),
  skillIdsJson: text("skill_ids_json").notNull(),
  allowDynamicSubAgents: integer("allow_dynamic_sub_agents", { mode: "boolean" })
    .notNull()
    .default(true),
  maxSubAgents: integer("max_sub_agents").notNull().default(5),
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
  ownerUserId: text("owner_user_id"),
  teamId: text("team_id"),
  visibility: text("visibility")
    .$type<"private" | "channel" | "team" | "schedule">()
    .notNull()
    .default("private"),
  platform: text("platform").notNull().default("web"),
  connectionId: text("connection_id"),
  externalChannelId: text("external_channel_id"),
  externalThreadId: text("external_thread_id"),
  externalUserId: text("external_user_id"),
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

/**
 * 10) approval_requests: Human-in-the-Loop gate for write/destructive actions
 * (e.g. posting to Mattermost channels, commenting/merging GitLab MRs).
 */
export const approvalRequests = sqliteTable("approval_requests", {
  id: text("id").primaryKey(),
  runId: text("run_id"),
  actionType: text("action_type").notNull(),
  targetServer: text("target_server").notNull(),
  summary: text("summary").notNull(),
  payloadJson: text("payload_json").notNull(),
  requestedByRole: text("requested_by_role").notNull(),
  status: text("status").$type<"pending" | "approved" | "rejected">().notNull(),
  decidedBy: text("decided_by"),
  decidedAt: text("decided_at"),
  createdAt: text("created_at").notNull(),
});

/**
 * 11) audit_logs: Append-only immutable trail of security & config mutations.
 */
export const auditLogs = sqliteTable("audit_logs", {
  id: text("id").primaryKey(),
  actorRole: text("actor_role").notNull(),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  detailJson: text("detail_json"),
  createdAt: text("created_at").notNull(),
});

/**
 * 12) usage_ledger: Token & USD cost accounting per run, agent role, and model.
 */
export const usageLedger = sqliteTable("usage_ledger", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  agentRole: text("agent_role").notNull(),
  model: text("model").notNull(),
  estimatedInputTokens: integer("estimated_input_tokens").notNull(),
  estimatedOutputTokens: integer("estimated_output_tokens").notNull(),
  estimatedCostUsd: text("estimated_cost_usd").notNull(),
  createdAt: text("created_at").notNull(),
});

/**
 * 13) runtime_telemetry: Durable model routing execution telemetry across restarts.
 */
export const runtimeTelemetry = sqliteTable("runtime_telemetry", {
  id: text("id").primaryKey(),
  runId: text("run_id"),
  role: text("role").notNull(),
  model: text("model"),
  providerId: text("provider_id"),
  startTier: text("start_tier").notNull(),
  finalTier: text("final_tier"),
  attempts: integer("attempts").notNull(),
  fallbacksUsed: integer("fallbacks_used").notNull(),
  latencyMs: integer("latency_ms").notNull(),
  outcome: text("outcome").$type<"ok" | "exhausted" | "no_candidates" | "budget_blocked">().notNull(),
  errorClass: text("error_class"),
  skippedCount: integer("skipped_count").notNull(),
  createdAt: text("created_at").notNull(),
});

/**
 * 14) provider_circuit_breakers: Persisted circuit breaker state per provider.
 */
export const providerCircuitBreakers = sqliteTable("provider_circuit_breakers", {
  providerId: text("provider_id").primaryKey(),
  state: text("state").$type<"closed" | "open" | "half_open">().notNull(),
  consecutiveFailures: integer("consecutive_failures").notNull(),
  lastErrorClass: text("last_error_class"),
  openedAtMs: integer("opened_at_ms"),
  updatedAt: text("updated_at").notNull(),
});

/**
 * 15) provider_probe_snapshots: Latest probe & model discovery snapshot per provider.
 */
export const providerProbeSnapshots = sqliteTable("provider_probe_snapshots", {
  providerId: text("provider_id").primaryKey(),
  status: text("status")
    .$type<"healthy" | "degraded" | "unhealthy" | "unconfigured" | "probe_skipped">()
    .notNull(),
  httpStatus: integer("http_status"),
  latencyMs: integer("latency_ms"),
  errorClass: text("error_class"),
  errorMessage: text("error_message"),
  checkedAt: text("checked_at"),
  discoveredModelsJson: text("discovered_models_json").notNull(),
  discoverySource: text("discovery_source").$type<"live" | "static" | "unavailable">().notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * 16) channel_inbound_events: Durable idempotent dedup store for multi-platform
 * channel connectors keyed by (connection_id, external_event_id) with TTL expiry.
 */
export const channelInboundEvents = sqliteTable(
  "channel_inbound_events",
  {
    connectionId: text("connection_id").notNull(),
    externalEventId: text("external_event_id").notNull(),
    expiresAtMs: integer("expires_at_ms").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.externalEventId] }),
  ],
);

/**
 * 17) prompt_versions: Immutable append-only version history for agent system prompts.
 * Supports diffing, publish-gate auditing, and 1-click rollback without deleting history.
 */
export const promptVersions = sqliteTable("prompt_versions", {
  id: text("id").primaryKey(),
  agentId: text("agent_id")
    .notNull()
    .references(() => agentProfiles.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  rolePrompt: text("role_prompt").notNull(),
  createdByRole: text("created_by_role").notNull(),
  changeNote: text("change_note"),
  gateStatus: text("gate_status")
    .$type<"seed" | "passed" | "rollback">()
    .notNull(),
  createdAt: text("created_at").notNull(),
});

/**
 * 18) channel_grants: DB-backed capability grants binding (platform, connection,
 * user/team) to allowed agents, MCP servers, built-in tools, and skills with
 * optimistic locking (`version`).
 */
export const channelGrants = sqliteTable("channel_grants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  platform: text("platform").notNull(),
  connectionId: text("connection_id"),
  scopeLabel: text("scope_label").notNull().default(""),
  userId: text("user_id"),
  teamId: text("team_id"),
  defaultRole: text("default_role")
    .$type<"viewer" | "product" | "infra" | "admin">()
    .notNull()
    .default("viewer"),
  allowedAgentsJson: text("allowed_agents_json").notNull(),
  allowedMcpServersJson: text("allowed_mcp_servers_json").notNull(),
  allowedToolsJson: text("allowed_tools_json").notNull(),
  allowedSkillsJson: text("allowed_skills_json").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  version: integer("version").notNull().default(1),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * 19) autopilot_actions: Every step the personal autopilot proposed or took.
 * This log is the only evidence used to earn or lose autonomy.
 */
export const autopilotActions = sqliteTable("autopilot_actions", {
  id: text("id").primaryKey(),
  kind: text("kind").$type<ActionKind>().notNull(),
  status: text("status")
    .$type<"pending" | "executed" | "rejected" | "undone">()
    .notNull(),
  decidedBy: text("decided_by").$type<"human" | "auto">(),
  source: text("source").$type<"capture" | "habit" | "specialist" | "plan">().notNull(),
  payloadJson: text("payload_json").notNull(),
  /** Set for habit and specialist suggestions so a declined one never comes back. */
  dedupeKey: text("dedupe_key").unique(),
  runId: text("run_id"),
  createdAt: text("created_at").notNull(),
  resolvedAt: text("resolved_at"),
});

/** 20) autopilot_grants: Kinds the user allowed to run without asking. No row = ask. */
export const autopilotGrants = sqliteTable("autopilot_grants", {
  kind: text("kind").$type<ActionKind>().primaryKey(),
  grantedAt: text("granted_at").notNull(),
});

/** 21) autopilot_routines: Approved recurring items (Asia/Ho_Chi_Minh cron). */
export const autopilotRoutines = sqliteTable("autopilot_routines", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  cronExpression: text("cron_expression").notNull(),
  createdAt: text("created_at").notNull(),
});

/** 22) life_items: Events, tasks, expenses and notes created by executed actions. */
export const lifeItems = sqliteTable("life_items", {
  id: text("id").primaryKey(),
  kind: text("kind").$type<"event" | "task" | "expense" | "note">().notNull(),
  title: text("title").notNull(),
  dueAt: text("due_at"),
  allDay: integer("all_day", { mode: "boolean" }).notNull(),
  amountVnd: integer("amount_vnd"),
  status: text("status").$type<"open" | "done" | "dropped">().notNull(),
  routineId: text("routine_id"),
  doneAt: text("done_at"),
  postponedCount: integer("postponed_count").notNull().default(0),
  createdAt: text("created_at").notNull(),
});

/** 23) autopilot_deliveries: Messages already sent or received, so each happens once. */
export const autopilotDeliveries = sqliteTable("autopilot_deliveries", {
  key: text("key").primaryKey(),
  createdAt: text("created_at").notNull(),
});

/** 24) autopilot_phrases: Sentence templates the user has taught Autopilot. */
export const autopilotPhrases = sqliteTable("autopilot_phrases", {
  id: text("id").primaryKey(),
  /** Lower case, with {x} for an item and {t} for a time. */
  pattern: text("pattern").notNull().unique(),
  meaning: text("meaning").notNull(),
  uses: integer("uses").notNull(),
  createdAt: text("created_at").notNull(),
});

/** 25) autopilot_memory: Facts and searches the user asked Autopilot to remember. */
export const autopilotMemory = sqliteTable("autopilot_memory", {
  /** The id of the action that was approved, so undo needs no lookup. */
  id: text("id").primaryKey(),
  memoryJson: text("memory_json").notNull(),
  createdAt: text("created_at").notNull(),
});

export type AutopilotPhraseRow = typeof autopilotPhrases.$inferSelect;

export type ResearchRunRow = typeof researchRuns.$inferSelect;
export type ResearchStepRow = typeof researchSteps.$inferSelect;
export type ResearchCitationRow = typeof researchCitations.$inferSelect;
export type AgentLessonRow = typeof agentLessons.$inferSelect;
export type ResearchScheduleRow = typeof researchSchedules.$inferSelect;
export type AgentProfileRow = typeof agentProfiles.$inferSelect;
export type SkillRow = typeof skills.$inferSelect;
export type ThreadRow = typeof threads.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type ApprovalRequestRow = typeof approvalRequests.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;
export type UsageLedgerRow = typeof usageLedger.$inferSelect;
export type RuntimeTelemetryRow = typeof runtimeTelemetry.$inferSelect;
export type ProviderCircuitBreakerRow = typeof providerCircuitBreakers.$inferSelect;
export type ProviderProbeSnapshotRow = typeof providerProbeSnapshots.$inferSelect;
export type ChannelInboundEventRow = typeof channelInboundEvents.$inferSelect;
export type PromptVersionRow = typeof promptVersions.$inferSelect;
export type ChannelGrantRow = typeof channelGrants.$inferSelect;
export type AutopilotActionRow = typeof autopilotActions.$inferSelect;
export type AutopilotRoutineRow = typeof autopilotRoutines.$inferSelect;
export type LifeItemRow = typeof lifeItems.$inferSelect;
