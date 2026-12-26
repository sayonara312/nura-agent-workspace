import { Agent } from "@mastra/core/agent";
import { z } from "zod";
import { getAgentModel } from "@/mastra/models/config";
import {
  InvalidStructuredOutputError,
  executeStructuredWithRoutingChain,
} from "@/mastra/models/runner";
import {
  buildMessageCatalog,
  getMissingPlaceholders,
  isValueEmpty,
  overrideValueSchema,
  validateOverrideEntryValue,
  type CatalogEntry,
  type I18nOverridesByLocale,
  type LocaleMeta,
  type OverrideEntryValidationResult,
} from "./overrides";

export const TRANSLATE_BATCH_SIZE = 25;
export const TRANSLATE_MAX_KEYS = 400;
export const TRANSLATE_MAX_CONCURRENCY = 3;

export const translationBatchItemSchema = z.object({
  key: z.string().min(1).max(120),
  value: overrideValueSchema,
});

export const translationBatchOutputSchema = z.object({
  translations: z.array(translationBatchItemSchema).max(TRANSLATE_BATCH_SIZE + 5),
});

export interface TranslationFailure {
  key: string;
  reason: string;
}

export interface TranslationSuggestionResult {
  targetLocale: string;
  model: string | null;
  durationMs: number;
  requestedCount: number;
  retriedCount: number;
  skippedCustomizedCount: number;
  suggestions: Record<string, string | string[]>;
  failedKeys: TranslationFailure[];
  batchErrors: string[];
}

export interface TranslationBatchExecutorInput {
  targetLocale: LocaleMeta;
  sourceLocale: "vi" | "en" | "both";
  entries: CatalogEntry[];
  retryHints?: Record<string, string>;
}

export type TranslationBatchExecutor = (
  input: TranslationBatchExecutorInput,
) => Promise<{
  translations: Record<string, string | string[]>;
  model: string | null;
}>;

const translatorAgent = new Agent({
  id: "i18n-translator",
  name: "UI Localization Translator",
  instructions: `
You are a senior software localization translator for an enterprise AI workspace web app.
Translate UI strings accurately, concisely, and naturally into the requested target language.
Rules:
- Keep technical terms consistent within the same namespace.
- Keep every placeholder token such as {count}, {active}, {tools}, {name}, {runId}, {dueCount} EXACTLY as written — never translate, rename, drop, or add spaces inside braces.
- For kind="array", return an array of strings with the exact same number of items.
- For kind="string" or kind="template", return a non-empty string.
- Return ONLY the requested keys in the structured output JSON.
- Do not include markdown fences or commentary.
`,
  model: () => getAgentModel("synthesizer", "fast"),
});

/**
 * Validates a single AI-generated translation candidate against the exact
 * invariants enforced by `src/i18n/store.ts` via shared `validateOverrideEntryValue`.
 */
export function validateTranslationCandidate(
  entry: CatalogEntry,
  rawValue: unknown,
): OverrideEntryValidationResult {
  return validateOverrideEntryValue(entry, rawValue);
}

/**
 * Selects catalog entries eligible for AI translation:
 * - Respects explicit `keys` or `namespace` filters.
 * - Never selects human-customized keys unless `overwriteCustomized` is true.
 * - When `mode === "missing"`, selects only empty/untranslated keys or keys with missing placeholders.
 */
export function selectEntriesToTranslate(params: {
  entries?: CatalogEntry[];
  targetLocale: LocaleMeta;
  overrides: I18nOverridesByLocale;
  mode: "missing" | "keys";
  keys?: string[];
  namespace?: string;
  overwriteCustomized?: boolean;
}): { selected: CatalogEntry[]; skippedCustomizedCount: number } {
  const catalog = params.entries ?? buildMessageCatalog();
  const localeOverrides = params.overrides[params.targetLocale.code] ?? {};
  const requestedSet = params.keys ? new Set(params.keys) : null;
  const selected: CatalogEntry[] = [];
  let skippedCustomizedCount = 0;

  for (const entry of catalog) {
    if (params.namespace && params.namespace !== "all" && entry.namespace !== params.namespace) {
      continue;
    }
    if (requestedSet && !requestedSet.has(entry.key)) {
      continue;
    }

    const hasOverride = Object.prototype.hasOwnProperty.call(
      localeOverrides,
      entry.key,
    );

    if (params.mode === "missing") {
      if (params.targetLocale.builtIn) {
        const effectiveValue = hasOverride
          ? localeOverrides[entry.key]
          : entry.defaults[params.targetLocale.code as "vi" | "en"];
        const hasMissingPh =
          entry.kind === "template" &&
          typeof effectiveValue === "string" &&
          getMissingPlaceholders(entry.key, effectiveValue).length > 0;
        if (!isValueEmpty(effectiveValue) && !hasMissingPh) {
          continue;
        }
      } else if (hasOverride && !isValueEmpty(localeOverrides[entry.key])) {
        const ov = localeOverrides[entry.key];
        const hasMissingPh =
          entry.kind === "template" &&
          typeof ov === "string" &&
          getMissingPlaceholders(entry.key, ov).length > 0;
        if (!hasMissingPh) {
          continue;
        }
      }
    } else if (hasOverride && !params.overwriteCustomized) {
      skippedCustomizedCount += 1;
      continue;
    }

    if (selected.length >= TRANSLATE_MAX_KEYS) {
      break;
    }
    selected.push(entry);
  }

  return { selected, skippedCustomizedCount };
}

function buildTranslationPrompt(input: TranslationBatchExecutorInput): string {
  const payload = input.entries.map((entry) => {
    const item: Record<string, unknown> = {
      key: entry.key,
      namespace: entry.namespace,
      kind: entry.kind,
    };
    if (input.sourceLocale === "vi" || input.sourceLocale === "both") {
      item.vi = entry.defaults.vi;
    }
    if (input.sourceLocale === "en" || input.sourceLocale === "both") {
      item.en = entry.defaults.en;
    }
    if (entry.placeholders && entry.placeholders.length > 0) {
      item.requiredPlaceholders = entry.placeholders.map((p) => `{${p}}`);
    }
    if (input.retryHints?.[entry.key]) {
      item.fixPreviousError = input.retryHints[entry.key];
    }
    return item;
  });

  return [
    `Target language: ${input.targetLocale.nativeName} (code: ${input.targetLocale.code}, intl: ${input.targetLocale.intlLocale})`,
    `Source reference: ${input.sourceLocale === "both" ? "Vietnamese (vi) and English (en)" : input.sourceLocale}`,
    `Translate EVERY item in the JSON array below. Preserve all {placeholder} tokens exactly and match array item counts.`,
    JSON.stringify(payload, null, 2),
  ].join("\n\n");
}

/**
 * Default executor wired to the project's 3-tier model routing chain.
 * Starts at the `fast` tier for latency/cost efficiency and automatically
 * falls back / escalates when providers are rate-limited or unavailable.
 */
export async function executeTranslationBatchWithRouting(
  input: TranslationBatchExecutorInput,
): Promise<{
  translations: Record<string, string | string[]>;
  model: string | null;
}> {
  const prompt = buildTranslationPrompt(input);

  const exec = await executeStructuredWithRoutingChain({
    role: "synthesizer",
    label: "Translation model",
    startTier: "fast",
    escalate: true,
    enforceBudget: false,
    validate: (obj) => {
      if (!Array.isArray(obj.translations)) {
        throw new InvalidStructuredOutputError(
          "Translation model returned empty structured output.",
        );
      }
      return obj;
    },
    execute: () =>
      translatorAgent.generate(prompt, {
        maxSteps: 1,
        structuredOutput: {
          schema: translationBatchOutputSchema,
        },
      }),
  });

  const object = exec.value.object;

  const allowedKeys = new Set(input.entries.map((entry) => entry.key));
  const translations: Record<string, string | string[]> = {};
  for (const item of object.translations) {
    if (!allowedKeys.has(item.key)) continue;
    translations[item.key] = item.value;
  }

  return {
    translations,
    model: exec.model,
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Translates selected entries in bounded parallel batches, validates every
 * output against `store.ts` rules, retries invalid/missing keys once with
 * explicit error hints, and returns a clean suggestion result.
 */
export async function translateEntries(params: {
  targetLocale: LocaleMeta;
  sourceLocale: "vi" | "en" | "both";
  entries: CatalogEntry[];
  skippedCustomizedCount?: number;
  batchSize?: number;
  concurrency?: number;
  executor?: TranslationBatchExecutor;
}): Promise<TranslationSuggestionResult> {
  const startedAt = Date.now();
  const executor = params.executor ?? executeTranslationBatchWithRouting;
  const batchSize = Math.max(1, Math.min(params.batchSize ?? TRANSLATE_BATCH_SIZE, TRANSLATE_BATCH_SIZE));
  const concurrency = Math.max(
    1,
    Math.min(params.concurrency ?? TRANSLATE_MAX_CONCURRENCY, TRANSLATE_MAX_CONCURRENCY),
  );

  const suggestions: Record<string, string | string[]> = {};
  const failedMap = new Map<string, string>();
  const batchErrors: string[] = [];
  let lastModel: string | null = null;
  let retriedCount = 0;

  if (params.entries.length === 0) {
    return {
      targetLocale: params.targetLocale.code,
      model: null,
      durationMs: 0,
      requestedCount: 0,
      retriedCount: 0,
      skippedCustomizedCount: params.skippedCustomizedCount ?? 0,
      suggestions,
      failedKeys: [],
      batchErrors,
    };
  }

  const batches = chunkArray(params.entries, batchSize);
  let nextBatchIdx = 0;

  async function processBatch(batch: CatalogEntry[]) {
    let rawMap: Record<string, string | string[]>;
    try {
      const res = await executor({
        targetLocale: params.targetLocale,
        sourceLocale: params.sourceLocale,
        entries: batch,
      });
      rawMap = res.translations;
      if (res.model) lastModel = res.model;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Translation batch failed.";
      batchErrors.push(msg);
      for (const entry of batch) {
        failedMap.set(entry.key, msg);
      }
      return;
    }

    const retryEntries: CatalogEntry[] = [];
    const retryHints: Record<string, string> = {};

    for (const entry of batch) {
      if (!Object.prototype.hasOwnProperty.call(rawMap, entry.key)) {
        retryEntries.push(entry);
        retryHints[entry.key] = `Key "${entry.key}" was omitted in previous response.`;
        continue;
      }
      const checked = validateTranslationCandidate(entry, rawMap[entry.key]);
      if (checked.ok) {
        suggestions[entry.key] = checked.value;
      } else {
        retryEntries.push(entry);
        retryHints[entry.key] = checked.reason;
      }
    }

    if (retryEntries.length === 0) {
      return;
    }

    // Retry invalid or missing keys once with explicit validation hints.
    retriedCount += retryEntries.length;
    try {
      const retryRes = await executor({
        targetLocale: params.targetLocale,
        sourceLocale: params.sourceLocale,
        entries: retryEntries,
        retryHints,
      });
      if (retryRes.model) lastModel = retryRes.model;

      for (const entry of retryEntries) {
        if (!Object.prototype.hasOwnProperty.call(retryRes.translations, entry.key)) {
          failedMap.set(entry.key, retryHints[entry.key] ?? "Missing from retry response.");
          continue;
        }
        const checked = validateTranslationCandidate(
          entry,
          retryRes.translations[entry.key],
        );
        if (checked.ok) {
          suggestions[entry.key] = checked.value;
        } else {
          failedMap.set(entry.key, checked.reason);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Retry batch failed.";
      for (const entry of retryEntries) {
        failedMap.set(entry.key, `${retryHints[entry.key]} (retry failed: ${msg})`);
      }
    }
  }

  async function worker() {
    while (nextBatchIdx < batches.length) {
      const current = batches[nextBatchIdx];
      nextBatchIdx += 1;
      await processBatch(current);
    }
  }

  const workerCount = Math.min(concurrency, batches.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const failedKeys: TranslationFailure[] = [];
  for (const [key, reason] of failedMap.entries()) {
    failedKeys.push({ key, reason });
  }

  return {
    targetLocale: params.targetLocale.code,
    model: lastModel,
    durationMs: Date.now() - startedAt,
    requestedCount: params.entries.length,
    retriedCount,
    skippedCustomizedCount: params.skippedCustomizedCount ?? 0,
    suggestions,
    failedKeys,
    batchErrors,
  };
}
