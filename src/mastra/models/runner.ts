import {
  type AgentRoleKey,
  type ModelRoutingConfig,
  type ModelTier,
  type RoutingRankingStrategy,
  type SkippedCandidate,
  loadModelRoutingConfig,
  resolveExecutionChain,
} from "./config";
import {
  getAvailablePoolKeys,
  recordPoolKeyFailure,
  recordPoolKeySuccess,
  type PoolKeySlot,
} from "./key-pool";
import {
  type ProviderErrorClass,
  type ProviderId,
  getActiveModelOverride,
  getProviderDefinition,
  getProviderIdFromModel,
  recordProviderFailure,
  recordProviderSuccess,
  redactSecrets,
  runWithActiveModel,
} from "./registry";
import {
  BudgetExceededError,
  type BudgetPolicy,
  type BudgetSnapshot,
  enforceBudgetCap,
} from "../governance/budget";
import {
  decideTierEscalation,
  loadPolicyConfig,
  type PolicyConfig,
} from "../governance/policy";

export { getActiveModelOverride };

export interface ClassifiedError {
  errorClass: ProviderErrorClass;
  retryable: boolean;
  statusCode: number | null;
  message: string;
}

export interface AttemptRecord {
  tier: ModelTier;
  model: string;
  providerId: ProviderId | null;
  source: "primary" | "fallback";
  attempt: number;
  keyHint?: string;
  ok: boolean;
  latencyMs: number;
  errorClass: ProviderErrorClass | null;
  errorMessage: string | null;
}

export interface ExecutionTelemetryEvent {
  id: string;
  runId?: string | null;
  role: AgentRoleKey;
  model: string | null;
  providerId: ProviderId | null;
  startTier: ModelTier;
  finalTier: ModelTier | null;
  attempts: number;
  fallbacksUsed: number;
  latencyMs: number;
  outcome: "ok" | "exhausted" | "no_candidates" | "budget_blocked";
  errorClass: ProviderErrorClass | null;
  skippedCount: number;
  timestamp: string;
}

export interface ExecutionResult<T> {
  value: T;
  role: AgentRoleKey;
  model: string;
  providerId: ProviderId | null;
  tier: ModelTier;
  attempts: number;
  fallbacksUsed: number;
  latencyMs: number;
  skipped: SkippedCandidate[];
  history: AttemptRecord[];
}

export class InvalidStructuredOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidStructuredOutputError";
  }
}

export class RoutingExhaustedError extends Error {
  readonly role: AgentRoleKey;
  readonly reason: "no_candidates" | "all_failed";
  readonly skipped: SkippedCandidate[];
  readonly history: AttemptRecord[];

  constructor(
    role: AgentRoleKey,
    reason: "no_candidates" | "all_failed",
    skipped: SkippedCandidate[],
    history: AttemptRecord[],
  ) {
    const summary =
      reason === "no_candidates"
        ? `No executable model available for role "${role}" (skipped: ${skipped.length}).`
        : `All ${history.length} attempt(s) failed for role "${role}".`;
    super(summary);
    this.name = "RoutingExhaustedError";
    this.role = role;
    this.reason = reason;
    this.skipped = skipped;
    this.history = history;
  }
}

const MAX_TELEMETRY_EVENTS = 100;
const telemetryBuffer: ExecutionTelemetryEvent[] = [];
let telemetryHook: ((event: ExecutionTelemetryEvent) => void) | null = null;

export function setExecutionTelemetryHook(
  hook: ((event: ExecutionTelemetryEvent) => void) | null,
): void {
  telemetryHook = hook;
}

function pushTelemetry(event: ExecutionTelemetryEvent): void {
  telemetryBuffer.unshift(event);
  if (telemetryBuffer.length > MAX_TELEMETRY_EVENTS) {
    telemetryBuffer.length = MAX_TELEMETRY_EVENTS;
  }
  telemetryHook?.(event);
}

export function listExecutionTelemetry(limit: number = 30): ExecutionTelemetryEvent[] {
  return telemetryBuffer.slice(0, Math.max(1, Math.min(limit, MAX_TELEMETRY_EVENTS)));
}

export function clearExecutionTelemetry(): void {
  telemetryBuffer.length = 0;
}

function extractStatusCode(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const obj = err as Record<string, unknown>;
  for (const key of ["statusCode", "status"]) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
  }
  const message = typeof obj.message === "string" ? obj.message : "";
  const match = message.match(/\b(400|401|403|404|408|422|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : null;
}

const RATE_LIMIT_DEFAULT_BASE_DELAY_MS = 2_000;
const MAX_BACKOFF_DELAY_MS = 30_000;

/**
 * Extracts a server-requested retry delay (in ms) from HTTP `Retry-After`
 * headers or provider error messages (e.g. Google Gemini's `Please retry in 12.3s`).
 */
export function extractRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const obj = err as Record<string, unknown>;

  let headerVal: string | null = null;
  const responseHeaders = obj.responseHeaders;
  if (responseHeaders && typeof responseHeaders === "object") {
    const rec = responseHeaders as Record<string, unknown>;
    const raw = rec["retry-after"] ?? rec["Retry-After"];
    if (typeof raw === "string") headerVal = raw;
  }
  if (!headerVal && obj.headers && typeof (obj.headers as { get?: unknown }).get === "function") {
    headerVal = (obj.headers as { get: (name: string) => string | null }).get("retry-after");
  }
  if (headerVal) {
    const trimmed = headerVal.trim();
    const asSeconds = Number(trimmed);
    if (Number.isFinite(asSeconds) && asSeconds >= 0) {
      return Math.min(Math.round(asSeconds * 1000), MAX_BACKOFF_DELAY_MS);
    }
    const asDate = Date.parse(trimmed);
    if (Number.isFinite(asDate)) {
      return Math.min(Math.max(0, asDate - Date.now()), MAX_BACKOFF_DELAY_MS);
    }
  }

  const message = typeof obj.message === "string" ? obj.message : "";
  const secMatch = message.match(
    /(?:retry[- ]after|please retry in|retrydelay"?\s*:\s*"?)\s*(\d+(?:\.\d+)?)\s*s\b/i,
  );
  if (secMatch) {
    const secs = Number(secMatch[1]);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(Math.round(secs * 1000), MAX_BACKOFF_DELAY_MS);
    }
  }
  return null;
}

/**
 * Classifies provider errors so retry/fallback/circuit-breaker decisions are
 * deterministic and never leak secret tokens.
 */
export function classifyProviderError(err: unknown): ClassifiedError {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const message = redactSecrets(rawMessage).slice(0, 220);
  const lower = message.toLowerCase();
  const statusCode = extractStatusCode(err);

  if (
    err instanceof InvalidStructuredOutputError ||
    (err instanceof Error &&
      (err.name === "NoObjectGeneratedError" || err.name === "AI_NoObjectGeneratedError")) ||
    lower.includes("empty structured output") ||
    lower.includes("no object generated")
  ) {
    return { errorClass: "invalid_output", retryable: false, statusCode: null, message };
  }

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    lower.includes("invalid api key") ||
    lower.includes("unauthorized") ||
    lower.includes("authentication")
  ) {
    return { errorClass: "auth", retryable: false, statusCode, message };
  }

  if (
    statusCode === 429 ||
    lower.includes("rate limit") ||
    lower.includes("quota exceeded") ||
    lower.includes("too many requests")
  ) {
    return { errorClass: "rate_limit", retryable: true, statusCode, message };
  }

  if (
    statusCode === 408 ||
    statusCode === 504 ||
    (err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError")) ||
    lower.includes("timeout") ||
    lower.includes("timed out")
  ) {
    return { errorClass: "timeout", retryable: true, statusCode, message };
  }

  if (
    (statusCode !== null && statusCode >= 500) ||
    lower.includes("overloaded") ||
    lower.includes("bad gateway") ||
    lower.includes("service unavailable")
  ) {
    return { errorClass: "server", retryable: true, statusCode, message };
  }

  if (statusCode === 400 || statusCode === 404 || statusCode === 422) {
    return { errorClass: "invalid_request", retryable: false, statusCode, message };
  }

  return { errorClass: "network", retryable: true, statusCode, message };
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ExecuteWithRoutingOptions<T> {
  role: AgentRoleKey;
  /**
   * Role whose model chain serves this call (default `role`). Budget, telemetry
   * and the active-model pin stay on `role`.
   */
  chainRole?: AgentRoleKey;
  runId?: string | null;
  actorRole?: string;
  stepsUsed?: number;
  budgetPolicy?: BudgetPolicy;
  budgetSnapshot?: BudgetSnapshot;
  policy?: PolicyConfig;
  enforceBudget?: boolean;
  routing?: ModelRoutingConfig;
  startTier?: ModelTier;
  escalate?: boolean;
  respectCircuitBreaker?: boolean;
  strategy?: RoutingRankingStrategy;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  nowMs?: () => number;
  /**
   * Optional quality/validation scorer evaluated after a successful call.
   * When `score < policy.escalation.escalationScoreThreshold` or
   * `validationFailed === true`, auto-escalates `fast -> standard -> deep`
   * if budget cap and approval threshold allow.
   */
  evaluateQuality?: (value: T) => { score: number; validationFailed?: boolean };
  execute: (ctx: {
    model: string;
    providerId: ProviderId | null;
    tier: ModelTier;
    attempt: number;
    source: "primary" | "fallback";
    apiKey?: string;
    keyHint?: string;
    keyPoolIndex?: number;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }) => Promise<T>;
}

/**
 * Executes an agent operation through the full 3-tier fallback chain:
 * - Enforces budget cap fail-closed when `enforceBudget` is enabled (or `runId` provided).
 * - Auth errors skip immediately (0 retries) and open the circuit breaker.
 * - Rate-limit / 5xx / timeout / network errors retry up to `maxRetries` with backoff.
 * - Falls back to secondary models and escalates across fast -> standard -> deep.
 * - Uses AsyncLocalStorage so parallel agents never clobber each other's model.
 */
export async function executeWithRoutingChain<T>(
  options: ExecuteWithRoutingOptions<T>,
): Promise<ExecutionResult<T>> {
  const routing = options.routing ?? loadModelRoutingConfig().routing;
  const activePolicy = options.policy ?? loadPolicyConfig().policy;
  const resolved = resolveExecutionChain(options.chainRole ?? options.role, routing, {
    startTier: options.startTier,
    escalate: options.escalate ?? true,
    respectCircuitBreaker: options.respectCircuitBreaker ?? true,
    strategy: options.strategy,
  });

  const nowFn = options.nowMs ?? (() => Date.now());
  const sleepFn = options.sleep ?? defaultSleep;
  const baseDelayMs = options.baseDelayMs ?? 150;
  const startedAt = nowFn();

  const shouldEnforceBudget = options.enforceBudget ?? Boolean(options.runId);
  let liveBudgetSnapshot: BudgetSnapshot | undefined = options.budgetSnapshot;
  if (shouldEnforceBudget) {
    try {
      liveBudgetSnapshot = await enforceBudgetCap({
        runId: options.runId,
        actorRole: options.actorRole,
        role: options.role,
        stepsUsed: options.stepsUsed ?? 0,
        policy: options.budgetPolicy ?? activePolicy.budget,
      });
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        pushTelemetry({
          id: `tel_${nowFn()}_${Math.random().toString(36).slice(2, 7)}`,
          runId: options.runId ?? null,
          role: options.role,
          model: null,
          providerId: null,
          startTier: resolved.startTier,
          finalTier: null,
          attempts: 0,
          fallbacksUsed: 0,
          latencyMs: Math.max(0, nowFn() - startedAt),
          outcome: "budget_blocked",
          errorClass: null,
          skippedCount: resolved.skipped.length,
          timestamp: new Date(nowFn()).toISOString(),
        });
      }
      throw err;
    }
  }

  if (resolved.candidates.length === 0) {
    pushTelemetry({
      id: `tel_${startedAt}_${Math.random().toString(36).slice(2, 7)}`,
      runId: options.runId ?? null,
      role: options.role,
      model: null,
      providerId: null,
      startTier: resolved.startTier,
      finalTier: null,
      attempts: 0,
      fallbacksUsed: 0,
      latencyMs: 0,
      outcome: "no_candidates",
      errorClass: null,
      skippedCount: resolved.skipped.length,
      timestamp: new Date(startedAt).toISOString(),
    });
    throw new RoutingExhaustedError(
      options.role,
      "no_candidates",
      resolved.skipped,
      [],
    );
  }

  const history: AttemptRecord[] = [];
  let totalAttempts = 0;

  for (let candIdx = 0; candIdx < resolved.candidates.length; candIdx += 1) {
    const candidate = resolved.candidates[candIdx];
    const providerId = getProviderIdFromModel(candidate.model);
    const providerDef = providerId ? getProviderDefinition(providerId) : null;
    const poolKeys: Array<PoolKeySlot | null> =
      providerId && providerDef && !providerDef.requiresBaseUrlOnly
        ? (() => {
            const avail = getAvailablePoolKeys(
              providerId,
              providerDef.envVar,
              nowFn(),
            );
            return avail.length > 0 ? avail : [null];
          })()
        : [null];

    const hasMultipleKeys = poolKeys.length > 1;
    const maxAttempts =
      1 +
      Math.max(
        0,
        Math.min(candidate.maxRetries, activePolicy.resilience.maxRetries),
      );
    const effectiveTimeoutMs =
      candidate.timeoutMs ?? activePolicy.resilience.timeoutMs;

    let escalatedCandidate = false;
    let succeeded = false;

    for (let keyIdx = 0; keyIdx < poolKeys.length && !succeeded; keyIdx += 1) {
      const keySlot = poolKeys[keyIdx];
      const hasMoreKeys = keyIdx < poolKeys.length - 1;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        totalAttempts += 1;
        const attemptStart = nowFn();

        try {
          const value = await runWithActiveModel(
            options.role,
            candidate.model,
            candidate.tier,
            () =>
              options.execute({
                model: candidate.model,
                providerId,
                tier: candidate.tier,
                attempt,
                source: candidate.source,
                ...(keySlot
                  ? {
                      apiKey: keySlot.rawKey,
                      keyHint: keySlot.hint,
                      keyPoolIndex: keySlot.index,
                    }
                  : {}),
                temperature: candidate.temperature,
                maxTokens: candidate.maxTokens,
                timeoutMs: effectiveTimeoutMs,
              }),
          );

          const attemptLatency = Math.max(0, nowFn() - attemptStart);
          const totalLatency = Math.max(0, nowFn() - startedAt);
          if (providerId) {
            if (keySlot) recordPoolKeySuccess(providerId, keySlot.keyHash);
            recordProviderSuccess(providerId);
          }

          if (options.evaluateQuality) {
            const qualityCheck = options.evaluateQuality(value);
            const escalation = decideTierEscalation({
              currentTier: candidate.tier,
              score: qualityCheck.score,
              validationFailed: qualityCheck.validationFailed,
              budgetSnapshot: liveBudgetSnapshot,
              policy: activePolicy,
            });
            if (escalation.shouldEscalate && escalation.nextTier) {
              const tierRank: Record<ModelTier, number> = {
                fast: 0,
                standard: 1,
                deep: 2,
              };
              const curRank = tierRank[candidate.tier];
              const maxRank = tierRank[activePolicy.escalation.maxEscalationTier];
              const nextIdx = resolved.candidates.findIndex(
                (c, i) =>
                  i > candIdx &&
                  tierRank[c.tier] > curRank &&
                  tierRank[c.tier] <= maxRank,
              );
              if (nextIdx > candIdx) {
                const targetTier = resolved.candidates[nextIdx].tier;
                history.push({
                  tier: candidate.tier,
                  model: candidate.model,
                  providerId,
                  source: candidate.source,
                  attempt,
                  ...(keySlot ? { keyHint: keySlot.hint } : {}),
                  ok: false,
                  latencyMs: attemptLatency,
                  errorClass: null,
                  errorMessage: `Auto-escalated ${candidate.tier} -> ${targetTier} (${escalation.reason}, score=${qualityCheck.score})`,
                });
                candIdx = nextIdx - 1;
                escalatedCandidate = true;
                break;
              }
            }
          }

          history.push({
            tier: candidate.tier,
            model: candidate.model,
            providerId,
            source: candidate.source,
            attempt,
            ...(keySlot ? { keyHint: keySlot.hint } : {}),
            ok: true,
            latencyMs: attemptLatency,
            errorClass: null,
            errorMessage: null,
          });

          pushTelemetry({
            id: `tel_${nowFn()}_${Math.random().toString(36).slice(2, 7)}`,
            runId: options.runId ?? null,
            role: options.role,
            model: candidate.model,
            providerId,
            startTier: resolved.startTier,
            finalTier: candidate.tier,
            attempts: totalAttempts,
            fallbacksUsed: candIdx,
            latencyMs: totalLatency,
            outcome: "ok",
            errorClass: null,
            skippedCount: resolved.skipped.length,
            timestamp: new Date(nowFn()).toISOString(),
          });

          succeeded = true;
          return {
            value,
            role: options.role,
            model: candidate.model,
            providerId,
            tier: candidate.tier,
            attempts: totalAttempts,
            fallbacksUsed: candIdx,
            latencyMs: totalLatency,
            skipped: resolved.skipped,
            history,
          };
        } catch (err) {
          const classified = classifyProviderError(err);
          const attemptLatency = Math.max(0, nowFn() - attemptStart);

          history.push({
            tier: candidate.tier,
            model: candidate.model,
            providerId,
            source: candidate.source,
            attempt,
            ...(keySlot ? { keyHint: keySlot.hint } : {}),
            ok: false,
            latencyMs: attemptLatency,
            errorClass: classified.errorClass,
            errorMessage: classified.message,
          });

          // Key-scoped isolation: when multiple keys are configured in a pool,
          // isolate only the failing key on 401/429 and rotate to the next key
          // without tripping the provider-level circuit breaker.
          if (providerId && keySlot && classified.errorClass !== "invalid_output") {
            recordPoolKeyFailure(providerId, keySlot.keyHash, classified.errorClass, {
              nowMs: nowFn(),
            });
          }

          const shouldRotateKey =
            hasMultipleKeys &&
            hasMoreKeys &&
            (classified.errorClass === "auth" ||
              classified.errorClass === "rate_limit");

          if (shouldRotateKey) {
            break;
          }

          if (providerId && classified.errorClass !== "invalid_output") {
            // Do not open provider circuit breaker solely for a single key's
            // auth failure while other healthy keys remain in the pool.
            const otherKeysRemain = hasMultipleKeys && hasMoreKeys;
            if (!(otherKeysRemain && classified.errorClass === "auth")) {
              recordProviderFailure(providerId, classified.errorClass, {
                nowMs: nowFn(),
                failureThreshold: activePolicy.resilience.failureThreshold,
              });
            }
          }

          // For invalid_output: fail fast to the next candidate when one exists;
          // if this is the final candidate, allow 1 controlled retry before failing.
          const hasMoreCandidates = candIdx < resolved.candidates.length - 1;
          const canRetryInvalidOutput =
            classified.errorClass === "invalid_output" &&
            !hasMoreCandidates &&
            attempt === 1 &&
            maxAttempts > 1;

          // Auth or non-retryable request errors fail fast to the next candidate.
          if ((!classified.retryable && !canRetryInvalidOutput) || attempt >= maxAttempts) {
            break;
          }

          let backoff: number;
          if (classified.errorClass === "rate_limit") {
            const retryAfterMs = extractRetryAfterMs(err);
            const effectiveBase =
              options.baseDelayMs !== undefined
                ? options.baseDelayMs
                : RATE_LIMIT_DEFAULT_BASE_DELAY_MS;
            backoff =
              retryAfterMs !== null
                ? retryAfterMs
                : Math.min(effectiveBase * 2 ** (attempt - 1), MAX_BACKOFF_DELAY_MS);
          } else {
            backoff = Math.min(baseDelayMs * 2 ** (attempt - 1), MAX_BACKOFF_DELAY_MS);
          }
          if (backoff > 0) {
            await sleepFn(backoff);
          }
        }
      }

      if (escalatedCandidate) {
        break;
      }
    }
  }

  const lastError = history[history.length - 1]?.errorClass ?? null;
  pushTelemetry({
    id: `tel_${nowFn()}_${Math.random().toString(36).slice(2, 7)}`,
    runId: options.runId ?? null,
    role: options.role,
    model: null,
    providerId: null,
    startTier: resolved.startTier,
    finalTier: null,
    attempts: totalAttempts,
    fallbacksUsed: Math.max(0, resolved.candidates.length - 1),
    latencyMs: Math.max(0, nowFn() - startedAt),
    outcome: "exhausted",
    errorClass: lastError,
    skippedCount: resolved.skipped.length,
    timestamp: new Date(nowFn()).toISOString(),
  });

  throw new RoutingExhaustedError(
    options.role,
    "all_failed",
    resolved.skipped,
    history,
  );
}

export interface ExecuteStructuredWithRoutingOptions<
  TResult extends { object?: unknown },
> extends Omit<ExecuteWithRoutingOptions<TResult>, "evaluateQuality"> {
  /** Short human-readable label for diagnostics (e.g. "Researcher sub_econ_vn"). */
  label: string;
  /** Optional validator that may refine or throw InvalidStructuredOutputError. */
  validate?: (
    object: NonNullable<TResult["object"]>,
  ) => NonNullable<TResult["object"]>;
}

/**
 * Shared contract for every schema-bound LLM call: validates that `object` is
 * present (and optionally refined/parsed) *inside* `executeWithRoutingChain`,
 * so empty or invalid structured output triggers fallback to the next model
 * candidate instead of leaking out as a post-call crash.
 */
export async function executeStructuredWithRoutingChain<
  TResult extends { object?: unknown },
>(
  options: ExecuteStructuredWithRoutingOptions<TResult>,
): Promise<
  ExecutionResult<{ raw: TResult; object: NonNullable<TResult["object"]> }>
> {
  const { label, validate, execute, ...rest } = options;
  return executeWithRoutingChain<{
    raw: TResult;
    object: NonNullable<TResult["object"]>;
  }>({
    ...rest,
    execute: async (ctx) => {
      const raw = await execute(ctx);
      if (raw.object == null) {
        throw new InvalidStructuredOutputError(
          `${label} returned empty structured output`,
        );
      }
      const typed = raw.object as NonNullable<TResult["object"]>;
      const object = validate ? validate(typed) : typed;
      return { raw, object };
    },
  });
}
