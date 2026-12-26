"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  MessageSquare,
  PanelLeftClose,
  Pencil,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "@/i18n/context";

export type ThreadLiveStatus =
  | "running"
  | "pending_approval"
  | "error"
  | "ok"
  | "idle";

export type ThreadSummary = {
  id: string;
  title: string;
  agentProfileId: string | null;
  role: string;
  platform?: string;
  connectionId?: string | null;
  externalChannelId?: string | null;
  externalUserId?: string | null;
  status?: ThreadLiveStatus;
  messageCount?: number;
  runCount?: number;
  failedRunCount?: number;
  pendingApprovalCount?: number;
  updatedAt: string;
};

const STATUS_FILTERS = [
  { id: "all", label: "Tất cả" },
  { id: "running", label: "Đang chạy" },
  { id: "error", label: "Lỗi" },
  { id: "pending_approval", label: "Chờ duyệt" },
] as const;

const THREAD_STATUS_BADGE: Record<
  Exclude<ThreadLiveStatus, "ok" | "idle">,
  { label: string; dot: string; pill: string }
> = {
  running: {
    label: "Đang chạy",
    dot: "bg-accent animate-pulse",
    pill: "bg-accent-soft text-accent border-accent-border",
  },
  pending_approval: {
    label: "Chờ duyệt",
    dot: "bg-warn-text",
    pill: "bg-warn-soft text-warn-text border-line",
  },
  error: {
    label: "Lỗi",
    dot: "bg-danger-text",
    pill: "bg-danger-soft text-danger-text border-danger-border",
  },
};

const PLATFORM_BADGE: Record<string, { label: string; cls: string }> = {
  mattermost: {
    label: "MM",
    cls: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  telegram: {
    label: "TG",
    cls: "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  },
  slack: {
    label: "SLK",
    cls: "border-fuchsia-500/30 bg-fuchsia-500/10 text-fuchsia-700 dark:text-fuchsia-300",
  },
  schedule: {
    label: "Lịch",
    cls: "border-accent-border bg-accent-soft text-accent",
  },
  web: {
    label: "Web",
    cls: "border-line bg-surface-active text-ink-faint",
  },
};

const PLATFORM_FILTERS = [
  { id: "all", label: "Tất cả" },
  { id: "web", label: "Web" },
  { id: "schedule", label: "Lịch chạy" },
  { id: "mattermost", label: "Mattermost" },
  { id: "telegram", label: "Telegram" },
] as const;

type GroupKey = "today" | "yesterday" | "last7Days" | "older";

function getGroupKey(iso: string): GroupKey {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "older";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOf7DaysAgo = startOfToday - 6 * 24 * 60 * 60 * 1000;
  const ts = date.getTime();
  if (ts >= startOfToday) return "today";
  if (ts >= startOfYesterday) return "yesterday";
  if (ts >= startOf7DaysAgo) return "last7Days";
  return "older";
}

function formatThreadTime(iso: string, intlLocale: string, justNowLabel: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return justNowLabel;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return intlLocale.startsWith("vi") ? `${diffMin}p` : `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return date.toLocaleTimeString(intlLocale, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString(intlLocale, {
    day: "2-digit",
    month: "2-digit",
  });
}

interface ChatHistorySidebarProps {
  threads: ThreadSummary[];
  loading: boolean;
  activeThreadId: string | null;
  agentNameMap: ReadonlyMap<string, string>;
  onSelectThread: (id: string) => void;
  onNewThread: () => void;
  onRenameThread: (id: string, title: string) => Promise<boolean>;
  onDeleteThread: (id: string) => Promise<void>;
  onClose?: () => void;
  closeMode?: "collapse" | "close";
}

export function ChatHistorySidebar({
  threads,
  loading,
  activeThreadId,
  agentNameMap,
  onSelectThread,
  onNewThread,
  onRenameThread,
  onDeleteThread,
  onClose,
  closeMode = "collapse",
}: ChatHistorySidebarProps) {
  const { t, intlLocale } = useI18n();
  const [search, setSearch] = useState("");
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [remoteThreads, setRemoteThreads] = useState<ThreadSummary[] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const normalizedSearch = search.trim().toLowerCase();
  const hasActiveQuery = Boolean(normalizedSearch || platformFilter !== "all");

  // Query backend for cross-platform filtering and full-text message search.
  useEffect(() => {
    if (!hasActiveQuery) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const params = new URLSearchParams();
      if (platformFilter !== "all") params.set("platform", platformFilter);
      if (search.trim()) params.set("q", search.trim());
      params.set("limit", "60");
      void (async () => {
        try {
          const res = await fetch(`/api/threads?${params.toString()}`, {
            cache: "no-store",
          });
          if (!res.ok || cancelled) return;
          const data = (await res.json()) as { threads: ThreadSummary[] };
          if (!cancelled) setRemoteThreads(data.threads);
        } catch {
          // Fall back to local client-side filtering on transient error.
        }
      })();
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [hasActiveQuery, platformFilter, search]);

  const filteredThreads = useMemo(() => {
    const base = hasActiveQuery && remoteThreads !== null ? remoteThreads : threads;
    return base.filter((thread) => {
      if (statusFilter !== "all" && thread.status !== statusFilter) {
        return false;
      }
      if (hasActiveQuery && remoteThreads !== null) return true;
      if (platformFilter !== "all" && (thread.platform ?? "web") !== platformFilter) {
        return false;
      }
      if (!normalizedSearch) return true;
      const agentLabel = thread.agentProfileId
        ? agentNameMap.get(thread.agentProfileId) ?? thread.agentProfileId
        : "";
      return (
        thread.title.toLowerCase().includes(normalizedSearch) ||
        agentLabel.toLowerCase().includes(normalizedSearch)
      );
    });
  }, [
    hasActiveQuery,
    remoteThreads,
    threads,
    platformFilter,
    statusFilter,
    normalizedSearch,
    agentNameMap,
  ]);

  const groupedThreads = useMemo(() => {
    const order: GroupKey[] = ["today", "yesterday", "last7Days", "older"];
    const buckets: Record<GroupKey, ThreadSummary[]> = {
      today: [],
      yesterday: [],
      last7Days: [],
      older: [],
    };
    for (const thread of filteredThreads) {
      buckets[getGroupKey(thread.updatedAt)].push(thread);
    }
    const labels: Record<GroupKey, string> = {
      today: t.chat.groupToday,
      yesterday: t.chat.groupYesterday,
      last7Days: t.chat.groupLast7Days,
      older: t.chat.groupOlder,
    };
    return order
      .map((key) => ({ key, label: labels[key], items: buckets[key] }))
      .filter((group) => group.items.length > 0);
  }, [
    filteredThreads,
    t.chat.groupToday,
    t.chat.groupYesterday,
    t.chat.groupLast7Days,
    t.chat.groupOlder,
  ]);

  function startRename(thread: ThreadSummary) {
    setConfirmDeleteId(null);
    setEditingId(thread.id);
    setEditingValue(thread.title);
  }

  function cancelRename() {
    setEditingId(null);
    setEditingValue("");
  }

  async function commitRename(threadId: string) {
    const trimmed = editingValue.trim();
    if (!trimmed || savingRename) {
      cancelRename();
      return;
    }
    setSavingRename(true);
    try {
      const ok = await onRenameThread(threadId, trimmed);
      if (ok) cancelRename();
    } finally {
      setSavingRename(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2.5 border-b border-line-subtle px-3.5 pt-3.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
              {t.chat.threads}
            </span>
            <span className="rounded-full bg-surface-active px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-ink-muted">
              {threads.length}
            </span>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title={closeMode === "close" ? t.common.close : t.chat.toggleHistory}
              aria-label={closeMode === "close" ? t.common.close : t.chat.toggleHistory}
              className="rounded-md p-1 text-ink-faint transition-colors hover:bg-surface-active hover:text-ink"
            >
              {closeMode === "close" ? (
                <X className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>
          )}
        </div>

        <button
          id="new-thread-btn"
          type="button"
          onClick={onNewThread}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-colors hover:border-accent-border hover:bg-accent-tint hover:text-accent"
        >
          <SquarePen className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t.chat.newThread}</span>
        </button>

        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-placeholder" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.chat.searchPlaceholder}
            aria-label={t.chat.searchPlaceholder}
            className="w-full rounded-md border border-line bg-surface py-1.5 pr-7 pl-8 text-xs text-ink placeholder:text-ink-placeholder focus:border-accent focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label={t.chat.clearSearch}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-ink-placeholder hover:text-ink"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filter by platform">
          {PLATFORM_FILTERS.map((pf) => {
            const active = platformFilter === pf.id;
            return (
              <button
                key={pf.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPlatformFilter(pf.id)}
                className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                  active
                    ? "border-accent-border bg-accent-tint text-accent"
                    : "border-line bg-surface text-ink-faint hover:bg-surface-active hover:text-ink"
                }`}
              >
                {pf.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filter by status">
          {STATUS_FILTERS.map((sf) => {
            const active = statusFilter === sf.id;
            const count =
              sf.id === "all"
                ? 0
                : threads.filter((th) => th.status === sf.id).length;
            if (sf.id !== "all" && count === 0 && !active) return null;
            return (
              <button
                key={sf.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(sf.id)}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  active
                    ? "border-accent-border bg-accent-soft text-accent"
                    : "border-line bg-surface text-ink-faint hover:text-ink"
                }`}
              >
                <span>{sf.label}</span>
                {count > 0 && (
                  <span className="font-mono text-[9.5px] tabular-nums opacity-80">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2.5 py-3">
        {loading && threads.length === 0 ? (
          <div className="space-y-2 px-1">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="animate-subtle-pulse rounded-lg border border-line-subtle bg-surface px-3 py-2.5"
              >
                <div className="h-3 w-4/5 rounded bg-surface-active" />
                <div className="mt-2 h-2.5 w-1/2 rounded bg-surface-hover" />
              </div>
            ))}
          </div>
        ) : threads.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
            <div className="mb-2.5 flex h-9 w-9 items-center justify-center rounded-full border border-line bg-surface text-ink-placeholder">
              <MessageSquare className="h-4 w-4" />
            </div>
            <p className="text-xs font-medium text-ink-muted">
              {t.chat.noThreads}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-placeholder">
              {t.chat.emptyHistoryHint}
            </p>
          </div>
        ) : filteredThreads.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
            <p className="text-xs text-ink-faint">{t.chat.noSearchMatches}</p>
            <button
              type="button"
              onClick={() => setSearch("")}
              className="mt-2 text-xs font-medium text-accent hover:underline"
            >
              {t.chat.clearSearch}
            </button>
          </div>
        ) : (
          groupedThreads.map((group) => (
            <div key={group.key} className="space-y-1">
              <h3 className="px-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
                {group.label}
              </h3>
              {group.items.map((thread) => {
                const selected = activeThreadId === thread.id;
                const isEditing = editingId === thread.id;
                const isConfirmingDelete = confirmDeleteId === thread.id;
                const agentLabel = thread.agentProfileId
                  ? agentNameMap.get(thread.agentProfileId) ?? thread.agentProfileId
                  : "Nura";

                return (
                  <div
                    key={thread.id}
                    className={`group relative flex items-center gap-1 rounded-lg px-2.5 py-2 transition-colors ${
                      selected
                        ? "bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-line"
                        : "text-ink-muted hover:bg-surface-row-hover hover:text-ink"
                    }`}
                  >
                    {selected && (
                      <span
                        aria-hidden="true"
                        className="absolute top-2 bottom-2 left-0 w-0.5 rounded-full bg-accent"
                      />
                    )}

                    {isEditing ? (
                      <div className="flex min-w-0 flex-1 items-center gap-1">
                        <input
                          type="text"
                          autoFocus
                          value={editingValue}
                          maxLength={120}
                          onChange={(e) => setEditingValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void commitRename(thread.id);
                            } else if (e.key === "Escape") {
                              cancelRename();
                            }
                          }}
                          className="min-w-0 flex-1 rounded border border-accent bg-surface px-1.5 py-0.5 text-xs text-ink focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={savingRename}
                          onClick={() => void commitRename(thread.id)}
                          aria-label={t.common.save}
                          className="rounded p-1 text-accent hover:bg-accent-soft"
                        >
                          <Check className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={cancelRename}
                          aria-label={t.common.cancel}
                          className="rounded p-1 text-ink-faint hover:bg-surface-active hover:text-ink"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ) : isConfirmingDelete ? (
                      <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-danger-text">
                          {t.chat.confirmDelete}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void onDeleteThread(thread.id);
                            }}
                            aria-label={t.common.confirm}
                            className="rounded bg-danger-soft px-1.5 py-0.5 text-[10.5px] font-medium text-danger-text hover:opacity-85"
                          >
                            {t.common.delete}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            aria-label={t.common.cancel}
                            className="rounded p-1 text-ink-faint hover:bg-surface-active hover:text-ink"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelectThread(thread.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div
                            className={`truncate text-[12.5px] leading-snug ${
                              selected ? "font-medium text-ink" : "font-normal"
                            }`}
                          >
                            {thread.title}
                          </div>
                          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10.5px] text-ink-faint">
                            {(() => {
                              const plat = (thread.platform ?? "web").toLowerCase();
                              const badge = PLATFORM_BADGE[plat] ?? {
                                label: plat.slice(0, 4).toUpperCase(),
                                cls: "border-line bg-surface-active text-ink-faint",
                              };
                              return (
                                <span
                                  className={`shrink-0 rounded border px-1 py-[1px] font-mono text-[9px] font-semibold uppercase leading-none ${badge.cls}`}
                                >
                                  {badge.label}
                                </span>
                              );
                            })()}
                            <span className="truncate">{agentLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span className="shrink-0 font-mono tabular-nums text-ink-placeholder">
                              {formatThreadTime(
                                thread.updatedAt,
                                intlLocale,
                                t.chat.justNow,
                              )}
                            </span>
                            {thread.status &&
                              thread.status !== "ok" &&
                              thread.status !== "idle" &&
                              THREAD_STATUS_BADGE[thread.status] && (
                                <span
                                  className={`ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-[1px] text-[9px] font-medium leading-none ${THREAD_STATUS_BADGE[thread.status].pill}`}
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${THREAD_STATUS_BADGE[thread.status].dot}`}
                                  />
                                  {THREAD_STATUS_BADGE[thread.status].label}
                                </span>
                              )}
                          </div>
                        </button>

                        <div
                          className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
                            selected
                              ? "opacity-100"
                              : "opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => startRename(thread)}
                            title={t.chat.renameThread}
                            aria-label={t.chat.renameThread}
                            className="rounded p-1 text-ink-placeholder hover:bg-surface-active hover:text-ink"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              cancelRename();
                              setConfirmDeleteId(thread.id);
                            }}
                            title={t.chat.deleteThread}
                            aria-label={t.chat.deleteThread}
                            className="rounded p-1 text-ink-placeholder hover:bg-danger-soft hover:text-danger-text"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
