import path from "node:path";
import {
  createVersionedJsonStore,
  VersionConflictError,
} from "@/lib/versioned-json-store";
import {
  BUILT_IN_LOCALE_CODES,
  buildMessageCatalog,
  findLocaleMeta,
  getMissingPlaceholders,
  i18nOverrideFileSchema,
  type I18nOverrideFile,
  type I18nOverridesByLocale,
  type LocaleMeta,
  type LocaleOverrideMap,
} from "./overrides";
import type { Locale } from "./messages";

export { VersionConflictError as I18nVersionConflictError };

export class I18nValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "I18nValidationError";
  }
}

const store = createVersionedJsonStore<I18nOverrideFile>({
  storeName: "i18n/store",
  resolvePath: () =>
    path.resolve(
      /*turbopackIgnore: true*/ process.cwd(),
      process.env.NURA_I18N_OVERRIDES_PATH ?? "data/i18n-overrides.json",
    ),
  schema: i18nOverrideFileSchema,
  createEmpty: () => ({
    version: 1,
    updatedAt: null,
    customLocales: [],
    overrides: {},
  }),
});

function assertLocaleRegistered(current: I18nOverrideFile, locale: string) {
  if (!findLocaleMeta(locale, current.customLocales)) {
    throw new I18nValidationError(`Unknown locale code: "${locale}". Add it first.`);
  }
}

function cloneOverrides(source: I18nOverridesByLocale): I18nOverridesByLocale {
  const out: I18nOverridesByLocale = {};
  for (const [loc, map] of Object.entries(source)) {
    out[loc] = { ...map };
  }
  return out;
}

function normalizeOverrideEntry(
  key: string,
  value: string | string[],
): string | string[] {
  const catalog = new Map(buildMessageCatalog().map((entry) => [entry.key, entry]));
  const entry = catalog.get(key);
  if (!entry) {
    throw new I18nValidationError(`Unknown translation key: "${key}"`);
  }

  if (entry.kind === "array") {
    if (!Array.isArray(value)) {
      throw new I18nValidationError(`Key "${key}" expects a list of strings.`);
    }
    const cleaned = value.map((item) => item.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      throw new I18nValidationError(`Key "${key}" must contain at least one item.`);
    }
    return cleaned;
  }

  if (typeof value !== "string") {
    throw new I18nValidationError(`Key "${key}" expects a string value.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new I18nValidationError(`Key "${key}" cannot be empty.`);
  }

  if (entry.kind === "template") {
    const missing = getMissingPlaceholders(key, trimmed);
    if (missing.length > 0) {
      throw new I18nValidationError(
        `Template "${key}" is missing required placeholder(s): ${missing.map((m) => `{${m}}`).join(", ")}`,
      );
    }
  }

  return trimmed;
}

export function loadI18nOverrides(): I18nOverrideFile {
  return store.load();
}

export function addCustomLocale(params: {
  code: string;
  label: string;
  nativeName: string;
  intlLocale: string;
  fallbackLocale: Locale;
  expectedVersion?: number;
}): I18nOverrideFile {
  return store.mutate((current) => {
    const normalizedCode = params.code.trim().toLowerCase();
    if (
      BUILT_IN_LOCALE_CODES.has(normalizedCode) ||
      current.customLocales.some((item) => item.code === normalizedCode)
    ) {
      throw new I18nValidationError(`Locale "${normalizedCode}" already exists.`);
    }
    const nextLocale: LocaleMeta = {
      code: normalizedCode,
      label: params.label.trim().toUpperCase(),
      nativeName: params.nativeName.trim(),
      intlLocale: params.intlLocale.trim(),
      fallbackLocale: params.fallbackLocale,
      enabled: true,
      builtIn: false,
    };
    return {
      customLocales: [...current.customLocales, nextLocale],
      overrides: cloneOverrides(current.overrides),
    };
  }, params.expectedVersion);
}

export function updateCustomLocale(params: {
  code: string;
  label?: string;
  nativeName?: string;
  intlLocale?: string;
  fallbackLocale?: Locale;
  enabled?: boolean;
  expectedVersion?: number;
}): I18nOverrideFile {
  return store.mutate((current) => {
    const normalizedCode = params.code.trim().toLowerCase();
    if (BUILT_IN_LOCALE_CODES.has(normalizedCode)) {
      throw new I18nValidationError(`Built-in locale "${normalizedCode}" cannot be modified.`);
    }
    const idx = current.customLocales.findIndex((item) => item.code === normalizedCode);
    if (idx === -1) {
      throw new I18nValidationError(`Custom locale "${normalizedCode}" not found.`);
    }
    const existing = current.customLocales[idx];
    const nextCustomLocales = [...current.customLocales];
    nextCustomLocales[idx] = {
      ...existing,
      label: params.label !== undefined ? params.label.trim().toUpperCase() : existing.label,
      nativeName: params.nativeName !== undefined ? params.nativeName.trim() : existing.nativeName,
      intlLocale: params.intlLocale !== undefined ? params.intlLocale.trim() : existing.intlLocale,
      fallbackLocale: params.fallbackLocale ?? existing.fallbackLocale,
      enabled: params.enabled ?? existing.enabled,
      builtIn: false,
    };
    return {
      customLocales: nextCustomLocales,
      overrides: cloneOverrides(current.overrides),
    };
  }, params.expectedVersion);
}

export function removeCustomLocale(params: {
  code: string;
  expectedVersion?: number;
}): I18nOverrideFile {
  return store.mutate((current) => {
    const normalizedCode = params.code.trim().toLowerCase();
    if (BUILT_IN_LOCALE_CODES.has(normalizedCode)) {
      throw new I18nValidationError(`Built-in locale "${normalizedCode}" cannot be deleted.`);
    }
    const nextCustomLocales = current.customLocales.filter((item) => item.code !== normalizedCode);
    if (nextCustomLocales.length === current.customLocales.length) {
      throw new I18nValidationError(`Custom locale "${normalizedCode}" not found.`);
    }
    const nextOverrides = cloneOverrides(current.overrides);
    delete nextOverrides[normalizedCode];
    return {
      customLocales: nextCustomLocales,
      overrides: nextOverrides,
    };
  }, params.expectedVersion);
}

export function updateI18nKey(params: {
  locale: string;
  key: string;
  value: string | string[] | null;
  expectedVersion?: number;
}): I18nOverrideFile {
  return store.mutate((current) => {
    assertLocaleRegistered(current, params.locale);
    const nextOverrides = cloneOverrides(current.overrides);
    const target: LocaleOverrideMap = { ...(nextOverrides[params.locale] ?? {}) };
    if (params.value === null) {
      delete target[params.key];
    } else {
      target[params.key] = normalizeOverrideEntry(params.key, params.value);
    }
    if (Object.keys(target).length === 0) {
      delete nextOverrides[params.locale];
    } else {
      nextOverrides[params.locale] = target;
    }
    return {
      customLocales: [...current.customLocales],
      overrides: nextOverrides,
    };
  }, params.expectedVersion);
}

export function bulkImportI18nLocale(params: {
  locale: string;
  entries: Record<string, string | string[]>;
  replaceExisting?: boolean;
  expectedVersion?: number;
}): { file: I18nOverrideFile; importedCount: number; skippedKeys: string[] } {
  const catalog = new Map(buildMessageCatalog().map((entry) => [entry.key, entry]));
  let importedCount = 0;
  const skippedKeys: string[] = [];

  const file = store.mutate((current) => {
    assertLocaleRegistered(current, params.locale);
    const baseMap: LocaleOverrideMap = params.replaceExisting
      ? {}
      : { ...(current.overrides[params.locale] ?? {}) };
    for (const [key, rawValue] of Object.entries(params.entries)) {
      if (!catalog.has(key)) {
        skippedKeys.push(key);
        continue;
      }
      baseMap[key] = normalizeOverrideEntry(key, rawValue);
      importedCount += 1;
    }
    const nextOverrides = cloneOverrides(current.overrides);
    if (Object.keys(baseMap).length === 0) {
      delete nextOverrides[params.locale];
    } else {
      nextOverrides[params.locale] = baseMap;
    }
    return {
      customLocales: [...current.customLocales],
      overrides: nextOverrides,
    };
  }, params.expectedVersion);

  return { file, importedCount, skippedKeys };
}

export function resetI18nOverrides(params: {
  scope: "locale" | "all";
  locale?: string;
  expectedVersion?: number;
}): I18nOverrideFile {
  return store.mutate((current) => {
    const nextOverrides: I18nOverridesByLocale =
      params.scope === "all" ? {} : cloneOverrides(current.overrides);
    if (params.scope === "locale" && params.locale) {
      delete nextOverrides[params.locale];
    }
    return {
      customLocales: [...current.customLocales],
      overrides: nextOverrides,
    };
  }, params.expectedVersion);
}
