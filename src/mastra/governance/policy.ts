import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ModelTier } from "@/mastra/models/config";

/**
 * Single declarative source of truth for ALL runtime cost, latency, reliability,
 * quality, and auto-escalation thresholds in Nura Agent Workspace.
 *
 * Zero magic numbers outside this schema: budget.ts, report-scorer.ts,
 * registry.ts, runner.ts, and UI all read defaults, bounds, and live values here.
 */

export const POLICY_GROUPS = [
  "budget",
  "resilience",
  "quality",
  "escalation",
] as const;
export type PolicyGroupKey = (typeof POLICY_GROUPS)[number];

export const POLICY_HARD_BOUNDS = {
  budget: {
    maxCostUsdPerRun: { min: 0.01, max: 100, step: 0.05 },
    maxCostUsdPerDay: { min: 0.05, max: 1000, step: 0.5 },
    maxSteps: { min: 1, max: 200, step: 1 },
    requireApprovalAboveUsd: { min: 0.01, max: 100, step: 0.05 },
  },
  resilience: {
    failureThreshold: { min: 1, max: 20, step: 1 },
    cooldownMs: { min: 1_000, max: 600_000, step: 1_000 },
    maxRetries: { min: 0, max: 5, step: 1 },
    timeoutMs: { min: 1_000, max: 300_000, step: 1_000 },
    probeTimeoutMs: { min: 500, max: 30_000, step: 500 },
    probeCacheTtlMs: { min: 0, max: 600_000, step: 5_000 },
  },
  quality: {
    minCitationCoverage: { min: 0, max: 100, step: 5 },
    maxHallucinatedCitations: { min: 0, max: 0, step: 1 },
    minCritiquePassScore: { min: 0, max: 100, step: 5 },
    passScoreThreshold: { min: 50, max: 100, step: 1 },
    warnScoreThreshold: { min: 0, max: 99, step: 1 },
    enforceStructuredOutput: { locked: true as const },
  },
  escalation: {
    escalationScoreThreshold: { min: 0, max: 100, step: 5 },
  },
} as const;

export const budgetPolicySchema = z
  .object({
    maxCostUsdPerRun: z
      .number()
      .finite()
      .min(POLICY_HARD_BOUNDS.budget.maxCostUsdPerRun.min)
      .max(POLICY_HARD_BOUNDS.budget.maxCostUsdPerRun.max),
    maxCostUsdPerDay: z
      .number()
      .finite()
      .min(POLICY_HARD_BOUNDS.budget.maxCostUsdPerDay.min)
      .max(POLICY_HARD_BOUNDS.budget.maxCostUsdPerDay.max),
    maxSteps: z
      .number()
      .int()
      .min(POLICY_HARD_BOUNDS.budget.maxSteps.min)
      .max(POLICY_HARD_BOUNDS.budget.maxSteps.max),
    requireApprovalAboveUsd: z
      .number()
      .finite()
      .min(POLICY_HARD_BOUNDS.budget.requireApprovalAboveUsd.min)
      .max(POLICY_HARD_BOUNDS.budget.requireApprovalAboveUsd.max),
  })
  .superRefine((val, ctx) => {
    if (val.requireApprovalAboveUsd > val.maxCostUsdPerRun) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["requireApprovalAboveUsd"],
        message: "requireApprovalAboveUsd must be <= maxCostUsdPerRun.",
      });
    }
    if (val.maxCostUsdPerRun > val.maxCostUsdPerDay) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["maxCostUsdPerRun"],
        message: "maxCostUsdPerRun must be <= maxCostUsdPerDay.",
      });
    }
  });

export const resiliencePolicySchema = z.object({
  failureThreshold: z
    .number()
    .int()
    .min(POLICY_HARD_BOUNDS.resilience.failureThreshold.min)
    .max(POLICY_HARD_BOUNDS.resilience.failureThreshold.max),
  cooldownMs: z
    .number()
    .int()
    .min(POLICY_HARD_BOUNDS.resilience.cooldownMs.min)
    .max(POLICY_HARD_BOUNDS.resilience.cooldownMs.max),
  maxRetries: z
    .number()
    .int()
    .min(POLICY_HARD_BOUNDS.resilience.maxRetries.min)
    .max(POLICY_HARD_BOUNDS.resilience.maxRetries.max),
  timeoutMs: z
    .number()
    .int()
    .min(POLICY_HARD_BOUNDS.resilience.timeoutMs.min)
    .max(POLICY_HARD_BOUNDS.resilience.timeoutMs.max),
  probeTimeoutMs: z
    .number()
    .int()
    .min(POLICY_HARD_BOUNDS.resilience.probeTimeoutMs.min)
    .max(POLICY_HARD_BOUNDS.resilience.probeTimeoutMs.max),
  probeCacheTtlMs: z
    .number()
    .int()
    .min(POLICY_HARD_BOUNDS.resilience.probeCacheTtlMs.min)
    .max(POLICY_HARD_BOUNDS.resilience.probeCacheTtlMs.max),
});

export const qualityPolicySchema = z
  .object({
    minCitationCoverage: z
      .number()
      .int()
      .min(POLICY_HARD_BOUNDS.quality.minCitationCoverage.min)
      .max(POLICY_HARD_BOUNDS.quality.minCitationCoverage.max),
    /** Hard-locked invariant: hallucinated citations are ALWAYS 0. */
    maxHallucinatedCitations: z.literal(0),
    minCritiquePassScore: z
      .number()
      .int()
      .min(POLICY_HARD_BOUNDS.quality.minCritiquePassScore.min)
      .max(POLICY_HARD_BOUNDS.quality.minCritiquePassScore.max),
    passScoreThreshold: z
      .number()
      .int()
      .min(POLICY_HARD_BOUNDS.quality.passScoreThreshold.min)
      .max(POLICY_HARD_BOUNDS.quality.passScoreThreshold.max),
    warnScoreThreshold: z
      .number()
      .int()
      .min(POLICY_HARD_BOUNDS.quality.warnScoreThreshold.min)
      .max(POLICY_HARD_BOUNDS.quality.warnScoreThreshold.max),
    /** Hard-locked invariant: structured Zod output is ALWAYS enforced. */
    enforceStructuredOutput: z.literal(true),
  })
  .superRefine((val, ctx) => {
    if (val.warnScoreThreshold >= val.passScoreThreshold) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["warnScoreThreshold"],
        message: "warnScoreThreshold must be strictly less than passScoreThreshold.",
      });
    }
  });

export const escalationPolicySchema = z.object({
  enabled: z.boolean(),
  escalationScoreThreshold: z
    .number()
    .int()
    .min(POLICY_HARD_BOUNDS.escalation.escalationScoreThreshold.min)
    .max(POLICY_HARD_BOUNDS.escalation.escalationScoreThreshold.max),
  maxEscalationTier: z.enum(["standard", "deep"]),
});

export const policyConfigSchema = z.object({
  budget: budgetPolicySchema,
  resilience: resiliencePolicySchema,
  quality: qualityPolicySchema,
  escalation: escalationPolicySchema,
});

export const versionedPolicyFileSchema = z.object({
  version: z.number().int().min(1),
  updatedAt: z.string().nullable(),
  policy: policyConfigSchema,
});

export type BudgetPolicyConfig = z.infer<typeof budgetPolicySchema>;
export type ResiliencePolicyConfig = z.infer<typeof resiliencePolicySchema>;
export type QualityPolicyConfig = z.infer<typeof qualityPolicySchema>;
export type EscalationPolicyConfig = z.infer<typeof escalationPolicySchema>;
export type PolicyConfig = z.infer<typeof policyConfigSchema>;
export type VersionedPolicyFile = z.infer<typeof versionedPolicyFileSchema>;

export const DEFAULT_POLICY: PolicyConfig = {
  budget: {
    maxCostUsdPerRun: 1.0,
    maxCostUsdPerDay: 10.0,
    maxSteps: 25,
    requireApprovalAboveUsd: 0.5,
  },
  resilience: {
    failureThreshold: 3,
    cooldownMs: 30_000,
    maxRetries: 2,
    timeoutMs: 30_000,
    probeTimeoutMs: 4_000,
    probeCacheTtlMs: 60_000,
  },
  quality: {
    minCitationCoverage: 50,
    maxHallucinatedCitations: 0,
    minCritiquePassScore: 75,
    passScoreThreshold: 85,
    warnScoreThreshold: 60,
    enforceStructuredOutput: true,
  },
  escalation: {
    enabled: true,
    escalationScoreThreshold: 75,
    maxEscalationTier: "deep",
  },
};

export interface PolicyFieldMeta {
  group: PolicyGroupKey;
  key: string;
  label: { vi: string; en: string };
  description: { vi: string; en: string };
  unit?: string;
  type: "number" | "boolean" | "enum";
  min?: number;
  max?: number;
  step?: number;
  options?: readonly string[];
  locked?: boolean;
}

export const POLICY_FIELD_METADATA: readonly PolicyFieldMeta[] = [
  // (a) Cost & Step Budget
  {
    group: "budget",
    key: "maxCostUsdPerRun",
    label: { vi: "Trần chi phí / lần chạy", en: "Max Cost / Run" },
    description: {
      vi: "Chặn fail-closed khi chi phí 1 run đạt ngưỡng; tạo approval_request để vượt trần.",
      en: "Fails closed when a single run hits this spend cap; requires approval queue to override.",
    },
    unit: "USD",
    type: "number",
    ...POLICY_HARD_BOUNDS.budget.maxCostUsdPerRun,
  },
  {
    group: "budget",
    key: "maxCostUsdPerDay",
    label: { vi: "Trần chi phí / ngày", en: "Max Cost / Day" },
    description: {
      vi: "Tổng ngân sách tối đa cho toàn workspace trong 1 ngày UTC.",
      en: "Maximum total spend allowed across the workspace per UTC day.",
    },
    unit: "USD",
    type: "number",
    ...POLICY_HARD_BOUNDS.budget.maxCostUsdPerDay,
  },
  {
    group: "budget",
    key: "maxSteps",
    label: { vi: "Số bước tối đa / run", en: "Max Steps / Run" },
    description: {
      vi: "Giới hạn số bước vòng lặp agent để chống runaway loop.",
      en: "Caps agent execution steps per run to prevent runaway loops.",
    },
    unit: "steps",
    type: "number",
    ...POLICY_HARD_BOUNDS.budget.maxSteps,
  },
  {
    group: "budget",
    key: "requireApprovalAboveUsd",
    label: { vi: "Yêu cầu duyệt khi vượt", en: "Approval Threshold" },
    description: {
      vi: "Từ mức chi phí này trở lên phải qua hàng đợi phê duyệt và khóa auto-escalation.",
      en: "Spend at or above this threshold requires human approval and pauses auto-escalation.",
    },
    unit: "USD",
    type: "number",
    ...POLICY_HARD_BOUNDS.budget.requireApprovalAboveUsd,
  },

  // (b) Resilience & Circuit Breaker
  {
    group: "resilience",
    key: "failureThreshold",
    label: { vi: "Ngưỡng lỗi mở breaker", en: "Failure Threshold" },
    description: {
      vi: "Số lỗi liên tiếp trước khi ngắt mạch provider (lỗi auth ngắt ngay lập tức).",
      en: "Consecutive failures before opening a provider circuit breaker (auth errors open immediately).",
    },
    unit: "errors",
    type: "number",
    ...POLICY_HARD_BOUNDS.resilience.failureThreshold,
  },
  {
    group: "resilience",
    key: "cooldownMs",
    label: { vi: "Thời gian hồi breaker", en: "Breaker Cooldown" },
    description: {
      vi: "Thời gian chờ ở trạng thái open trước khi chuyển half_open thử lại.",
      en: "Wait duration in open state before transitioning to half_open for a probe.",
    },
    unit: "ms",
    type: "number",
    ...POLICY_HARD_BOUNDS.resilience.cooldownMs,
  },
  {
    group: "resilience",
    key: "maxRetries",
    label: { vi: "Số lần retry mặc định", en: "Default Max Retries" },
    description: {
      vi: "Số lần thử lại cho lỗi tạm thời (429, 5xx, timeout, network) trước khi fallback.",
      en: "Retries for transient errors (429, 5xx, timeout, network) before falling back.",
    },
    unit: "retries",
    type: "number",
    ...POLICY_HARD_BOUNDS.resilience.maxRetries,
  },
  {
    group: "resilience",
    key: "timeoutMs",
    label: { vi: "Timeout thực thi mặc định", en: "Default Timeout" },
    description: {
      vi: "Giới hạn độ trễ mỗi lời gọi model khi tier chưa khai báo timeoutMs riêng.",
      en: "Default per-call latency timeout when a tier has no explicit override.",
    },
    unit: "ms",
    type: "number",
    ...POLICY_HARD_BOUNDS.resilience.timeoutMs,
  },
  {
    group: "resilience",
    key: "probeTimeoutMs",
    label: { vi: "Timeout probe provider", en: "Probe Timeout" },
    description: {
      vi: "Thời gian tối đa chờ phản hồi kiểm tra sức khỏe endpoint provider.",
      en: "Max wait time for provider health probe endpoints.",
    },
    unit: "ms",
    type: "number",
    ...POLICY_HARD_BOUNDS.resilience.probeTimeoutMs,
  },
  {
    group: "resilience",
    key: "probeCacheTtlMs",
    label: { vi: "TTL cache probe", en: "Probe Cache TTL" },
    description: {
      vi: "Thời gian tái sử dụng kết quả probe gần nhất trước khi gọi lại live endpoint.",
      en: "Duration to cache the latest probe result before re-hitting live endpoints.",
    },
    unit: "ms",
    type: "number",
    ...POLICY_HARD_BOUNDS.resilience.probeCacheTtlMs,
  },

  // (c) Quality & Accuracy Gates
  {
    group: "quality",
    key: "minCitationCoverage",
    label: { vi: "Độ phủ trích dẫn tối thiểu", en: "Min Citation Coverage" },
    description: {
      vi: "Tỷ lệ mục nội dung phải có [C#] tối thiểu để báo cáo đạt chuẩn PASS.",
      en: "Minimum percentage of sections with inline [C#] citations required for PASS.",
    },
    unit: "%",
    type: "number",
    ...POLICY_HARD_BOUNDS.quality.minCitationCoverage,
  },
  {
    group: "quality",
    key: "maxHallucinatedCitations",
    label: { vi: "Trích dẫn bịa tối đa", en: "Max Hallucinated Citations" },
    description: {
      vi: "Bất biến cứng: luôn khóa bằng 0. Mọi [C#] không tồn tại đều đánh FAIL.",
      en: "Hard invariant: locked at 0. Any unbacked [C#] reference hard-fails the report.",
    },
    unit: "ids",
    type: "number",
    min: 0,
    max: 0,
    step: 1,
    locked: true,
  },
  {
    group: "quality",
    key: "minCritiquePassScore",
    label: { vi: "Điểm Critic tối thiểu", en: "Min Critic Pass Score" },
    description: {
      vi: "Ngưỡng điểm để Critic chấp nhận bằng chứng thay vì tạo truy vấn bổ sung.",
      en: "Minimum score for the Critic gate to accept evidence without follow-up queries.",
    },
    unit: "pts",
    type: "number",
    ...POLICY_HARD_BOUNDS.quality.minCritiquePassScore,
  },
  {
    group: "quality",
    key: "passScoreThreshold",
    label: { vi: "Ngưỡng điểm PASS", en: "PASS Score Threshold" },
    description: {
      vi: "Điểm tổng report-scorer >= ngưỡng này (và đạt độ phủ) để xếp loại PASS.",
      en: "Overall report-scorer threshold required for PASS verdict.",
    },
    unit: "pts",
    type: "number",
    ...POLICY_HARD_BOUNDS.quality.passScoreThreshold,
  },
  {
    group: "quality",
    key: "warnScoreThreshold",
    label: { vi: "Ngưỡng điểm WARN", en: "WARN Score Threshold" },
    description: {
      vi: "Điểm tổng dưới ngưỡng này sẽ bị đánh FAIL (phải nhỏ hơn ngưỡng PASS).",
      en: "Overall score below this threshold is marked FAIL (must be < PASS threshold).",
    },
    unit: "pts",
    type: "number",
    ...POLICY_HARD_BOUNDS.quality.warnScoreThreshold,
  },
  {
    group: "quality",
    key: "enforceStructuredOutput",
    label: { vi: "Bắt buộc Structured Output", en: "Enforce Structured Output" },
    description: {
      vi: "Bất biến cứng: luôn bật Zod schema validation cho toàn bộ sub-agent.",
      en: "Hard invariant: always enforces Zod structured output across all sub-agents.",
    },
    type: "boolean",
    locked: true,
  },

  // (d) Auto-Escalation
  {
    group: "escalation",
    key: "enabled",
    label: { vi: "Bật tự động nâng tier", en: "Enable Auto-Escalation" },
    description: {
      vi: "Tự động nâng fast -> standard -> deep khi điểm thấp hoặc validation lỗi.",
      en: "Automatically escalates fast -> standard -> deep on low score or validation failure.",
    },
    type: "boolean",
  },
  {
    group: "escalation",
    key: "escalationScoreThreshold",
    label: { vi: "Ngưỡng điểm kích hoạt nâng tier", en: "Escalation Score Threshold" },
    description: {
      vi: "Khi điểm scorer/validation < ngưỡng này và còn ngân sách, nâng lên tier cao hơn.",
      en: "When scorer/validation score is below this threshold and budget allows, escalate tier.",
    },
    unit: "pts",
    type: "number",
    ...POLICY_HARD_BOUNDS.escalation.escalationScoreThreshold,
  },
  {
    group: "escalation",
    key: "maxEscalationTier",
    label: { vi: "Tier trần khi nâng cấp", en: "Max Escalation Tier" },
    description: {
      vi: "Giới hạn tier cao nhất mà auto-escalation được phép nâng tới.",
      en: "Highest model tier auto-escalation is allowed to promote to.",
    },
    type: "enum",
    options: ["standard", "deep"],
  },
];

export class PolicyVersionConflictError extends Error {
  readonly currentVersion: number;
  readonly expectedVersion: number;

  constructor(expectedVersion: number, currentVersion: number) {
    super(
      `Policy version conflict: expected v${expectedVersion}, current is v${currentVersion}. Reload and try again.`,
    );
    this.name = "PolicyVersionConflictError";
    this.expectedVersion = expectedVersion;
    this.currentVersion = currentVersion;
  }
}

export class PolicyInvariantError extends Error {
  readonly violations: string[];

  constructor(violations: string[]) {
    super(`Hard policy invariant violation: ${violations.join("; ")}`);
    this.name = "PolicyInvariantError";
    this.violations = violations;
  }
}

function getPolicyConfigPath(): string {
  return path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    process.env.POLICY_CONFIG_PATH ?? "policy.config.json",
  );
}

function parsePositiveEnvNumber(key: string, fallback: number): number {
  const raw = process.env[key]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

/**
 * Returns default policy seeded with legacy env overrides if present.
 */
export function getDefaultPolicyConfig(options?: {
  ignoreEnvOverrides?: boolean;
}): PolicyConfig {
  const base: PolicyConfig = structuredClone(DEFAULT_POLICY);
  if (options?.ignoreEnvOverrides) return base;

  const envRun = parsePositiveEnvNumber(
    "MAX_COST_USD_PER_RUN",
    base.budget.maxCostUsdPerRun,
  );
  const envDay = parsePositiveEnvNumber(
    "MAX_COST_USD_PER_DAY",
    base.budget.maxCostUsdPerDay,
  );
  const envSteps = Math.max(
    POLICY_HARD_BOUNDS.budget.maxSteps.min,
    Math.min(
      POLICY_HARD_BOUNDS.budget.maxSteps.max,
      Math.floor(
        parsePositiveEnvNumber("MAX_STEPS_PER_RUN", base.budget.maxSteps),
      ),
    ),
  );

  base.budget.maxCostUsdPerRun = Math.min(
    POLICY_HARD_BOUNDS.budget.maxCostUsdPerRun.max,
    Math.max(POLICY_HARD_BOUNDS.budget.maxCostUsdPerRun.min, envRun),
  );
  base.budget.maxCostUsdPerDay = Math.min(
    POLICY_HARD_BOUNDS.budget.maxCostUsdPerDay.max,
    Math.max(
      POLICY_HARD_BOUNDS.budget.maxCostUsdPerDay.min,
      Math.max(envDay, base.budget.maxCostUsdPerRun),
    ),
  );
  base.budget.maxSteps = envSteps;
  base.budget.requireApprovalAboveUsd = Math.min(
    base.budget.requireApprovalAboveUsd,
    base.budget.maxCostUsdPerRun,
  );

  return base;
}

/**
 * Checks non-negotiable hard invariants even against raw untrusted payloads.
 */
export function checkPolicyHardInvariants(raw: unknown): string[] {
  const violations: string[] = [];
  if (!raw || typeof raw !== "object") {
    return ["Policy payload must be an object."];
  }
  const obj = raw as Record<string, unknown>;
  const quality = obj.quality as Record<string, unknown> | undefined;
  if (!quality || typeof quality !== "object") {
    violations.push("Missing quality policy group.");
  } else {
    if (quality.maxHallucinatedCitations !== 0) {
      violations.push(
        "Citation integrity gate is hard-locked: maxHallucinatedCitations must be exactly 0.",
      );
    }
    if (quality.enforceStructuredOutput !== true) {
      violations.push(
        "Structured output gate is hard-locked: enforceStructuredOutput must be true.",
      );
    }
  }

  const budget = obj.budget as Record<string, unknown> | undefined;
  if (budget && typeof budget === "object") {
    const perRun = Number(budget.maxCostUsdPerRun);
    const perDay = Number(budget.maxCostUsdPerDay);
    const approval = Number(budget.requireApprovalAboveUsd);
    if (Number.isFinite(perRun) && Number.isFinite(approval) && approval > perRun) {
      violations.push(
        "Budget invariant: requireApprovalAboveUsd cannot exceed maxCostUsdPerRun.",
      );
    }
    if (Number.isFinite(perRun) && Number.isFinite(perDay) && perRun > perDay) {
      violations.push(
        "Budget invariant: maxCostUsdPerRun cannot exceed maxCostUsdPerDay.",
      );
    }
  }

  return violations;
}

export function loadPolicyConfig(): {
  source: "file" | "default";
  version: number;
  updatedAt: string | null;
  policy: PolicyConfig;
} {
  const filePath = getPolicyConfigPath();
  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      const parsed = versionedPolicyFileSchema.safeParse(raw);
      if (parsed.success) {
        return {
          source: "file",
          version: parsed.data.version,
          updatedAt: parsed.data.updatedAt,
          policy: parsed.data.policy,
        };
      }
      console.warn(
        `[policy-control-plane] Config at ${filePath} failed schema validation; falling back to defaults.`,
      );
    } catch (err) {
      console.warn(
        `[policy-control-plane] Failed to parse ${filePath}; falling back to defaults.`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return {
    source: "default",
    version: 1,
    updatedAt: null,
    policy: getDefaultPolicyConfig(),
  };
}

function writePolicyFile(record: VersionedPolicyFile): void {
  const filePath = getPolicyConfigPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function savePolicyConfig(input: {
  policy: unknown;
  expectedVersion?: number;
}): VersionedPolicyFile {
  const current = loadPolicyConfig();
  if (
    input.expectedVersion !== undefined &&
    input.expectedVersion !== current.version
  ) {
    throw new PolicyVersionConflictError(
      input.expectedVersion,
      current.version,
    );
  }

  const hardViolations = checkPolicyHardInvariants(input.policy);
  if (hardViolations.length > 0) {
    throw new PolicyInvariantError(hardViolations);
  }

  const validated = policyConfigSchema.parse(input.policy);
  const next: VersionedPolicyFile = {
    version: current.version + 1,
    updatedAt: new Date().toISOString(),
    policy: validated,
  };
  writePolicyFile(next);
  return next;
}

export function resetPolicyGroup(input: {
  group: PolicyGroupKey | "all";
  expectedVersion?: number;
}): VersionedPolicyFile {
  const current = loadPolicyConfig();
  if (
    input.expectedVersion !== undefined &&
    input.expectedVersion !== current.version
  ) {
    throw new PolicyVersionConflictError(
      input.expectedVersion,
      current.version,
    );
  }

  const defaults = getDefaultPolicyConfig({ ignoreEnvOverrides: true });
  const nextPolicy: PolicyConfig =
    input.group === "all"
      ? defaults
      : {
          ...current.policy,
          [input.group]: defaults[input.group],
        };

  return savePolicyConfig({
    policy: nextPolicy,
    expectedVersion: current.version,
  });
}

export interface EscalationDecision {
  shouldEscalate: boolean;
  nextTier: ModelTier | null;
  reason:
    | "disabled"
    | "score_ok"
    | "already_at_max_tier"
    | "budget_cap_blocked"
    | "approval_threshold_blocked"
    | "escalate_low_score"
    | "escalate_validation_failed";
  blockedByBudget: boolean;
}

const TIER_ORDER: readonly ModelTier[] = ["fast", "standard", "deep"];

/**
 * Pure fail-closed auto-escalation decision:
 * Promotes `fast -> standard -> deep` when `score < escalationScoreThreshold`
 * or `validationFailed === true`, ONLY while remaining strictly within budget
 * and below `requireApprovalAboveUsd`.
 */
export function decideTierEscalation(input: {
  currentTier: ModelTier;
  score?: number | null;
  validationFailed?: boolean;
  budgetSnapshot?: {
    runCostUsd: number;
    dailyCostUsd: number;
    stepsUsed: number;
  };
  policy?: PolicyConfig;
}): EscalationDecision {
  const policy = input.policy ?? loadPolicyConfig().policy;
  if (!policy.escalation.enabled) {
    return {
      shouldEscalate: false,
      nextTier: null,
      reason: "disabled",
      blockedByBudget: false,
    };
  }

  const lowScore =
    typeof input.score === "number" &&
    Number.isFinite(input.score) &&
    input.score < policy.escalation.escalationScoreThreshold;
  const triggered = Boolean(input.validationFailed) || lowScore;
  if (!triggered) {
    return {
      shouldEscalate: false,
      nextTier: null,
      reason: "score_ok",
      blockedByBudget: false,
    };
  }

  const curIdx = TIER_ORDER.indexOf(input.currentTier);
  const maxIdx = TIER_ORDER.indexOf(policy.escalation.maxEscalationTier);
  if (curIdx < 0 || curIdx >= maxIdx) {
    return {
      shouldEscalate: false,
      nextTier: null,
      reason: "already_at_max_tier",
      blockedByBudget: false,
    };
  }

  if (input.budgetSnapshot) {
    const { runCostUsd, dailyCostUsd, stepsUsed } = input.budgetSnapshot;
    if (
      stepsUsed >= policy.budget.maxSteps ||
      runCostUsd >= policy.budget.maxCostUsdPerRun ||
      dailyCostUsd >= policy.budget.maxCostUsdPerDay
    ) {
      return {
        shouldEscalate: false,
        nextTier: null,
        reason: "budget_cap_blocked",
        blockedByBudget: true,
      };
    }
    if (runCostUsd >= policy.budget.requireApprovalAboveUsd) {
      return {
        shouldEscalate: false,
        nextTier: null,
        reason: "approval_threshold_blocked",
        blockedByBudget: true,
      };
    }
  }

  return {
    shouldEscalate: true,
    nextTier: TIER_ORDER[curIdx + 1],
    reason: input.validationFailed
      ? "escalate_validation_failed"
      : "escalate_low_score",
    blockedByBudget: false,
  };
}
