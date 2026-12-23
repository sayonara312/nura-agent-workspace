"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import type { Locale } from "@/i18n/messages";
import type {
  CatalogEntry,
  I18nOverridesByLocale,
  LocaleCoverageStat,
  LocaleMeta,
} from "@/i18n/overrides";

type I18nApiResponse = {
  version: number;
  updatedAt: string | null;
  defaultLocale: Locale;
  locales: LocaleMeta[];
  customLocales: LocaleMeta[];
  namespaces: string[];
  entries: CatalogEntry[];
  overrides: I18nOverridesByLocale;
  stats: LocaleCoverageStat[];
  error?: string;
  currentVersion?: number;
  importedCount?: number;
  skippedKeys?: string[];
};

type StatusFilter = "all" | "customized" | "missing" | "default";

type Notice = {
  tone: "ok" | "error";
  text: string;
};

type AiTranslateApiResponse = {
  targetLocale: string;
  model: string | null;
  durationMs: number;
  requestedCount: number;
  retriedCount?: number;
  skippedCustomizedCount: number;
  suggestions: Record<string, string | string[]>;
  failedKeys: Array<{ key: string; reason: string }>;
  batchErrors: string[];
  version?: number;
  error?: string;
  code?: string;
};

function valueToInputText(value: string | string[] | undefined): string {
  if (value === undefined) return "";
  return Array.isArray(value) ? value.join("\n") : value;
}

function inputTextToValue(
  text: string,
  kind: CatalogEntry["kind"],
): string | string[] {
  if (kind === "array") {
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return text;
}

function valuesEqual(
  a: string | string[] | undefined,
  b: string | string[] | undefined,
): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => item === b[idx]);
  }
  return a === b;
}

function hasMissingPlaceholderClient(
  entry: CatalogEntry,
  rawText: string,
): string[] {
  if (entry.kind !== "template" || !entry.placeholders?.length) return [];
  if (!rawText.trim()) return [];
  return entry.placeholders.filter((token) => !rawText.includes(`{${token}}`));
}

export default function LanguagesPage() {
  const { locale, setLocale, applyI18nState, t } = useI18n();
  const [data, setData] = useState<I18nApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);

  const [targetLocale, setTargetLocale] = useState<string>("en");
  const [search, setSearch] = useState("");
  const [namespaceFilter, setNamespaceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);

  // Add Language form
  const [showAddLocale, setShowAddLocale] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newNativeName, setNewNativeName] = useState("");
  const [newIntlLocale, setNewIntlLocale] = useState("");
  const [newFallback, setNewFallback] = useState<Locale>("en");
  const [creatingLocale, setCreatingLocale] = useState(false);
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(
    null,
  );

  // Import JSON form
  const [showImport, setShowImport] = useState(false);
  const [importLocale, setImportLocale] = useState<string>("en");
  const [importText, setImportText] = useState("");
  const [importReplace, setImportReplace] = useState(false);
  const [importing, setImporting] = useState(false);

  const [confirmResetAll, setConfirmResetAll] = useState(false);

  // AI Translation suggestions state
  const [aiTranslating, setAiTranslating] = useState(false);
  const [aiTranslatingKey, setAiTranslatingKey] = useState<string | null>(null);
  const [aiPreview, setAiPreview] = useState<AiTranslateApiResponse | null>(
    null,
  );
  const [aiSelectedKeys, setAiSelectedKeys] = useState<Record<string, boolean>>(
    {},
  );
  const [aiApplying, setAiApplying] = useState(false);

  const allLocales = useMemo(() => data?.locales ?? [], [data]);
  const enabledLocales = useMemo(
    () => allLocales.filter((item) => item.enabled),
    [allLocales],
  );
  const targetMeta = useMemo(
    () =>
      allLocales.find((item) => item.code === targetLocale) ??
      allLocales.find((item) => item.code === "en"),
    [allLocales, targetLocale],
  );
  const effectiveTargetCode = targetMeta?.code ?? "en";

  const applyServerPayload = useCallback(
    (payload: I18nApiResponse) => {
      setData(payload);
      applyI18nState({
        overrides: payload.overrides,
        customLocales: payload.customLocales ?? [],
      });
    },
    [applyI18nState],
  );

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/i18n", { cache: "no-store" });
      if (!res.ok) {
        setNotice({ tone: "error", text: t.languages.noticeError });
        return;
      }
      const payload = (await res.json()) as I18nApiResponse;
      applyServerPayload(payload);
      setDrafts({});
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    } finally {
      setLoading(false);
    }
  }, [applyServerPayload, t.languages.noticeError]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/i18n", { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) {
          setNotice({ tone: "error", text: t.languages.noticeError });
          return;
        }
        const payload = (await res.json()) as I18nApiResponse;
        if (cancelled) return;
        applyServerPayload(payload);
        setDrafts({});
      } catch {
        if (!cancelled) {
          setNotice({ tone: "error", text: t.languages.noticeError });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyServerPayload, t.languages.noticeError]);

  const getLocaleOverride = useCallback(
    (entry: CatalogEntry, code: string): string | string[] | undefined => {
      const map = data?.overrides[code];
      if (map && Object.prototype.hasOwnProperty.call(map, entry.key)) {
        return map[entry.key];
      }
      return undefined;
    },
    [data],
  );

  const getStoredValue = useCallback(
    (entry: CatalogEntry, code: string): string | string[] => {
      const ov = getLocaleOverride(entry, code);
      if (ov !== undefined) return ov;
      if (code === "vi" || code === "en") return entry.defaults[code];
      return "";
    },
    [getLocaleOverride],
  );

  const getDraftText = useCallback(
    (entry: CatalogEntry, code: string): string => {
      const draftKey = `${code}:${entry.key}`;
      if (draftKey in drafts) return drafts[draftKey];
      return valueToInputText(getStoredValue(entry, code));
    },
    [drafts, getStoredValue],
  );

  const setDraftText = (entry: CatalogEntry, code: string, text: string) => {
    const draftKey = `${code}:${entry.key}`;
    setDrafts((prev) => ({ ...prev, [draftKey]: text }));
  };

  const isCustomized = useCallback(
    (entry: CatalogEntry, code: string) =>
      getLocaleOverride(entry, code) !== undefined,
    [getLocaleOverride],
  );

  const isDirty = useCallback(
    (entry: CatalogEntry, code: string) => {
      const draftKey = `${code}:${entry.key}`;
      if (!(draftKey in drafts)) return false;
      const currentStored = getStoredValue(entry, code);
      return !valuesEqual(
        inputTextToValue(drafts[draftKey], entry.kind),
        currentStored,
      );
    },
    [drafts, getStoredValue],
  );

  const handleMutationResponse = useCallback(
    async (res: Response, successText: string) => {
      const payload = (await res.json()) as I18nApiResponse;
      if (res.status === 403) {
        setNotice({ tone: "error", text: t.languages.noticeForbidden });
        return null;
      }
      if (res.status === 409) {
        setNotice({ tone: "error", text: t.languages.noticeConflict });
        return null;
      }
      if (!res.ok) {
        setNotice({
          tone: "error",
          text: payload.error ?? t.languages.noticeError,
        });
        return null;
      }
      applyServerPayload(payload);
      setNotice({ tone: "ok", text: successText });
      return payload;
    },
    [
      applyServerPayload,
      t.languages.noticeConflict,
      t.languages.noticeError,
      t.languages.noticeForbidden,
    ],
  );

  const saveCell = async (entry: CatalogEntry, code: string) => {
    if (!data) return;
    const rawText = getDraftText(entry, code);
    const missingTokens = hasMissingPlaceholderClient(entry, rawText);
    if (missingTokens.length > 0) {
      setNotice({
        tone: "error",
        text: `${t.languages.missingPlaceholderWarn}: ${missingTokens.map((m) => `{${m}}`).join(", ")}`,
      });
      return;
    }

    const opKey = `${code}:${entry.key}`;
    setSavingKey(opKey);
    try {
      const nextValue = inputTextToValue(rawText, entry.kind);
      const isBuiltIn = code === "vi" || code === "en";
      const isClearing =
        isBuiltIn
          ? valuesEqual(nextValue, entry.defaults[code])
          : valueToInputText(nextValue).trim() === "";

      const res = await fetch("/api/i18n", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_key",
          locale: code,
          key: entry.key,
          value: isClearing ? null : nextValue,
          expectedVersion: data.version,
        }),
      });
      const ok = await handleMutationResponse(
        res,
        isClearing ? t.languages.noticeReset : t.languages.noticeSaved,
      );
      if (ok) {
        setDrafts((prev) => {
          const next = { ...prev };
          delete next[opKey];
          return next;
        });
      }
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    } finally {
      setSavingKey(null);
    }
  };

  const resetCell = async (entry: CatalogEntry, code: string) => {
    if (!data) return;
    const opKey = `${code}:${entry.key}`;
    setSavingKey(opKey);
    try {
      const res = await fetch("/api/i18n", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_key",
          locale: code,
          key: entry.key,
          value: null,
          expectedVersion: data.version,
        }),
      });
      const ok = await handleMutationResponse(res, t.languages.noticeReset);
      if (ok) {
        setDrafts((prev) => {
          const next = { ...prev };
          delete next[opKey];
          return next;
        });
      }
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    } finally {
      setSavingKey(null);
    }
  };

  const handleAddLocale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    const code = newCode.trim().toLowerCase();
    const label = (newLabel.trim() || code.slice(0, 2)).toUpperCase();
    const nativeName = newNativeName.trim() || label;
    const intlLocale = newIntlLocale.trim() || code;
    if (!code) return;

    setCreatingLocale(true);
    try {
      const res = await fetch("/api/i18n", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_locale",
          code,
          label,
          nativeName,
          intlLocale,
          fallbackLocale: newFallback,
          expectedVersion: data.version,
        }),
      });
      const payload = await handleMutationResponse(
        res,
        t.languages.noticeLanguageAdded,
      );
      if (payload) {
        setShowAddLocale(false);
        setNewCode("");
        setNewLabel("");
        setNewNativeName("");
        setNewIntlLocale("");
        setTargetLocale(code);
        setImportLocale(code);
        setPage(1);
      }
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    } finally {
      setCreatingLocale(false);
    }
  };

  const handleToggleLocaleEnabled = async (meta: LocaleMeta) => {
    if (!data || meta.builtIn) return;
    try {
      const res = await fetch("/api/i18n", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_locale",
          code: meta.code,
          enabled: !meta.enabled,
          expectedVersion: data.version,
        }),
      });
      await handleMutationResponse(res, t.languages.noticeLanguageUpdated);
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    }
  };

  const handleDeleteLocale = async (code: string) => {
    if (!data) return;
    try {
      const res = await fetch("/api/i18n", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_locale",
          code,
          expectedVersion: data.version,
        }),
      });
      const payload = await handleMutationResponse(
        res,
        t.languages.noticeLanguageDeleted,
      );
      if (payload) {
        setConfirmDeleteCode(null);
        if (targetLocale === code) setTargetLocale("en");
        if (importLocale === code) setImportLocale("en");
        if (locale === code) setLocale("vi");
      }
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    }
  };

  const handleExport = (code: string) => {
    if (!data) return;
    const exportMap: Record<string, string | string[]> = {};
    for (const entry of data.entries) {
      const ov = getLocaleOverride(entry, code);
      if (ov !== undefined) {
        exportMap[entry.key] = ov;
      } else if (code === "vi" || code === "en") {
        exportMap[entry.key] = entry.defaults[code];
      }
    }
    const blob = new Blob([JSON.stringify(exportMap, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nura-i18n-${code}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !importText.trim()) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(importText);
    } catch {
      setNotice({ tone: "error", text: "JSON không hợp lệ / Invalid JSON." });
      return;
    }
    if (
      !parsedJson ||
      typeof parsedJson !== "object" ||
      Array.isArray(parsedJson)
    ) {
      setNotice({ tone: "error", text: "JSON phải là object { key: value }." });
      return;
    }

    setImporting(true);
    try {
      const res = await fetch("/api/i18n", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk_import",
          locale: importLocale,
          entries: parsedJson,
          replaceExisting: importReplace,
          expectedVersion: data.version,
        }),
      });
      const ok = await handleMutationResponse(res, t.languages.noticeImported);
      if (ok) {
        setShowImport(false);
        setImportText("");
        setDrafts({});
      }
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    } finally {
      setImporting(false);
    }
  };

  const handleResetAll = async () => {
    if (!data) return;
    try {
      const res = await fetch("/api/i18n", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset_all",
          expectedVersion: data.version,
        }),
      });
      const ok = await handleMutationResponse(res, t.languages.noticeReset);
      if (ok) {
        setDrafts({});
        setConfirmResetAll(false);
      }
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    }
  };

  const handleAiTranslateMissing = async () => {
    if (!data) return;
    setAiTranslating(true);
    setNotice(null);
    try {
      const res = await fetch("/api/i18n/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetLocale: effectiveTargetCode,
          sourceLocale: "both",
          mode: "missing",
          namespace: namespaceFilter !== "all" ? namespaceFilter : undefined,
        }),
      });
      const payload = (await res.json()) as AiTranslateApiResponse;
      if (!res.ok) {
        if (res.status === 403) {
          setNotice({ tone: "error", text: t.languages.noticeForbidden });
        } else if (payload.code === "no_provider_configured") {
          setNotice({ tone: "error", text: t.languages.aiNoProvider });
        } else {
          setNotice({
            tone: "error",
            text: payload.error ?? t.languages.aiError,
          });
        }
        return;
      }

      const suggestedKeys = Object.keys(payload.suggestions);
      if (
        suggestedKeys.length === 0 &&
        payload.failedKeys.length === 0 &&
        payload.requestedCount === 0
      ) {
        setAiPreview(null);
        setNotice({ tone: "ok", text: t.languages.aiNoMissing });
        return;
      }

      const initialSelection: Record<string, boolean> = {};
      for (const k of suggestedKeys) {
        initialSelection[k] = true;
      }
      setAiSelectedKeys(initialSelection);
      setAiPreview(payload);
    } catch {
      setNotice({ tone: "error", text: t.languages.aiError });
    } finally {
      setAiTranslating(false);
    }
  };

  const handleAiTranslateRow = async (entry: CatalogEntry) => {
    if (!data) return;
    const rowKey = `${effectiveTargetCode}:${entry.key}`;
    setAiTranslatingKey(rowKey);
    setNotice(null);
    try {
      const res = await fetch("/api/i18n/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetLocale: effectiveTargetCode,
          sourceLocale: "both",
          mode: "keys",
          keys: [entry.key],
          overwriteCustomized: true,
        }),
      });
      const payload = (await res.json()) as AiTranslateApiResponse;
      if (!res.ok) {
        if (res.status === 403) {
          setNotice({ tone: "error", text: t.languages.noticeForbidden });
        } else if (payload.code === "no_provider_configured") {
          setNotice({ tone: "error", text: t.languages.aiNoProvider });
        } else {
          setNotice({
            tone: "error",
            text: payload.error ?? t.languages.aiError,
          });
        }
        return;
      }

      const suggested = payload.suggestions[entry.key];
      if (suggested !== undefined) {
        setDraftText(entry, effectiveTargetCode, valueToInputText(suggested));
      } else {
        const failReason = payload.failedKeys[0]?.reason ?? t.languages.aiError;
        setNotice({ tone: "error", text: `${entry.key}: ${failReason}` });
      }
    } catch {
      setNotice({ tone: "error", text: t.languages.aiError });
    } finally {
      setAiTranslatingKey(null);
    }
  };

  const handleApplyAiPreview = async () => {
    if (!data || !aiPreview) return;
    const entriesToApply: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(aiPreview.suggestions)) {
      if (aiSelectedKeys[key]) {
        entriesToApply[key] = value;
      }
    }
    if (Object.keys(entriesToApply).length === 0) return;

    setAiApplying(true);
    try {
      const res = await fetch("/api/i18n", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk_import",
          locale: aiPreview.targetLocale,
          entries: entriesToApply,
          replaceExisting: false,
          expectedVersion: data.version,
        }),
      });
      const ok = await handleMutationResponse(res, t.languages.aiAppliedNotice);
      if (ok) {
        setAiPreview(null);
        setAiSelectedKeys({});
        setDrafts({});
      }
    } catch {
      setNotice({ tone: "error", text: t.languages.noticeError });
    } finally {
      setAiApplying(false);
    }
  };

  const filteredEntries = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.entries.filter((entry) => {
      if (namespaceFilter !== "all" && entry.namespace !== namespaceFilter) {
        return false;
      }

      const viCustom = isCustomized(entry, "vi");
      const targetCustom = isCustomized(entry, effectiveTargetCode);
      const anyCustom = viCustom || targetCustom;

      const viText = getDraftText(entry, "vi");
      const targetText = getDraftText(entry, effectiveTargetCode);
      const anyMissing =
        !viText.trim() ||
        !targetText.trim() ||
        hasMissingPlaceholderClient(entry, viText).length > 0 ||
        hasMissingPlaceholderClient(entry, targetText).length > 0;

      if (statusFilter === "customized" && !anyCustom) return false;
      if (statusFilter === "default" && anyCustom) return false;
      if (statusFilter === "missing" && !anyMissing) return false;

      if (!q) return true;
      return (
        entry.key.toLowerCase().includes(q) ||
        viText.toLowerCase().includes(q) ||
        targetText.toLowerCase().includes(q)
      );
    });
  }, [
    data,
    search,
    namespaceFilter,
    statusFilter,
    effectiveTargetCode,
    isCustomized,
    getDraftText,
  ]);

  const totalFiltered = filteredEntries.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalFiltered);
  const paginatedEntries = useMemo(
    () => filteredEntries.slice(startIndex, endIndex),
    [filteredEntries, startIndex, endIndex],
  );

  const visiblePageNumbers = useMemo(() => {
    const pages: number[] = [];
    const maxButtons = 5;
    let start = Math.max(1, safePage - 2);
    const end = Math.min(totalPages, start + maxButtons - 1);
    start = Math.max(1, end - maxButtons + 1);
    for (let i = start; i <= end; i += 1) {
      pages.push(i);
    }
    return pages;
  }, [safePage, totalPages]);

  const totalCustomized = useMemo(
    () => data?.stats.reduce((sum, item) => sum + item.customizedKeys, 0) ?? 0,
    [data],
  );

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl px-[max(16px,env(safe-area-inset-left,0px))] py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-ink">
              {t.languages.title}
            </h1>
            <p className="mt-1 text-xs text-ink-subtle">
              {t.languages.subtitle}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink-subtle">
              <span>{t.languages.activePreviewLabel}</span>
              {enabledLocales.map((item) => (
                <button
                  key={item.code}
                  type="button"
                  onClick={() => setLocale(item.code)}
                  title={item.nativeName}
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                    locale === item.code
                      ? "bg-accent text-white"
                      : "text-ink-subtle hover:bg-surface-hover hover:text-ink"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void handleAiTranslateMissing()}
              disabled={!data || aiTranslating}
              className="inline-flex items-center gap-1.5 rounded-md border border-accent-border bg-accent-soft px-2.5 py-1.5 text-xs font-medium text-accent hover:opacity-90 disabled:opacity-50"
            >
              <Sparkles
                className={`h-3.5 w-3.5 ${aiTranslating ? "animate-pulse" : ""}`}
              />
              {aiTranslating
                ? t.languages.aiTranslating
                : t.languages.aiTranslateMissing}
            </button>
            <button
              type="button"
              onClick={() => handleExport(effectiveTargetCode)}
              disabled={!data}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {t.languages.exportJson} ({targetMeta?.label ?? "EN"})
            </button>
            <button
              type="button"
              onClick={() => {
                setImportLocale(effectiveTargetCode);
                setShowImport((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              <Upload className="h-3.5 w-3.5" />
              {t.languages.importJson}
            </button>
            <button
              type="button"
              onClick={() => setShowAddLocale((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.languages.addLanguage}
            </button>
            <button
              type="button"
              onClick={() => void loadCatalog()}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
              title={t.languages.reload}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        </div>

        {/* Summary & Configured Locales */}
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-line bg-surface-subtle px-4 py-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
              {t.languages.totalKeys}
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-lg font-semibold tabular-nums text-ink">
                {data?.entries.length ?? "—"}
              </span>
              <span className="text-[11px] tabular-nums text-ink-subtle">
                {totalCustomized} {t.languages.customized.toLowerCase()}
              </span>
            </div>
          </div>

          {data?.stats.map((stat) => {
            const meta = allLocales.find((item) => item.code === stat.locale);
            const isSelectedTarget = effectiveTargetCode === stat.locale;
            return (
              <div
                key={stat.locale}
                className={`rounded-lg border px-4 py-3 transition-colors ${
                  isSelectedTarget
                    ? "border-accent-border bg-accent-tint"
                    : "border-line bg-surface-subtle"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-ink-faint">
                  <button
                    type="button"
                    onClick={() => {
                      setTargetLocale(stat.locale);
                      setPage(1);
                    }}
                    className="flex min-w-0 items-center gap-1.5 text-left hover:text-ink"
                  >
                    <span className="font-mono uppercase text-ink">
                      {stat.label}
                    </span>
                    <span className="truncate text-ink-subtle">
                      {stat.nativeName}
                    </span>
                  </button>
                  <span className="shrink-0 font-mono tabular-nums text-accent">
                    {stat.coveragePct}%
                  </span>
                </div>

                <div className="mt-1 flex items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2">
                    <span className="text-base font-semibold tabular-nums text-ink">
                      {stat.filledKeys}/{stat.totalKeys}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                        stat.builtIn
                          ? "bg-surface-sidebar text-ink-faint"
                          : stat.enabled
                            ? "bg-accent-soft text-accent"
                            : "bg-warn-soft text-warn-text"
                      }`}
                    >
                      {stat.builtIn
                        ? t.languages.builtInBadge
                        : stat.enabled
                          ? t.languages.customBadge
                          : t.languages.disabledBadge}
                    </span>
                  </div>

                  {!stat.builtIn && meta && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleToggleLocaleEnabled(meta)}
                        title={
                          meta.enabled
                            ? t.languages.disableLanguage
                            : t.languages.enableLanguage
                        }
                        className="rounded border border-line bg-surface p-1 text-ink-muted hover:text-ink"
                      >
                        <Power className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCode(meta.code)}
                        title={t.languages.deleteLanguage}
                        className="rounded border border-line bg-surface p-1 text-ink-muted hover:text-danger-text"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>

                {confirmDeleteCode === stat.locale && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded border border-danger-border bg-danger-soft px-2 py-1 text-[11px] text-danger-text">
                    <span>{t.languages.confirmDeleteLanguage}</span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteLocale(stat.locale)}
                      className="font-semibold underline"
                    >
                      {t.common.yes}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteCode(null)}
                      className="underline opacity-80"
                    >
                      {t.common.no}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {notice && (
          <div
            className={`mt-4 flex items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs ${
              notice.tone === "ok"
                ? "border-accent-border bg-accent-soft text-accent"
                : "border-danger-border bg-danger-soft text-danger-text"
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-[11px] underline opacity-80 hover:opacity-100"
            >
              OK
            </button>
          </div>
        )}

        {/* AI Translation Preview Panel */}
        {aiPreview && (
          <div className="mt-4 space-y-3 rounded-lg border border-accent-border bg-surface-subtle p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex items-center gap-1.5 text-sm font-medium text-ink">
                  <Sparkles className="h-4 w-4 text-accent" />
                  {t.languages.aiPreviewTitle} ({aiPreview.targetLocale.toUpperCase()})
                </h2>
                <p className="mt-0.5 text-[11px] tabular-nums text-ink-subtle">
                  {t.languages.aiPreviewSummary}:{" "}
                  <span className="font-medium text-ink">
                    {Object.keys(aiPreview.suggestions).length}
                  </span>
                  {" · "}
                  {t.languages.aiPreviewFailed}:{" "}
                  <span className="font-medium text-ink">
                    {aiPreview.failedKeys.length}
                  </span>
                  {(aiPreview.retriedCount ?? 0) > 0 && (
                    <>
                      {" · "}
                      retry:{" "}
                      <span className="font-medium text-ink">
                        {aiPreview.retriedCount}
                      </span>
                    </>
                  )}
                  {aiPreview.skippedCustomizedCount > 0 && (
                    <>
                      {" · "}
                      {t.languages.aiPreviewSkipped}:{" "}
                      <span className="font-medium text-ink">
                        {aiPreview.skippedCustomizedCount}
                      </span>
                    </>
                  )}
                  {aiPreview.model && (
                    <>
                      {" · "}
                      <span className="font-mono">{aiPreview.model}</span>
                    </>
                  )}
                  {" · "}
                  <span className="font-mono">
                    {(aiPreview.durationMs / 1000).toFixed(1)}s
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAiPreview(null);
                    setAiSelectedKeys({});
                  }}
                  className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink-muted hover:text-ink"
                >
                  {t.languages.aiDiscard}
                </button>
                <button
                  type="button"
                  disabled={
                    aiApplying ||
                    Object.values(aiSelectedKeys).filter(Boolean).length === 0
                  }
                  onClick={() => void handleApplyAiPreview()}
                  className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {aiApplying
                    ? t.languages.aiApplying
                    : `${t.languages.aiApplySelected} (${Object.values(aiSelectedKeys).filter(Boolean).length})`}
                </button>
              </div>
            </div>

            {Object.keys(aiPreview.suggestions).length > 0 && (
              <div className="max-h-72 overflow-y-auto rounded-md border border-line bg-surface">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-line bg-surface-subtle text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                    <tr>
                      <th className="w-8 px-3 py-2" />
                      <th className="px-3 py-2">{t.languages.colKey}</th>
                      <th className="px-3 py-2">{t.languages.aiCurrentLabel}</th>
                      <th className="px-3 py-2">{t.languages.aiSuggestedLabel}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {Object.entries(aiPreview.suggestions).map(([key, val]) => {
                      const entry = data?.entries.find((e) => e.key === key);
                      const currentVal = entry
                        ? valueToInputText(
                            getStoredValue(entry, aiPreview.targetLocale),
                          )
                        : "";
                      return (
                        <tr key={key} className="align-top">
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={Boolean(aiSelectedKeys[key])}
                              onChange={(e) =>
                                setAiSelectedKeys((prev) => ({
                                  ...prev,
                                  [key]: e.target.checked,
                                }))
                              }
                            />
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-ink">
                            {key}
                          </td>
                          <td className="px-3 py-2 text-ink-faint">
                            {currentVal || "—"}
                          </td>
                          <td className="px-3 py-2 text-ink">
                            {valueToInputText(val)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {aiPreview.failedKeys.length > 0 && (
              <div className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-[11px] text-danger-text">
                <div className="font-medium">
                  {t.languages.aiPreviewFailed} ({aiPreview.failedKeys.length})
                </div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono">
                  {aiPreview.failedKeys.slice(0, 10).map((f) => (
                    <li key={f.key}>
                      {f.key}: {f.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Add New Language Form */}
        {showAddLocale && (
          <form
            onSubmit={handleAddLocale}
            className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-accent-border bg-surface-subtle p-4 sm:grid-cols-2 lg:grid-cols-5"
          >
            <div className="sm:col-span-2 lg:col-span-5">
              <h2 className="text-sm font-medium text-ink">
                {t.languages.addLanguageTitle}
              </h2>
            </div>
            <label className="space-y-1 text-xs">
              <span className="text-ink-muted">{t.languages.codeLabel}</span>
              <input
                required
                value={newCode}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewCode(val);
                  if (!newLabel) setNewLabel(val.trim().slice(0, 2).toUpperCase());
                }}
                placeholder={t.languages.codePlaceholder}
                className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-ink-muted">{t.languages.shortLabel}</span>
              <input
                required
                maxLength={6}
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder={t.languages.shortLabelPlaceholder}
                className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-ink-muted">
                {t.languages.nativeNameLabel}
              </span>
              <input
                required
                value={newNativeName}
                onChange={(e) => setNewNativeName(e.target.value)}
                placeholder={t.languages.nativeNamePlaceholder}
                className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-ink-muted">
                {t.languages.intlLocaleLabel}
              </span>
              <input
                value={newIntlLocale}
                onChange={(e) => setNewIntlLocale(e.target.value)}
                placeholder={t.languages.intlLocalePlaceholder}
                className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-ink-muted">
                {t.languages.fallbackLabel}
              </span>
              <select
                value={newFallback}
                onChange={(e) => setNewFallback(e.target.value as Locale)}
                className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none"
              >
                <option value="en">English (EN)</option>
                <option value="vi">Tiếng Việt (VI)</option>
              </select>
            </label>
            <div className="flex items-center justify-end gap-2 sm:col-span-2 lg:col-span-5">
              <button
                type="button"
                onClick={() => setShowAddLocale(false)}
                className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink-muted hover:text-ink"
              >
                {t.languages.cancel}
              </button>
              <button
                type="submit"
                disabled={creatingLocale}
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {t.languages.createLanguage}
              </button>
            </div>
          </form>
        )}

        {/* Import JSON Form */}
        {showImport && (
          <form
            onSubmit={handleImportSubmit}
            className="mt-4 space-y-3 rounded-lg border border-line bg-surface-subtle p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-ink">
                {t.languages.importTitle}
              </h2>
              <select
                value={importLocale}
                onChange={(e) => setImportLocale(e.target.value)}
                className="rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-ink focus:outline-none"
              >
                {allLocales.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.label} — {item.nativeName}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-xs text-ink-subtle">{t.languages.importHint}</p>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={6}
              placeholder={`{\n  "nav.chat": "チャット",\n  "common.save": "保存"\n}`}
              className="w-full rounded-md border border-line bg-surface p-2.5 font-mono text-xs text-ink focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-ink-muted">
                <input
                  type="checkbox"
                  checked={importReplace}
                  onChange={(e) => setImportReplace(e.target.checked)}
                />
                {t.languages.importReplaceLabel}
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowImport(false)}
                  className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink-muted hover:text-ink"
                >
                  {t.languages.cancel}
                </button>
                <button
                  type="submit"
                  disabled={importing}
                  className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {t.languages.applyImport}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Filter Bar */}
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={t.languages.searchPlaceholder}
              className="w-full rounded-md border border-line bg-surface py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-placeholder focus:outline-none"
            />
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-ink-subtle">
            <span>{t.languages.editTargetLabel}</span>
            <select
              value={effectiveTargetCode}
              onChange={(e) => {
                setTargetLocale(e.target.value);
                setPage(1);
              }}
              className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none"
            >
              {allLocales.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.label} — {item.nativeName}
                </option>
              ))}
            </select>
          </label>

          <select
            value={namespaceFilter}
            onChange={(e) => {
              setNamespaceFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none"
          >
            <option value="all">{t.languages.allNamespaces}</option>
            {data?.namespaces.map((ns) => (
              <option key={ns} value={ns}>
                {ns}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-md border border-line bg-surface p-0.5">
            {(["all", "customized", "missing", "default"] as const).map(
              (key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setStatusFilter(key);
                    setPage(1);
                  }}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    statusFilter === key
                      ? "bg-surface-sidebar text-ink"
                      : "text-ink-faint hover:text-ink"
                  }`}
                >
                  {key === "all"
                    ? t.languages.filterAll
                    : key === "customized"
                      ? t.languages.filterCustomized
                      : key === "missing"
                        ? t.languages.filterMissing
                        : t.languages.filterDefault}
                </button>
              ),
            )}
          </div>

          {totalCustomized > 0 && !confirmResetAll && (
            <button
              type="button"
              onClick={() => setConfirmResetAll(true)}
              className="inline-flex items-center gap-1 rounded-md border border-danger-border bg-danger-soft px-2.5 py-1.5 text-xs font-medium text-danger-text hover:opacity-90"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t.languages.resetAll}
            </button>
          )}
          {confirmResetAll && (
            <div className="flex items-center gap-2 rounded-md border border-danger-border bg-danger-soft px-2.5 py-1 text-xs text-danger-text">
              <span>{t.languages.confirmResetAll}</span>
              <button
                type="button"
                onClick={() => void handleResetAll()}
                className="font-semibold underline"
              >
                {t.common.yes}
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetAll(false)}
                className="underline opacity-80"
              >
                {t.common.no}
              </button>
            </div>
          )}
        </div>

        {/* Translation Matrix Table */}
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead>
              <tr className="border-b border-line bg-surface-subtle text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="w-[240px] px-4 py-2.5">{t.languages.colKey}</th>
                <th className="px-4 py-2.5">{t.languages.colVi}</th>
                <th className="px-4 py-2.5">
                  {targetMeta
                    ? `${targetMeta.nativeName} (${targetMeta.label})`
                    : t.languages.colEn}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {loading && !data ? (
                <tr>
                  <td
                    colSpan={3}
                    className="px-4 py-10 text-center text-xs text-ink-faint"
                  >
                    {t.common.loading}
                  </td>
                </tr>
              ) : paginatedEntries.length === 0 ? (
                <tr>
                  <td
                    colSpan={3}
                    className="px-4 py-10 text-center text-xs text-ink-faint"
                  >
                    {t.languages.emptyResults}
                  </td>
                </tr>
              ) : (
                paginatedEntries.map((entry) => {
                  const viCustom = isCustomized(entry, "vi");
                  const targetCustom = isCustomized(entry, effectiveTargetCode);
                  const viDirty = isDirty(entry, "vi");
                  const targetDirty = isDirty(entry, effectiveTargetCode);
                  const viText = getDraftText(entry, "vi");
                  const targetText = getDraftText(entry, effectiveTargetCode);
                  const viMissingPh = hasMissingPlaceholderClient(entry, viText);
                  const targetMissingPh = hasMissingPlaceholderClient(
                    entry,
                    targetText,
                  );
                  const fallbackPlaceholder =
                    targetMeta && !targetMeta.builtIn
                      ? valueToInputText(
                          entry.defaults[targetMeta.fallbackLocale],
                        )
                      : "";
                  const rows =
                    entry.kind === "array"
                      ? Math.max(
                          2,
                          Math.min(
                            6,
                            Math.max(
                              viText.split("\n").length,
                              targetText.split("\n").length,
                            ),
                          ),
                        )
                      : 1;

                  return (
                    <tr
                      key={entry.key}
                      className="align-top hover:bg-surface-row-hover/40"
                    >
                      <td className="px-4 py-3">
                        <div className="break-all font-mono text-[11px] font-medium text-ink">
                          {entry.key}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ink-faint">
                            {entry.namespace}
                          </span>
                          <span className="rounded bg-info-soft px-1.5 py-0.5 font-mono text-[10px] text-info-text">
                            {entry.kind === "array"
                              ? t.languages.kindArray
                              : entry.kind === "template"
                                ? t.languages.kindTemplate
                                : t.languages.kindString}
                          </span>
                          {(viCustom || targetCustom) && (
                            <span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] text-accent">
                              {t.languages.badgeModified}
                            </span>
                          )}
                        </div>
                        {entry.kind === "array" && (
                          <p className="mt-1 text-[10px] text-ink-faint">
                            {t.languages.arrayHint}
                          </p>
                        )}
                        {entry.kind === "template" &&
                          entry.placeholders &&
                          entry.placeholders.length > 0 && (
                            <p className="mt-1 text-[10px] text-ink-faint">
                              {t.languages.placeholderHint}{" "}
                              <span className="font-mono text-ink-muted">
                                {entry.placeholders
                                  .map((p) => `{${p}}`)
                                  .join(" ")}
                              </span>
                            </p>
                          )}
                      </td>

                      {/* VI Source Cell */}
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-start gap-1.5">
                            {rows > 1 ? (
                              <textarea
                                value={viText}
                                rows={rows}
                                onChange={(e) =>
                                  setDraftText(entry, "vi", e.target.value)
                                }
                                className={`min-w-0 flex-1 rounded-md border bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none ${
                                  viDirty || viCustom
                                    ? "border-accent-border"
                                    : "border-line"
                                }`}
                              />
                            ) : (
                              <input
                                value={viText}
                                onChange={(e) =>
                                  setDraftText(entry, "vi", e.target.value)
                                }
                                className={`min-w-0 flex-1 rounded-md border bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none ${
                                  viDirty || viCustom
                                    ? "border-accent-border"
                                    : "border-line"
                                }`}
                              />
                            )}
                            {viDirty && (
                              <button
                                type="button"
                                disabled={savingKey === `vi:${entry.key}`}
                                onClick={() => void saveCell(entry, "vi")}
                                className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-accent px-2 text-[11px] font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                                title={t.languages.saveRow}
                              >
                                <Save className="h-3 w-3" />
                              </button>
                            )}
                            {viCustom && (
                              <button
                                type="button"
                                disabled={savingKey === `vi:${entry.key}`}
                                onClick={() => void resetCell(entry, "vi")}
                                className="inline-flex h-7 shrink-0 items-center rounded border border-line px-1.5 text-ink-faint hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                                title={t.languages.resetRow}
                              >
                                <RotateCcw className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          {viMissingPh.length > 0 && (
                            <div className="flex items-center gap-1 text-[10px] text-danger-text">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>
                                {t.languages.missingPlaceholderWarn}:{" "}
                                {viMissingPh.map((m) => `{${m}}`).join(", ")}
                              </span>
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Target Locale Cell */}
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-start gap-1.5">
                            {rows > 1 ? (
                              <textarea
                                value={targetText}
                                rows={rows}
                                placeholder={
                                  fallbackPlaceholder
                                    ? `${t.languages.fallbackHint}: ${fallbackPlaceholder}`
                                    : undefined
                                }
                                onChange={(e) =>
                                  setDraftText(
                                    entry,
                                    effectiveTargetCode,
                                    e.target.value,
                                  )
                                }
                                className={`min-w-0 flex-1 rounded-md border bg-surface px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-placeholder focus:outline-none ${
                                  targetDirty || targetCustom
                                    ? "border-accent-border"
                                    : "border-line"
                                }`}
                              />
                            ) : (
                              <input
                                value={targetText}
                                placeholder={
                                  fallbackPlaceholder
                                    ? `${t.languages.fallbackHint}: ${fallbackPlaceholder}`
                                    : undefined
                                }
                                onChange={(e) =>
                                  setDraftText(
                                    entry,
                                    effectiveTargetCode,
                                    e.target.value,
                                  )
                                }
                                className={`min-w-0 flex-1 rounded-md border bg-surface px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-placeholder focus:outline-none ${
                                  targetDirty || targetCustom
                                    ? "border-accent-border"
                                    : "border-line"
                                }`}
                              />
                            )}
                            <button
                              type="button"
                              disabled={
                                aiTranslatingKey ===
                                  `${effectiveTargetCode}:${entry.key}` ||
                                aiTranslating
                              }
                              onClick={() => void handleAiTranslateRow(entry)}
                              className="inline-flex h-7 shrink-0 items-center rounded border border-line px-1.5 text-ink-faint hover:border-accent-border hover:bg-accent-soft hover:text-accent disabled:opacity-50"
                              title={t.languages.aiTranslateRow}
                            >
                              <Sparkles
                                className={`h-3 w-3 ${
                                  aiTranslatingKey ===
                                  `${effectiveTargetCode}:${entry.key}`
                                    ? "animate-pulse"
                                    : ""
                                }`}
                              />
                            </button>
                            {targetDirty && (
                              <button
                                type="button"
                                disabled={
                                  savingKey ===
                                  `${effectiveTargetCode}:${entry.key}`
                                }
                                onClick={() =>
                                  void saveCell(entry, effectiveTargetCode)
                                }
                                className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-accent px-2 text-[11px] font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                                title={t.languages.saveRow}
                              >
                                <Save className="h-3 w-3" />
                              </button>
                            )}
                            {targetCustom && (
                              <button
                                type="button"
                                disabled={
                                  savingKey ===
                                  `${effectiveTargetCode}:${entry.key}`
                                }
                                onClick={() =>
                                  void resetCell(entry, effectiveTargetCode)
                                }
                                className="inline-flex h-7 shrink-0 items-center rounded border border-line px-1.5 text-ink-faint hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                                title={t.languages.resetRow}
                              >
                                <RotateCcw className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          {targetMissingPh.length > 0 && (
                            <div className="flex items-center gap-1 text-[10px] text-danger-text">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>
                                {t.languages.missingPlaceholderWarn}:{" "}
                                {targetMissingPh
                                  .map((m) => `{${m}}`)
                                  .join(", ")}
                              </span>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        {totalFiltered > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-subtle">
            <div className="flex flex-wrap items-center gap-3">
              <span className="tabular-nums">
                {t.languages.showingRange}{" "}
                <span className="font-medium text-ink">
                  {startIndex + 1}–{endIndex}
                </span>{" "}
                / <span className="font-medium text-ink">{totalFiltered}</span>
              </span>

              <label className="inline-flex items-center gap-1.5">
                <span>{t.languages.pageSizeLabel}</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="rounded-md border border-line bg-surface px-2 py-1 text-xs tabular-nums text-ink focus:outline-none"
                >
                  {[15, 25, 50, 100].map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage(1)}
                title={t.languages.firstPage}
                aria-label={t.languages.firstPage}
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-35"
              >
                <ChevronsLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                title={t.languages.prevPage}
                aria-label={t.languages.prevPage}
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>

              {visiblePageNumbers.map((pageNum) => (
                <button
                  key={pageNum}
                  type="button"
                  onClick={() => setPage(pageNum)}
                  aria-current={pageNum === safePage ? "page" : undefined}
                  className={`inline-flex h-7 min-w-[28px] items-center justify-center rounded border px-2 font-mono text-[11px] font-medium tabular-nums transition-colors ${
                    pageNum === safePage
                      ? "border-accent bg-accent text-white"
                      : "border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink"
                  }`}
                >
                  {pageNum}
                </button>
              ))}

              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                title={t.languages.nextPage}
                aria-label={t.languages.nextPage}
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-35"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage(totalPages)}
                title={t.languages.lastPage}
                aria-label={t.languages.lastPage}
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-35"
              >
                <ChevronsRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </WorkspaceShell>
  );
}
