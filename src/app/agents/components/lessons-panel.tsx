"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { useI18n } from "@/i18n/context";

type LessonStatus = "draft" | "approved" | "rejected";
type LessonKind = "lesson" | "skill_draft";

type Lesson = {
  id: string;
  domain: string;
  kind: LessonKind;
  title: string;
  failurePattern: string;
  lessonRule: string;
  status: LessonStatus;
  sourceRunId?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

type LessonsResponse = {
  lessons: Lesson[];
  activeIds?: string[];
  ttlDays?: number;
  maxActive?: number;
};

type Tab = "all" | LessonStatus;
type ToastState = { message: string; tone: "success" | "error" | "warn" } | null;

const DAY_MS = 24 * 60 * 60 * 1000;

function normalizeKey(input: {
  domain: string;
  kind: LessonKind;
  title: string;
  lessonRule: string;
}): string {
  return [input.domain, input.kind, input.title, input.lessonRule]
    .map((v) => v.trim().toLowerCase().replace(/\s+/g, " "))
    .join("||");
}

function formatDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function formatExpiryDate(iso: string | undefined, ttlDays: number): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  d.setTime(d.getTime() + ttlDays * DAY_MS);
  return formatDate(d.toISOString());
}

function getAgeDays(iso?: string): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((Date.now() - t) / DAY_MS));
}

function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
  );
}

async function readApiError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data?.error) return `${res.status}: ${data.error}`;
  } catch {
    // Fallback to HTTP status text when response body is not JSON
  }
  return `HTTP ${res.status} ${res.statusText}`.trim();
}

export function LessonsPanel() {
  const { t } = useI18n();
  const [items, setItems] = useState<Lesson[]>([]);
  const [activeIds, setActiveIds] = useState<string[]>([]);
  const [ttlDays, setTtlDays] = useState(90);
  const [maxActive, setMaxActive] = useState(5);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const [domainFilter, setDomainFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState<"all" | LessonKind>("all");

  const [showAdd, setShowAdd] = useState(false);
  const [domain, setDomain] = useState("general");
  const [kind, setKind] = useState<LessonKind>("lesson");
  const [title, setTitle] = useState("");
  const [failurePattern, setFailurePattern] = useState("");
  const [lessonRule, setLessonRule] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editDomain, setEditDomain] = useState("");
  const [editKind, setEditKind] = useState<LessonKind>("lesson");
  const [editTitle, setEditTitle] = useState("");
  const [editPattern, setEditPattern] = useState("");
  const [editRule, setEditRule] = useState("");

  const [pendingDelete, setPendingDelete] = useState<Lesson | null>(null);
  const [mergingDuplicates, setMergingDuplicates] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);

  const showToast = useCallback(
    (message: string, tone: "success" | "error" | "warn") => {
      setToast({ message, tone });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/lessons", { cache: "no-store" });
      if (!res.ok) {
        setLoadError(await readApiError(res));
        return;
      }
      const data = (await res.json()) as LessonsResponse;
      setItems(data.lessons ?? []);
      setActiveIds(data.activeIds ?? []);
      if (data.ttlDays) setTtlDays(data.ttlDays);
      if (data.maxActive) setMaxActive(data.maxActive);
    } catch {
      setLoadError("Network error while loading lessons.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/lessons", { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(await readApiError(res));
          return;
        }
        const data = (await res.json()) as LessonsResponse;
        if (cancelled) return;
        setItems(data.lessons ?? []);
        setActiveIds(data.activeIds ?? []);
        if (data.ttlDays) setTtlDays(data.ttlDays);
        if (data.maxActive) setMaxActive(data.maxActive);
      } catch {
        if (!cancelled) setLoadError("Network error while loading lessons.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const activeRankMap = useMemo(() => {
    const map = new Map<string, number>();
    activeIds.forEach((id, idx) => map.set(id, idx + 1));
    return map;
  }, [activeIds]);

  const duplicateInfo = useMemo(() => {
    const seen = new Map<string, Lesson>();
    const dupIds = new Set<string>();
    const removableIds: string[] = [];
    for (const item of items) {
      const key = normalizeKey(item);
      const first = seen.get(key);
      if (first) {
        dupIds.add(first.id);
        dupIds.add(item.id);
        removableIds.push(item.id);
      } else {
        seen.set(key, item);
      }
    }
    return { dupIds, removableIds };
  }, [items]);

  const domains = useMemo(
    () => [...new Set(items.map((x) => x.domain))].sort(),
    [items],
  );

  const counts = useMemo(
    () => ({
      all: items.length,
      draft: items.filter((x) => x.status === "draft").length,
      approved: items.filter((x) => x.status === "approved").length,
      rejected: items.filter((x) => x.status === "rejected").length,
      inactiveApproved: items.filter(
        (x) => x.status === "approved" && !activeRankMap.has(x.id),
      ).length,
    }),
    [items, activeRankMap],
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((l) => {
      if (tab !== "all" && l.status !== tab) return false;
      if (domainFilter !== "all" && l.domain !== domainFilter) return false;
      if (kindFilter !== "all" && l.kind !== kindFilter) return false;
      if (q) {
        const hay = `${l.title} ${l.lessonRule} ${l.failurePattern} ${l.domain}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, tab, domainFilter, kindFilter, search]);

  const selectedLesson = useMemo(
    () => items.find((x) => x.id === selectedId) ?? null,
    [items, selectedId],
  );

  const liveDuplicate = useMemo(() => {
    if (title.trim().length < 3 || lessonRule.trim().length < 5) return false;
    const key = normalizeKey({ domain, kind, title, lessonRule });
    return items.some((l) => normalizeKey(l) === key);
  }, [items, domain, kind, title, lessonRule]);

  function openDetail(lesson: Lesson) {
    setSelectedId(lesson.id);
    setEditing(false);
  }

  function startEdit(lesson: Lesson) {
    setEditDomain(lesson.domain);
    setEditKind(lesson.kind);
    setEditTitle(lesson.title);
    setEditPattern(lesson.failurePattern);
    setEditRule(lesson.lessonRule);
    setEditing(true);
  }

  async function handleStatus(id: string, status: "approved" | "rejected") {
    try {
      const res = await fetch(`/api/lessons/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        showToast(await readApiError(res), "error");
        return;
      }
      showToast(
        status === "approved" ? t.lessons.approvedToast : t.lessons.rejectedToast,
        "success",
      );
      await load();
    } catch {
      showToast("Network error while updating lesson status.", "error");
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedLesson || !editTitle.trim() || !editRule.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/lessons/${selectedLesson.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: editDomain.trim() || "general",
          kind: editKind,
          title: editTitle.trim(),
          failurePattern: editPattern.trim() || t.lessons.manualNote,
          lessonRule: editRule.trim(),
        }),
      });
      if (!res.ok) {
        showToast(await readApiError(res), "error");
        return;
      }
      setEditing(false);
      showToast(t.lessons.updatedToast, "success");
      await load();
    } catch {
      showToast("Network error while saving lesson.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    try {
      const res = await fetch(`/api/lessons/${target.id}`, { method: "DELETE" });
      if (!res.ok) {
        showToast(await readApiError(res), "error");
        return;
      }
      if (selectedId === target.id) setSelectedId(null);
      showToast(t.lessons.deletedToast, "success");
      await load();
    } catch {
      showToast("Network error while deleting lesson.", "error");
    }
  }

  async function handleMergeDuplicates() {
    if (duplicateInfo.removableIds.length === 0) return;
    setMergingDuplicates(true);
    let removed = 0;
    try {
      for (const id of duplicateInfo.removableIds) {
        const res = await fetch(`/api/lessons/${id}`, { method: "DELETE" });
        if (!res.ok) {
          showToast(await readApiError(res), "error");
          break;
        }
        removed += 1;
      }
      if (removed > 0) {
        showToast(fmt(t.lessons.dupMergedToast, { count: removed }), "success");
        await load();
      }
    } catch {
      showToast("Network error while merging duplicates.", "error");
    } finally {
      setMergingDuplicates(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !lessonRule.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/lessons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: domain.trim() || "general",
          kind,
          title: title.trim(),
          failurePattern: failurePattern.trim() || t.lessons.manualNote,
          lessonRule: lessonRule.trim(),
        }),
      });
      if (!res.ok) {
        showToast(await readApiError(res), "error");
        return;
      }
      const data = (await res.json()) as { duplicate?: boolean };
      if (data.duplicate) {
        showToast(t.lessons.dupSkippedToast, "warn");
      } else {
        showToast(t.lessons.createdToast, "success");
      }
      setTitle("");
      setFailurePattern("");
      setLessonRule("");
      setShowAdd(false);
      await load();
    } catch {
      showToast("Network error while creating lesson.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  function renderStatusBadge(status: LessonStatus) {
    const cls =
      status === "approved"
        ? "bg-accent-soft text-accent"
        : status === "rejected"
          ? "bg-danger-soft text-danger-text"
          : "bg-warn-soft text-warn-text";
    const label =
      status === "approved"
        ? t.lessons.statusApproved
        : status === "rejected"
          ? t.lessons.statusRejected
          : t.lessons.statusDraft;
    return (
      <span className={`inline-flex rounded px-2 py-0.5 font-mono text-[10px] font-medium uppercase ${cls}`}>
        {label}
      </span>
    );
  }

  function renderEffectBadge(l: Lesson) {
    if (duplicateInfo.dupIds.has(l.id)) {
      return (
        <span className="inline-flex rounded border border-line bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn-text">
          {t.lessons.effectDuplicate}
        </span>
      );
    }
    if (l.status !== "approved") {
      return <span className="text-xs text-ink-placeholder">—</span>;
    }
    const age = getAgeDays(l.updatedAt);
    if (age > ttlDays) {
      return (
        <span className="inline-flex rounded bg-danger-soft px-2 py-0.5 text-[11px] font-medium tabular-nums text-danger-text">
          {fmt(t.lessons.effectExpired, { days: age })}
        </span>
      );
    }
    const rank = activeRankMap.get(l.id);
    if (rank) {
      return (
        <span className="inline-flex rounded bg-accent-soft px-2 py-0.5 text-[11px] font-medium tabular-nums text-accent">
          {fmt(t.lessons.effectActive, { rank, max: maxActive })}
        </span>
      );
    }
    return (
      <span className="inline-flex rounded border border-line bg-surface-subtle px-2 py-0.5 text-[11px] font-medium text-ink-muted">
        {fmt(t.lessons.effectOutsideTop, { max: maxActive })}
      </span>
    );
  }

  const activeBarPct = maxActive > 0 ? Math.min(100, (activeIds.length / maxActive) * 100) : 0;

  return (
    <div className="mt-4 space-y-5 min-w-0">
        {/* Header */}
        <div className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-ink">
              {t.lessons.title}
            </h1>
            <p className="mt-1 text-xs text-ink-faint">{t.lessons.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="inline-flex shrink-0 self-start sm:self-center items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            {t.lessons.addLesson}
          </button>
        </div>

        {/* Summary strip */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="min-w-0 rounded-lg border border-line bg-surface p-3.5">
            <div className="text-xs text-ink-faint">{t.lessons.statActiveTitle}</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold tabular-nums text-ink">
                {activeIds.length}/{maxActive}
              </span>
              <span className="text-xs font-medium text-accent">
                {fmt(t.lessons.statActiveHint, { days: ttlDays })}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-sidebar">
              <div
                className="h-full rounded-full bg-accent transition-all"
                style={{ width: `${activeBarPct}%` }}
              />
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-line bg-surface p-3.5">
            <div className="text-xs text-ink-faint">{t.lessons.statDraftTitle}</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold tabular-nums text-ink">
                {counts.draft}
              </span>
              <span className={`text-xs font-medium ${duplicateInfo.removableIds.length > 0 ? "text-warn-text" : "text-ink-faint"}`}>
                {duplicateInfo.removableIds.length > 0
                  ? fmt(t.lessons.dupPairsLabel, { count: duplicateInfo.removableIds.length })
                  : t.lessons.noDupLabel}
              </span>
            </div>
            <p className="mt-2 text-xs text-ink-faint">{t.lessons.statDraftDesc}</p>
          </div>

          <div className="min-w-0 rounded-lg border border-line bg-surface p-3.5">
            <div className="text-xs text-ink-faint">
              {fmt(t.lessons.statInactiveTitle, { max: maxActive })}
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold tabular-nums text-ink">
                {counts.inactiveApproved}
              </span>
              <span className="text-xs text-ink-faint">{t.lessons.statInactiveHint}</span>
            </div>
            <p className="mt-2 text-xs text-ink-faint">{t.lessons.statInactiveDesc}</p>
          </div>
        </div>

        {/* Duplicate warning banner */}
        {duplicateInfo.removableIds.length > 0 && (
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-warn-soft px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-2 text-warn-text">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0">
                {fmt(t.lessons.dupBannerTitle, {
                  count: duplicateInfo.removableIds.length,
                })}
              </span>
            </div>
            <button
              type="button"
              disabled={mergingDuplicates}
              onClick={() => void handleMergeDuplicates()}
              className="shrink-0 self-start rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-60 sm:self-center"
            >
              {mergingDuplicates ? t.lessons.dupMergingBtn : t.lessons.dupMergeBtn}
            </button>
          </div>
        )}

        {loadError && (
          <div className="rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-text">
            {loadError}
          </div>
        )}

        {/* Controls */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="inline-flex max-w-full overflow-x-auto whitespace-nowrap rounded-md border border-line bg-surface p-0.5">
            {(["all", "draft", "approved", "rejected"] as const).map((tabKey) => {
              const label =
                tabKey === "all"
                  ? t.lessons.tabAll
                  : tabKey === "draft"
                    ? t.lessons.tabDraft
                    : tabKey === "approved"
                      ? t.lessons.tabApproved
                      : t.lessons.tabRejected;
              return (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setTab(tabKey)}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors ${
                    tab === tabKey
                      ? "bg-surface-sidebar text-ink"
                      : "text-ink-faint hover:text-ink"
                  }`}
                >
                  <span>{label}</span>
                  <span className="rounded-full border border-line bg-surface px-1.5 text-[10px] tabular-nums text-ink-muted">
                    {counts[tabKey]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <div className="relative flex-1 min-w-[180px] sm:flex-none sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-placeholder" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t.lessons.searchPlaceholder}
                className="w-full rounded-md border border-line bg-surface py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-placeholder focus:outline-none"
              />
            </div>
            <select
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value)}
              className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none"
            >
              <option value="all">{t.lessons.allDomains}</option>
              {domains.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <select
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as "all" | LessonKind)}
              className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none"
            >
              <option value="all">{t.lessons.allKinds}</option>
              <option value="lesson">lesson</option>
              <option value="skill_draft">skill_draft</option>
            </select>
          </div>
        </div>

        {/* Table (desktop) & Cards (mobile) */}
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          {loading ? (
            <div className="px-5 py-10 text-center text-xs text-ink-faint">
              {t.lessons.loadingText}
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-ink-faint">
              {t.lessons.empty}
            </div>
          ) : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-line bg-surface-subtle text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                      <th className="px-4 py-3">{t.lessons.colLesson}</th>
                      <th className="px-4 py-3">{t.lessons.colDomainKind}</th>
                      <th className="px-4 py-3">{t.lessons.colDates}</th>
                      <th className="px-4 py-3">{t.lessons.colPromptEffect}</th>
                      <th className="px-4 py-3">{t.common.status}</th>
                      <th className="px-4 py-3 text-right">{t.common.actions}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {filteredItems.map((l) => (
                      <tr
                        key={l.id}
                        onClick={() => openDetail(l)}
                        className="cursor-pointer transition-colors hover:bg-surface-subtle"
                      >
                        <td className="max-w-sm px-4 py-3.5">
                          <div className="text-sm font-medium text-ink">{l.title}</div>
                          <div className="mt-0.5 truncate text-xs text-ink-faint">
                            {l.lessonRule}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <div className="font-mono text-ink-muted">{l.domain}</div>
                          <div className="mt-0.5 text-ink-faint">{l.kind}</div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 tabular-nums">
                          <div className="text-ink">{formatDate(l.updatedAt)}</div>
                          <div className="mt-0.5 text-ink-faint">
                            {t.lessons.createdLabel}: {formatDate(l.createdAt)}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          {renderEffectBadge(l)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          {renderStatusBadge(l.status)}
                        </td>
                        <td
                          className="whitespace-nowrap px-4 py-3.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-end gap-1">
                            {l.status !== "approved" && (
                              <button
                                type="button"
                                onClick={() => void handleStatus(l.id, "approved")}
                                className="rounded p-1.5 text-accent hover:bg-accent-soft"
                                title={t.common.approve}
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {l.status !== "rejected" && (
                              <button
                                type="button"
                                onClick={() => void handleStatus(l.id, "rejected")}
                                className="rounded p-1.5 text-danger-text hover:bg-danger-soft"
                                title={t.common.reject}
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setPendingDelete(l)}
                              className="rounded p-1.5 text-ink-placeholder hover:text-danger-hover"
                              title={t.common.delete}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="divide-y divide-line-subtle md:hidden">
                {filteredItems.map((l) => (
                  <div
                    key={l.id}
                    onClick={() => openDetail(l)}
                    className="cursor-pointer space-y-2 p-4 hover:bg-surface-subtle"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 text-sm font-medium text-ink">{l.title}</div>
                      {renderStatusBadge(l.status)}
                    </div>
                    <p className="line-clamp-2 text-xs text-ink-faint">{l.lessonRule}</p>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono text-ink-muted">{l.domain}</span>
                      <span className="text-ink-faint">· {l.kind}</span>
                      <span className="tabular-nums text-ink-faint">
                        · {formatDate(l.updatedAt)}
                      </span>
                      {renderEffectBadge(l)}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

      {/* Create Modal */}
      {showAdd && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setShowAdd(false)}
        >
          <form
            onSubmit={(e) => void handleCreate(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
          >
            <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
              <h2 className="text-sm font-semibold text-ink">
                {t.lessons.createModalTitle}
              </h2>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="rounded px-2 py-1 text-xs text-ink-faint hover:bg-surface-hover"
              >
                {t.lessons.closeBtn}
              </button>
            </div>
            <div className="space-y-3 p-5 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-ink-muted">{t.lessons.domainLabel}</span>
                  <input
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder={t.lessons.domainPlaceholder}
                    className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-ink-muted">{t.lessons.kindLabel}</span>
                  <select
                    value={kind}
                    onChange={(e) => setKind(e.target.value as LessonKind)}
                    className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                  >
                    <option value="lesson">lesson</option>
                    <option value="skill_draft">skill_draft</option>
                  </select>
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-ink-muted">{t.lessons.titleLabel}</span>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t.lessons.titlePlaceholder}
                  required
                  className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-ink-muted">{t.lessons.failurePatternLabel}</span>
                <textarea
                  rows={2}
                  value={failurePattern}
                  onChange={(e) => setFailurePattern(e.target.value)}
                  placeholder={t.lessons.failurePatternPlaceholder}
                  className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-ink-muted">{t.lessons.lessonRuleLabel}</span>
                <textarea
                  rows={3}
                  value={lessonRule}
                  onChange={(e) => setLessonRule(e.target.value)}
                  placeholder={t.lessons.lessonRulePlaceholder}
                  required
                  className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                />
              </label>
              {liveDuplicate && (
                <div className="rounded-md border border-line bg-warn-soft px-3 py-2 text-xs text-warn-text">
                  {t.lessons.dupLiveWarn}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-line bg-surface-subtle px-5 py-3">
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink hover:bg-surface-hover"
              >
                {t.lessons.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-60"
              >
                {t.lessons.saveDraft}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Detail & Edit Drawer */}
      {selectedLesson && (
        <div
          className="fixed inset-0 z-40 bg-black/40"
          onClick={() => setSelectedId(null)}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-line bg-surface shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <div className="min-w-0">
                <div className="text-xs text-ink-faint">{t.lessons.detailTitle}</div>
                <h2 className="truncate text-sm font-semibold text-ink">
                  {selectedLesson.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="rounded px-2 py-1 text-xs text-ink-faint hover:bg-surface-hover"
              >
                {t.lessons.closeBtn}
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
              {editing ? (
                <form
                  id="lesson-edit-form"
                  onSubmit={(e) => void handleSaveEdit(e)}
                  className="space-y-3"
                >
                  <label className="block space-y-1">
                    <span className="text-ink-muted">{t.lessons.titleLabel}</span>
                    <input
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      required
                      className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-ink-muted">{t.lessons.domainLabel}</span>
                      <input
                        value={editDomain}
                        onChange={(e) => setEditDomain(e.target.value)}
                        className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 font-mono text-ink focus:outline-none"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-ink-muted">{t.lessons.kindLabel}</span>
                      <select
                        value={editKind}
                        onChange={(e) => setEditKind(e.target.value as LessonKind)}
                        className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                      >
                        <option value="lesson">lesson</option>
                        <option value="skill_draft">skill_draft</option>
                      </select>
                    </label>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-ink-muted">{t.lessons.failurePatternLabel}</span>
                    <textarea
                      rows={3}
                      value={editPattern}
                      onChange={(e) => setEditPattern(e.target.value)}
                      className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-ink-muted">{t.lessons.lessonRuleLabel}</span>
                    <textarea
                      rows={4}
                      value={editRule}
                      onChange={(e) => setEditRule(e.target.value)}
                      required
                      className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-ink focus:outline-none"
                    />
                  </label>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      className="rounded-md border border-line px-3 py-1.5 text-xs text-ink hover:bg-surface-hover"
                    >
                      {t.lessons.cancelBtn}
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-60"
                    >
                      {t.lessons.saveChanges}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    {renderStatusBadge(selectedLesson.status)}
                    {renderEffectBadge(selectedLesson)}
                    <span className="rounded border border-line px-2 py-0.5 font-mono text-ink-muted">
                      {selectedLesson.kind}
                    </span>
                  </div>

                  {(() => {
                    const age = getAgeDays(selectedLesson.updatedAt);
                    const left = Math.max(0, ttlDays - age);
                    const pct = Math.min(100, Math.round((left / ttlDays) * 100));
                    return (
                      <div className="space-y-1.5 rounded-lg border border-line bg-surface-subtle p-3">
                        <div className="flex items-center justify-between tabular-nums">
                          <span className="font-medium text-ink">
                            {fmt(t.lessons.ttlRemaining, { left, total: ttlDays })}
                          </span>
                          <span className="text-ink-faint">
                            {formatExpiryDate(selectedLesson.updatedAt, ttlDays)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sidebar">
                          <div
                            className={`h-full rounded-full ${left === 0 ? "bg-danger-text" : "bg-accent"}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })()}

                  <div className="space-y-1">
                    <div className="font-medium text-ink-muted">
                      {t.lessons.failurePatternLabel}
                    </div>
                    <p className="rounded-md border border-line bg-surface-subtle p-3 leading-relaxed text-ink">
                      {selectedLesson.failurePattern}
                    </p>
                  </div>

                  <div className="space-y-1">
                    <div className="font-medium text-ink-muted">
                      {t.lessons.lessonRuleLabel}
                    </div>
                    <p className="rounded-md border border-line bg-surface-subtle p-3 leading-relaxed text-ink">
                      {selectedLesson.lessonRule}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div>
                      <div className="text-ink-faint">{t.lessons.createdLabel}</div>
                      <div className="mt-0.5 tabular-nums text-ink">
                        {formatDate(selectedLesson.createdAt)}
                      </div>
                    </div>
                    <div>
                      <div className="text-ink-faint">{t.lessons.updatedLabel}</div>
                      <div className="mt-0.5 tabular-nums text-ink">
                        {formatDate(selectedLesson.updatedAt)}
                      </div>
                    </div>
                    <div>
                      <div className="text-ink-faint">
                        {fmt(t.lessons.expiresLabel, { days: ttlDays })}
                      </div>
                      <div className="mt-0.5 tabular-nums text-ink">
                        {formatExpiryDate(selectedLesson.updatedAt, ttlDays)}
                      </div>
                    </div>
                    <div>
                      <div className="text-ink-faint">{t.lessons.sourceRunLabel}</div>
                      <div className="mt-0.5 truncate font-mono text-ink-muted">
                        {selectedLesson.sourceRunId ?? t.lessons.manualNote}
                      </div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-ink-faint">{t.lessons.domainLabel}</div>
                      <div className="mt-0.5 font-mono text-ink">
                        {selectedLesson.domain}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface-subtle px-5 py-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => startEdit(selectedLesson)}
                  className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  <Pencil className="h-3 w-3" />
                  {t.lessons.editBtn}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingDelete(selectedLesson)}
                  className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-danger-text hover:bg-danger-soft"
                >
                  <Trash2 className="h-3 w-3" />
                  {t.common.delete}
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                {selectedLesson.status !== "rejected" && (
                  <button
                    type="button"
                    onClick={() => void handleStatus(selectedLesson.id, "rejected")}
                    className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-danger-text hover:bg-danger-soft"
                  >
                    {t.common.reject}
                  </button>
                )}
                {selectedLesson.status !== "approved" && (
                  <button
                    type="button"
                    onClick={() => void handleStatus(selectedLesson.id, "approved")}
                    className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
                  >
                    {t.common.approve}
                  </button>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {pendingDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPendingDelete(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-lg border border-line bg-surface p-5 shadow-lg"
          >
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-ink">
                {t.lessons.confirmDeleteTitle}
              </h3>
              <p className="text-xs text-ink-faint">
                {fmt(t.lessons.confirmDeleteBody, { title: pendingDelete.title })}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink hover:bg-surface-hover"
              >
                {t.lessons.cancelBtn}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="rounded-md bg-danger-text px-3 py-1.5 text-xs font-medium text-white hover:bg-danger-hover"
              >
                {t.lessons.confirmDeleteBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-[60] max-w-sm rounded-lg border px-4 py-3 text-xs shadow-lg ${
            toast.tone === "error"
              ? "border-danger-border bg-danger-soft text-danger-text"
              : toast.tone === "warn"
                ? "border-line bg-warn-soft text-warn-text"
                : "border-accent-border bg-accent-soft text-accent"
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
