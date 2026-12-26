import { z } from "zod";
import type {
  ActorContext,
  ActorSource,
  ThreadVisibility,
} from "@/mastra/auth/actor";
import type { EffectiveCapabilities } from "@/mastra/auth/capabilities";
import type { AgentRole } from "@/mastra/auth/scopes";

export type { ActorContext, ActorSource, ThreadVisibility, AgentRole };

export const EXECUTION_MODES = [
  "tool_agent",
  "typed_workflow",
  "deep_research",
] as const;

export const ExecutionModeSchema = z.enum(EXECUTION_MODES);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const ActorSourceSchema = z.enum([
  "web",
  "mattermost",
  "telegram",
  "webhook",
  "schedule",
]);

export const AgentRoleSchema = z.enum(["viewer", "product", "infra", "admin"]);

export const ThreadVisibilitySchema = z.enum([
  "private",
  "channel",
  "team",
  "schedule",
]);

export const ActorContextSchema = z.object({
  userId: z.string().min(1).max(120),
  role: AgentRoleSchema,
  teamIds: z.array(z.string().min(1).max(100)).max(50).default([]),
  source: ActorSourceSchema,
}) satisfies z.ZodType<ActorContext>;

export const UnifiedContextMetaSchema = z.object({
  platform: z.string().min(1).max(64),
  connectionId: z.string().max(120).optional(),
  channelId: z.string().max(120).optional(),
  channelName: z.string().max(160).optional(),
  teamId: z.string().max(120).optional(),
  teamDomain: z.string().max(160).optional(),
  userName: z.string().max(160).optional(),
  externalThreadId: z.string().max(160).optional(),
  visibility: ThreadVisibilitySchema.optional(),
});
export type UnifiedContextMeta = z.infer<typeof UnifiedContextMetaSchema>;

export const UnifiedHistoryTurnSchema = z.object({
  sender: z.enum(["user", "assistant", "system"]),
  content: z.string().max(4000),
});
export type UnifiedHistoryTurn = z.infer<typeof UnifiedHistoryTurnSchema>;

export const UnifiedExecutionRequestSchema = z.object({
  agentId: z.string().min(1).max(120),
  mode: ExecutionModeSchema.default("tool_agent"),
  message: z.string().min(1).max(4000),
  threadId: z.string().max(120).optional(),
  runId: z.string().max(120).nullable().optional(),
  actor: ActorContextSchema,
  history: z.array(UnifiedHistoryTurnSchema).max(20).default([]),
  contextMeta: UnifiedContextMetaSchema.optional(),
  maxSteps: z.number().int().min(1).max(6).default(6),
  timeoutMs: z.number().int().min(1000).max(120000).default(45000),
  modelTier: z.enum(["fast", "standard", "deep"]).optional(),
});

export interface UnifiedExecutionRequest
  extends z.input<typeof UnifiedExecutionRequestSchema> {
  signal?: AbortSignal;
  /** Pre-authorized decision from the single choke-point (optional). */
  capabilities?: EffectiveCapabilities;
}

export const RuntimeActivityStepSchema = z.object({
  label: z.string().min(1).max(240),
  detail: z.string().max(500).nullable().optional(),
  status: z.enum(["pending", "running", "done", "warn", "failed"]),
  durationMs: z.number().nonnegative().nullable().optional(),
});
export type RuntimeActivityStep = z.infer<typeof RuntimeActivityStepSchema>;

export const RuntimeActivitySchema = z.object({
  kind: z.enum(["tool_agent", "direct_agent", "deep_research", "channel_reply"]),
  status: z.enum(["running", "completed", "failed", "cancelled"]),
  summaryLine: z.string().min(1).max(300),
  durationMs: z.number().nonnegative().nullable().optional(),
  costUsd: z.number().nonnegative().nullable().optional(),
  fallbacksUsed: z.number().int().nonnegative().optional(),
  modelUsed: z.string().max(200).nullable().optional(),
  providerId: z.string().max(100).nullable().optional(),
  errorMessage: z.string().max(500).nullable().optional(),
  steps: z.array(RuntimeActivityStepSchema).max(50),
});
export type RuntimeActivity = z.infer<typeof RuntimeActivitySchema>;

export const RuntimeToolCallRecordSchema = z.object({
  name: z.string().min(1).max(200),
  source: z.enum(["builtin", "mcp"]),
  serverId: z.string().max(120).optional(),
  risk: z.enum(["read", "write", "delete"]),
  status: z.enum(["executed", "approval_required", "error"]),
  durationMs: z.number().nonnegative().optional(),
  approvalRequestId: z.string().max(120).optional(),
});
export type RuntimeToolCallRecord = z.infer<typeof RuntimeToolCallRecordSchema>;

export const RuntimePendingApprovalSchema = z.object({
  approvalRequestId: z.string().min(1).max(120),
  toolName: z.string().min(1).max(200),
  serverId: z.string().min(1).max(120),
  risk: z.enum(["read", "write", "delete"]),
  summary: z.string().min(1).max(500),
});
export type RuntimePendingApproval = z.infer<typeof RuntimePendingApprovalSchema>;

export const UnifiedExecutionResultSchema = z.object({
  mode: ExecutionModeSchema,
  reply: z.string().max(12000),
  agentId: z.string().min(1).max(120),
  agentName: z.string().min(1).max(200),
  runId: z.string().min(1).max(120),
  modelUsed: z.string().max(200).nullable(),
  providerId: z.string().max(100).nullable(),
  latencyMs: z.number().nonnegative(),
  attempts: z.number().int().nonnegative(),
  fallbacksUsed: z.number().int().nonnegative(),
  estimatedInputTokens: z.number().int().nonnegative(),
  estimatedOutputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  allowedMcpServers: z.array(z.string().max(120)).nullable(),
  toolCalls: z.array(RuntimeToolCallRecordSchema),
  pendingApprovals: z.array(RuntimePendingApprovalSchema),
  activity: RuntimeActivitySchema,
  blocked: z.boolean().optional(),
  blockedReason: z.string().max(120).optional(),
});
export type UnifiedExecutionResult = z.infer<typeof UnifiedExecutionResultSchema>;
