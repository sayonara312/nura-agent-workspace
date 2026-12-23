import { z } from "zod";
import {
  DEFAULT_LOCALE,
  MESSAGES,
  type Locale,
  type Messages,
} from "./messages";

export type MessageEntryKind = "string" | "array" | "template";

export interface LocaleMeta {
  code: string;
  label: string;
  nativeName: string;
  intlLocale: string;
  fallbackLocale: Locale;
  enabled: boolean;
  builtIn?: boolean;
}

export interface CatalogEntry {
  key: string;
  namespace: string;
  kind: MessageEntryKind;
  defaults: Record<Locale, string | string[]>;
  placeholders?: string[];
}

export type LocaleOverrideMap = Record<string, string | string[]>;
export type I18nOverridesByLocale = Record<string, LocaleOverrideMap>;

export interface I18nOverrideFile {
  version: number;
  updatedAt: string | null;
  customLocales: LocaleMeta[];
  overrides: I18nOverridesByLocale;
}

export interface LocaleCoverageStat {
  locale: string;
  label: string;
  nativeName: string;
  builtIn: boolean;
  enabled: boolean;
  totalKeys: number;
  filledKeys: number;
  missingKeys: number;
  customizedKeys: number;
  coveragePct: number;
}

export const BUILT_IN_LOCALE_METAS: readonly LocaleMeta[] = [
  {
    code: "vi",
    label: "VI",
    nativeName: "Tiếng Việt",
    intlLocale: "vi-VN",
    fallbackLocale: "vi",
    enabled: true,
    builtIn: true,
  },
  {
    code: "en",
    label: "EN",
    nativeName: "English",
    intlLocale: "en-US",
    fallbackLocale: "en",
    enabled: true,
    builtIn: true,
  },
];

export const BUILT_IN_LOCALE_CODES: ReadonlySet<string> = new Set(
  BUILT_IN_LOCALE_METAS.map((item) => item.code),
);

export const LOCALE_CODE_RE = /^[a-z]{2,8}(-[a-z0-9]{2,8})?$/;

export const localeCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(LOCALE_CODE_RE, "Locale code must look like 'ja', 'ko', 'zh-cn'.");

export const localeMetaSchema = z.object({
  code: localeCodeSchema,
  label: z.string().trim().min(1).max(6),
  nativeName: z.string().trim().min(1).max(40),
  intlLocale: z.string().trim().min(2).max(20),
  fallbackLocale: z.enum(["vi", "en"]).default("en"),
  enabled: z.boolean().default(true),
});

export const overrideValueSchema = z.union([
  z.string().max(2000),
  z.array(z.string().max(500)).max(20),
]);

export const localeOverrideMapSchema = z.record(
  z.string().min(1).max(120),
  overrideValueSchema,
);

export const i18nOverrideFileSchema = z.object({
  version: z.number().int().min(1).default(1),
  updatedAt: z.string().nullable().default(null),
  customLocales: z.array(localeMetaSchema).max(30).default([]),
  overrides: z.record(localeCodeSchema, localeOverrideMapSchema).default({}),
});

export function getAllLocaleMetas(
  customLocales: readonly LocaleMeta[] = [],
): LocaleMeta[] {
  const seen = new Set<string>(BUILT_IN_LOCALE_CODES);
  const uniqueCustom = customLocales.filter((item) => {
    if (seen.has(item.code)) return false;
    seen.add(item.code);
    return true;
  });
  return [
    ...BUILT_IN_LOCALE_METAS,
    ...uniqueCustom.map((item) => ({ ...item, builtIn: false })),
  ];
}

export function findLocaleMeta(
  code: string,
  customLocales: readonly LocaleMeta[] = [],
): LocaleMeta | undefined {
  return getAllLocaleMetas(customLocales).find((item) => item.code === code);
}

/**
 * Explicit template descriptors for parameterized message functions in `messages.ts`.
 * Templates use `{param}` placeholders and are safely interpolated at runtime.
 */
const TEMPLATE_METADATA: Record<
  string,
  {
    placeholders: string[];
    defaults: Record<Locale, string>;
    build: (template: string) => (...args: never[]) => string;
  }
> = {
  "connections.missingEnv": {
    placeholders: ["count"],
    defaults: {
      vi: "Thiếu {count} biến env",
      en: "Missing {count} env",
    },
    build: (template) => ((count: number) =>
      interpolateTemplate(template, { count })) as (...args: never[]) => string,
  },
  "connections.probeSummary": {
    placeholders: ["active", "tools"],
    defaults: {
      vi: "Kiểm tra: {active} đang hoạt động · {tools} tool đã phát hiện",
      en: "Probe: {active} active · {tools} tools discovered",
    },
    build: (template) => ((active: number, tools: number) =>
      interpolateTemplate(template, { active, tools })) as (
      ...args: never[]
    ) => string,
  },
  "schedules.triggeredNotice": {
    placeholders: ["name", "runId"],
    defaults: {
      vi: 'Đã kích hoạt "{name}" → run {runId}',
      en: 'Triggered "{name}" → run {runId}',
    },
    build: (template) => ((name: string, runId: string) =>
      interpolateTemplate(template, { name, runId })) as (
      ...args: never[]
    ) => string,
  },
  "schedules.tickNotice": {
    placeholders: ["dueCount"],
    defaults: {
      vi: "Đã kiểm tra · {dueCount} lịch đến hạn",
      en: "Tick checked · {dueCount} due",
    },
    build: (template) => ((dueCount: number) =>
      interpolateTemplate(template, { dueCount })) as (
      ...args: never[]
    ) => string,
  },
};

export function interpolateTemplate(
  template: string,
  params: Record<string, string | number>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name)
      ? String(params[name])
      : match,
  );
}

/**
 * Finds any required `{placeholder}` tokens missing from a template override.
 */
export function getMissingPlaceholders(key: string, value: string): string[] {
  const meta = TEMPLATE_METADATA[key];
  if (!meta) return [];
  return meta.placeholders.filter((token) => !value.includes(`{${token}}`));
}

/**
 * Finds any unexpected `{placeholder}` tokens invented in a template override
 * that are not declared in `TEMPLATE_METADATA`.
 */
export function getExtraPlaceholders(key: string, value: string): string[] {
  const meta = TEMPLATE_METADATA[key];
  if (!meta) return [];
  const allowed = new Set(meta.placeholders);
  const extras = new Set<string>();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) {
    if (!allowed.has(match[1])) {
      extras.add(match[1]);
    }
  }
  return Array.from(extras);
}

export type OverrideEntryValidationResult =
  | { ok: true; value: string | string[] }
  | { ok: false; reason: string };

/**
 * Single source of truth for validating a translation override entry.
 * Shared between `src/i18n/store.ts` and `src/i18n/translate.ts`.
 */
export function validateOverrideEntryValue(
  entry: CatalogEntry,
  rawValue: unknown,
): OverrideEntryValidationResult {
  const schemaCheck = overrideValueSchema.safeParse(rawValue);
  if (!schemaCheck.success) {
    return {
      ok: false,
      reason:
        schemaCheck.error.issues[0]?.message ??
        "Value exceeds allowed bounds or invalid type.",
    };
  }

  const value = schemaCheck.data;

  if (entry.kind === "array") {
    if (!Array.isArray(value)) {
      return {
        ok: false,
        reason: `Key "${entry.key}" expects a list of strings.`,
      };
    }
    const cleaned = value.map((item) => item.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      return {
        ok: false,
        reason: `Key "${entry.key}" must contain at least one item.`,
      };
    }
    const expectedLen =
      entry.defaults.en.length || entry.defaults.vi.length || 0;
    if (expectedLen > 0 && cleaned.length !== expectedLen) {
      return {
        ok: false,
        reason: `Expected ${expectedLen} item(s) for "${entry.key}", got ${cleaned.length}.`,
      };
    }
    return { ok: true, value: cleaned };
  }

  if (typeof value !== "string") {
    return { ok: false, reason: `Key "${entry.key}" expects a string value.` };
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false, reason: `Key "${entry.key}" cannot be empty.` };
  }

  if (entry.kind === "template") {
    const missing = getMissingPlaceholders(entry.key, trimmed);
    if (missing.length > 0) {
      return {
        ok: false,
        reason: `Template "${entry.key}" is missing required placeholder(s): ${missing.map((m) => `{${m}}`).join(", ")}`,
      };
    }
    const extra = getExtraPlaceholders(entry.key, trimmed);
    if (extra.length > 0) {
      return {
        ok: false,
        reason: `Template "${entry.key}" contains unexpected placeholder(s): ${extra.map((m) => `{${m}}`).join(", ")}`,
      };
    }
  }

  return { ok: true, value: trimmed };
}

/**
 * Extracts a flat, deterministic catalog of all keys from `MESSAGES`.
 * Handles strings, string arrays, and parameterized template functions.
 */
export function buildMessageCatalog(): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const baseVi = MESSAGES.vi as unknown as Record<
    string,
    Record<string, unknown>
  >;
  const baseEn = MESSAGES.en as unknown as Record<
    string,
    Record<string, unknown>
  >;

  for (const namespace of Object.keys(baseVi)) {
    const viNs = baseVi[namespace];
    const enNs = baseEn[namespace] ?? {};
    if (!viNs || typeof viNs !== "object") continue;

    for (const field of Object.keys(viNs)) {
      const fullKey = `${namespace}.${field}`;
      const viVal = viNs[field];
      const enVal = enNs[field];

      const templateMeta = TEMPLATE_METADATA[fullKey];
      if (templateMeta || typeof viVal === "function") {
        entries.push({
          key: fullKey,
          namespace,
          kind: "template",
          defaults: templateMeta?.defaults ?? { vi: "", en: "" },
          placeholders: templateMeta?.placeholders ?? [],
        });
        continue;
      }

      if (Array.isArray(viVal)) {
        entries.push({
          key: fullKey,
          namespace,
          kind: "array",
          defaults: {
            vi: viVal.map((item) => String(item)),
            en: Array.isArray(enVal) ? enVal.map((item) => String(item)) : [],
          },
        });
        continue;
      }

      if (typeof viVal === "string") {
        entries.push({
          key: fullKey,
          namespace,
          kind: "string",
          defaults: {
            vi: viVal,
            en: typeof enVal === "string" ? enVal : "",
          },
        });
      }
    }
  }

  return entries;
}

export function getCatalogNamespaces(entries: CatalogEntry[]): string[] {
  return Array.from(new Set(entries.map((entry) => entry.namespace)));
}

export function isValueEmpty(value: string | string[] | undefined): boolean {
  if (value === undefined) return true;
  if (Array.isArray(value)) {
    return value.length === 0 || value.every((item) => item.trim().length === 0);
  }
  return value.trim().length === 0;
}

/**
 * Computes per-locale completeness and override metrics for built-in and custom locales.
 * For custom locales, a key counts as "filled" only when an explicit translation override exists.
 */
export function computeLocaleStats(
  entries: CatalogEntry[],
  overrides: I18nOverridesByLocale,
  customLocales: readonly LocaleMeta[] = [],
): LocaleCoverageStat[] {
  return getAllLocaleMetas(customLocales).map((meta) => {
    const localeOverrides = overrides[meta.code] ?? {};
    let filledKeys = 0;
    let customizedKeys = 0;

    for (const entry of entries) {
      const hasOverride = Object.prototype.hasOwnProperty.call(
        localeOverrides,
        entry.key,
      );
      if (meta.builtIn) {
        const effectiveValue = hasOverride
          ? localeOverrides[entry.key]
          : entry.defaults[meta.code as Locale];
        if (!isValueEmpty(effectiveValue)) {
          filledKeys += 1;
        }
      } else if (hasOverride && !isValueEmpty(localeOverrides[entry.key])) {
        filledKeys += 1;
      }
      if (hasOverride) {
        customizedKeys += 1;
      }
    }

    const totalKeys = entries.length;
    const missingKeys = Math.max(0, totalKeys - filledKeys);
    const coveragePct =
      totalKeys === 0 ? 100 : Math.round((filledKeys / totalKeys) * 1000) / 10;

    return {
      locale: meta.code,
      label: meta.label,
      nativeName: meta.nativeName,
      builtIn: Boolean(meta.builtIn),
      enabled: meta.enabled,
      totalKeys,
      filledKeys,
      missingKeys,
      customizedKeys,
      coveragePct,
    };
  });
}

/**
 * Safely merges runtime overrides onto the base typed `Messages` object.
 * Invalid types or empty overrides gracefully keep the built-in default.
 */
export function mergeMessagesWithOverrides(
  base: Messages,
  localeOverrides?: LocaleOverrideMap,
): Messages {
  if (!localeOverrides || Object.keys(localeOverrides).length === 0) {
    return base;
  }

  const clone: Record<string, Record<string, unknown>> = {};
  const source = base as unknown as Record<string, Record<string, unknown>>;

  for (const [namespace, fields] of Object.entries(source)) {
    clone[namespace] = { ...fields };
  }

  for (const [fullKey, overrideValue] of Object.entries(localeOverrides)) {
    const dotIdx = fullKey.indexOf(".");
    if (dotIdx <= 0 || dotIdx === fullKey.length - 1) continue;
    const namespace = fullKey.slice(0, dotIdx);
    const field = fullKey.slice(dotIdx + 1);
    const targetNs = clone[namespace];
    if (!targetNs || !(field in targetNs)) continue;

    const baseVal = targetNs[field];
    const templateMeta = TEMPLATE_METADATA[fullKey];

    if (templateMeta && typeof baseVal === "function") {
      if (
        typeof overrideValue === "string" &&
        overrideValue.trim().length > 0 &&
        getMissingPlaceholders(fullKey, overrideValue).length === 0 &&
        getExtraPlaceholders(fullKey, overrideValue).length === 0
      ) {
        targetNs[field] = templateMeta.build(overrideValue);
      }
      continue;
    }

    if (Array.isArray(baseVal)) {
      if (
        Array.isArray(overrideValue) &&
        overrideValue.every((item) => typeof item === "string")
      ) {
        const cleaned = overrideValue.map((item) => item.trim()).filter(Boolean);
        if (cleaned.length > 0) {
          targetNs[field] = cleaned;
        }
      }
      continue;
    }

    if (typeof baseVal === "string" && typeof overrideValue === "string") {
      if (overrideValue.trim().length > 0) {
        targetNs[field] = overrideValue;
      }
    }
  }

  return clone as unknown as Messages;
}

export function getEffectiveMessages(
  localeCode: string,
  overrides?: I18nOverridesByLocale,
  customLocales: readonly LocaleMeta[] = [],
): Messages {
  const meta = findLocaleMeta(localeCode, customLocales);
  const fallback: Locale = meta?.fallbackLocale ?? DEFAULT_LOCALE;
  const base =
    localeCode === "vi" || localeCode === "en"
      ? MESSAGES[localeCode]
      : MESSAGES[fallback];
  return mergeMessagesWithOverrides(base, overrides?.[localeCode]);
}
