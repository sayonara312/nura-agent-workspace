import { redactSecrets } from "@/mastra/models/registry";
import { sanitizeUntrustedContent } from "@/mastra/security/prompt-guard";
import {
  executeResearchJob,
  type ResearchJobPayload,
} from "./research-worker";

export type QueueProvider = "local" | "inngest" | "trigger";

export interface EnqueueResult {
  provider: QueueProvider;
  enqueuedAt: string;
  externalJobId?: string;
}

export interface EnqueueOptions {
  fetchImpl?: typeof fetch;
  localRunner?: (payload: ResearchJobPayload) => Promise<void>;
  timeoutMs?: number;
}

export class QueueConfigurationError extends Error {
  readonly provider: string;
  readonly missingEnv: string[];

  constructor(message: string, provider: string, missingEnv: string[] = []) {
    super(sanitizeQueueMessage(message));
    this.name = "QueueConfigurationError";
    this.provider = provider;
    this.missingEnv = missingEnv;
  }
}

const DEFAULT_INNGEST_EVENT_URL = "https://inn.gs/e";
const DEFAULT_TRIGGER_API_URL = "https://api.trigger.dev";
const DEFAULT_TRIGGER_TASK_ID = "research-job";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_ERROR_MESSAGE_LENGTH = 400;
const DEFAULT_LOCAL_QUEUE_CONCURRENCY = 1;
const MAX_LOCAL_QUEUE_CONCURRENCY = 4;

interface LocalQueueItem {
  job: ResearchJobPayload;
  runner: (payload: ResearchJobPayload) => Promise<void>;
}

let activeLocalJobs = 0;
const activeLocalRunIds = new Set<string>();
const pendingLocalQueue: LocalQueueItem[] = [];

function resolveLocalQueueConcurrency(): number {
  const parsed = Number.parseInt(process.env.NURA_LOCAL_QUEUE_CONCURRENCY ?? "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LOCAL_QUEUE_CONCURRENCY;
  return Math.min(MAX_LOCAL_QUEUE_CONCURRENCY, parsed);
}

export function getLocalQueueSnapshot() {
  const provider = (() => {
    try {
      return resolveQueueProvider();
    } catch {
      return "local" as const;
    }
  })();
  return {
    provider,
    concurrencyLimit: resolveLocalQueueConcurrency(),
    activeCount: activeLocalJobs,
    pendingCount: pendingLocalQueue.length,
    pendingRunIds: pendingLocalQueue.map((item) => item.job.runId),
  };
}

export function getLocalQueuePosition(runId: string) {
  const snap = getLocalQueueSnapshot();
  const idx = snap.pendingRunIds.indexOf(runId);
  return {
    provider: snap.provider,
    active: activeLocalRunIds.has(runId),
    position: idx >= 0 ? idx + 1 : null,
    activeCount: snap.activeCount,
    pendingCount: snap.pendingCount,
    concurrencyLimit: snap.concurrencyLimit,
  };
}

function drainLocalQueue(): void {
  const limit = resolveLocalQueueConcurrency();
  while (activeLocalJobs < limit && pendingLocalQueue.length > 0) {
    const item = pendingLocalQueue.shift()!;
    activeLocalJobs += 1;
    activeLocalRunIds.add(item.job.runId);
    setImmediate(() => {
      item
        .runner(item.job)
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[queue:local] unhandled worker error:", sanitizeQueueMessage(msg));
        })
        .finally(() => {
          activeLocalRunIds.delete(item.job.runId);
          activeLocalJobs = Math.max(0, activeLocalJobs - 1);
          drainLocalQueue();
        });
    });
  }
}

function sanitizeQueueMessage(raw: string, extraSecrets: string[] = []): string {
  let out = raw;
  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      out = out.split(trimmed).join("[REDACTED_QUEUE_SECRET]");
    }
  }
  out = redactSecrets(out);
  if (out.length > MAX_ERROR_MESSAGE_LENGTH) {
    return `${out.slice(0, MAX_ERROR_MESSAGE_LENGTH)}...[truncated]`;
  }
  return out;
}

function validateHttpUrl(
  rawUrl: string,
  envName: string,
  provider: QueueProvider,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new QueueConfigurationError(
      `Invalid ${envName} URL for QUEUE_PROVIDER="${provider}". Must be an http:// or https:// endpoint.`,
      provider,
      [envName],
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new QueueConfigurationError(
      `Unsupported protocol "${parsed.protocol}" in ${envName} for QUEUE_PROVIDER="${provider}". Only http: and https: are allowed.`,
      provider,
      [envName],
    );
  }
  return rawUrl.replace(/\/+$/, "");
}

export function resolveQueueProvider(): QueueProvider {
  const raw = (process.env.QUEUE_PROVIDER ?? "").trim().toLowerCase();
  if (!raw || raw === "local") return "local";
  if (raw === "inngest") return "inngest";
  if (raw === "trigger") return "trigger";
  throw new QueueConfigurationError(
    `Unsupported QUEUE_PROVIDER="${raw}". Expected one of: local, inngest, trigger.`,
    raw,
  );
}

async function dispatchInngest(
  payload: ResearchJobPayload,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<EnqueueResult> {
  const eventKey = process.env.INNGEST_EVENT_KEY?.trim() ?? "";
  const rawBaseUrl =
    process.env.INNGEST_EVENT_URL?.trim() || DEFAULT_INNGEST_EVENT_URL;

  if (!eventKey) {
    throw new QueueConfigurationError(
      `QUEUE_PROVIDER="inngest" requires INNGEST_EVENT_KEY to be set. Refusing to fall back to local queue.`,
      "inngest",
      ["INNGEST_EVENT_KEY"],
    );
  }

  const baseUrl = validateHttpUrl(rawBaseUrl, "INNGEST_EVENT_URL", "inngest");
  const endpoint = `${baseUrl}/${encodeURIComponent(eventKey)}`;

  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "research/job.requested",
        id: payload.runId,
        data: payload,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `[queue:inngest] dispatch failed: ${sanitizeQueueMessage(msg, [eventKey])}`,
    );
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `[queue:inngest] dispatch rejected with HTTP ${res.status}: ${sanitizeQueueMessage(body, [eventKey])}`,
    );
  }

  let externalJobId: string | undefined;
  try {
    const json = (await res.json()) as { ids?: unknown };
    if (Array.isArray(json.ids) && typeof json.ids[0] === "string") {
      externalJobId = json.ids[0];
    }
  } catch {
    // Optional metadata; 2xx response already confirms enqueue.
  }

  return {
    provider: "inngest",
    enqueuedAt: new Date().toISOString(),
    externalJobId,
  };
}

async function dispatchTrigger(
  payload: ResearchJobPayload,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<EnqueueResult> {
  const secretKey = process.env.TRIGGER_SECRET_KEY?.trim() ?? "";
  const rawApiUrl =
    process.env.TRIGGER_API_URL?.trim() || DEFAULT_TRIGGER_API_URL;
  const taskId =
    process.env.TRIGGER_TASK_ID?.trim() || DEFAULT_TRIGGER_TASK_ID;

  if (!secretKey) {
    throw new QueueConfigurationError(
      `QUEUE_PROVIDER="trigger" requires TRIGGER_SECRET_KEY to be set. Refusing to fall back to local queue.`,
      "trigger",
      ["TRIGGER_SECRET_KEY"],
    );
  }

  const apiUrl = validateHttpUrl(rawApiUrl, "TRIGGER_API_URL", "trigger");
  const endpoint = `${apiUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/trigger`;

  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secretKey}`,
      },
      body: JSON.stringify({
        payload,
        idempotencyKey: payload.runId,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `[queue:trigger] dispatch failed: ${sanitizeQueueMessage(msg, [secretKey])}`,
    );
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `[queue:trigger] dispatch rejected with HTTP ${res.status}: ${sanitizeQueueMessage(body, [secretKey])}`,
    );
  }

  let externalJobId: string | undefined;
  try {
    const json = (await res.json()) as { id?: unknown };
    if (typeof json.id === "string") {
      externalJobId = json.id;
    }
  } catch {
    // Optional metadata; 2xx response already confirms enqueue.
  }

  return {
    provider: "trigger",
    enqueuedAt: new Date().toISOString(),
    externalJobId,
  };
}

/**
 * Queue abstraction layer.
 * - Default ("local"): schedules execution asynchronously in-process using
 *   setImmediate() so local development works with zero extra services.
 * - Production ("inngest" | "trigger"): dispatches to the configured durable
 *   worker via HTTP. Fails closed when credentials or endpoints are missing or
 *   invalid (never silently falls back to "local").
 */
export async function enqueueResearchJob(
  payload: ResearchJobPayload,
  options?: EnqueueOptions,
): Promise<EnqueueResult> {
  const provider = resolveQueueProvider();
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // Single choke point: every free text is sanitized before any provider sees it.
  const job: ResearchJobPayload = {
    ...payload,
    query: sanitizeUntrustedContent(payload.query).sanitized,
    ...(payload.rolePrompt !== undefined
      ? { rolePrompt: sanitizeUntrustedContent(payload.rolePrompt).sanitized }
      : {}),
  };

  if (provider === "inngest") {
    return dispatchInngest(job, fetchImpl, timeoutMs);
  }

  if (provider === "trigger") {
    return dispatchTrigger(job, fetchImpl, timeoutMs);
  }

  const runner = options?.localRunner ?? executeResearchJob;
  pendingLocalQueue.push({ job, runner });
  drainLocalQueue();

  return {
    provider: "local",
    enqueuedAt: new Date().toISOString(),
  };
}
