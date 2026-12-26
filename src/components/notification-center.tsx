"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Activity,
  AlertTriangle,
  Bell,
  BookOpen,
  CheckCheck,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import { useI18n } from "@/i18n/context";

type ShellMode = "sidebar-left" | "sidebar-right" | "compact-rail";
type SidebarWidth = "normal" | "wide";

const READ_STORAGE_KEY = "nura-notifications-read-v1";
const MAX_READ_IDS = 200;
const POLL_INTERVAL_MS = 30_000;

export type NotificationCategory = "approval" | "run" | "lesson";
export type NotificationTone = "warn" | "danger" | "info" | "success";

export interface NotificationItem {
  id: string;
  category: NotificationCategory;
  tone: NotificationTone;
  title: string;
  subtitle: string;
  timestamp: string;
  href: string;
}

type ApprovalDto = {
  id: string;
  actionType: string;
  targetServer: string;
  summary: string;
  requestedByRole: string;
  createdAt: string;
};

type RunDto = {
  id: string;
  query: string;
  status: string;
  title: string | null;
  updatedAt: string;
};

type LessonDto = {
  id: string;
  domain: string;
  title: string;
  failurePattern: string;
  updatedAt: string;
};

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "planning",
  "researching",
  "critiquing",
  "synthesizing",
]);

const readListeners = new Set<() => void>();
let fallbackReadRaw: string | null = null;

function subscribeReadStore(listener: () => void): () => void {
  readListeners.add(listener);
  const handleStorage = (event: StorageEvent) => {
    if (event.key === READ_STORAGE_KEY || event.key === null) {
      fallbackReadRaw = null;
      listener();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", handleStorage);
  }
  return () => {
    readListeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", handleStorage);
    }
  };
}

function readRawIds(): string {
  if (fallbackReadRaw !== null) return fallbackReadRaw;
  if (typeof window === "undefined") return "[]";
  try {
    return window.localStorage.getItem(READ_STORAGE_KEY) ?? "[]";
  } catch {
    return "[]";
  }
}

function parseReadIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function writeReadIds(ids: string[]) {
  const capped = ids.slice(-MAX_READ_IDS);
  const serialized = JSON.stringify(capped);
  fallbackReadRaw = serialized;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(READ_STORAGE_KEY, serialized);
      fallbackReadRaw = null;
    } catch {
      // Ignore storage access errors (e.g. private browsing).
    }
  }
  readListeners.forEach((listener) => listener());
}

function formatRelativeTime(iso: string, intlLocale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return intlLocale.startsWith("vi") ? "Vừa xong" : "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return intlLocale.startsWith("vi") ? `${diffMin}p` : `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return intlLocale.startsWith("vi") ? `${diffHr}g` : `${diffHr}h`;
  return date.toLocaleDateString(intlLocale, {
    day: "2-digit",
    month: "2-digit",
  });
}

export interface NotificationsController {
  items: NotificationItem[];
  readSet: ReadonlySet<string>;
  unreadCount: number;
  urgentCount: number;
  pendingApprovalCount: number;
  loading: boolean;
  refresh: () => Promise<void>;
  markRead: (id: string) => void;
  markAllRead: () => void;
}

export function useNotifications(): NotificationsController {
  const { t } = useI18n();
  const [approvals, setApprovals] = useState<ApprovalDto[]>([]);
  const [runs, setRuns] = useState<RunDto[]>([]);
  const [lessons, setLessons] = useState<LessonDto[]>([]);
  const [loading, setLoading] = useState(true);

  const rawReadIds = useSyncExternalStore(
    subscribeReadStore,
    readRawIds,
    () => "[]",
  );
  const readList = useMemo(() => parseReadIds(rawReadIds), [rawReadIds]);
  const readSet = useMemo(() => new Set(readList), [readList]);

  const fetchAll = useCallback(async () => {
    const [aRes, rRes, lRes] = await Promise.allSettled([
      fetch("/api/approvals?status=pending", { cache: "no-store" }),
      fetch("/api/runs", { cache: "no-store" }),
      fetch("/api/lessons?status=draft", { cache: "no-store" }),
    ]);

    if (aRes.status === "fulfilled" && aRes.value.ok) {
      const data = (await aRes.value.json().catch(() => null)) as {
        approvals?: ApprovalDto[];
      } | null;
      if (data?.approvals) setApprovals(data.approvals);
    }
    if (rRes.status === "fulfilled" && rRes.value.ok) {
      const data = (await rRes.value.json().catch(() => null)) as {
        runs?: RunDto[];
      } | null;
      if (data?.runs) setRuns(data.runs.slice(0, 12));
    }
    if (lRes.status === "fulfilled" && lRes.value.ok) {
      const data = (await lRes.value.json().catch(() => null)) as {
        lessons?: LessonDto[];
      } | null;
      if (data?.lessons) setLessons(data.lessons);
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      await fetchAll();
    } finally {
      setLoading(false);
    }
  }, [fetchAll]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await fetchAll();
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchAll();
      }
    }, POLL_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void fetchAll();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [fetchAll]);

  const items = useMemo<NotificationItem[]>(() => {
    const list: NotificationItem[] = [];

    for (const a of approvals) {
      list.push({
        id: `approval:${a.id}`,
        category: "approval",
        tone: "warn",
        title: `${t.notifications.pendingApproval}: ${a.actionType}`,
        subtitle: a.summary || `${a.targetServer} · ${a.requestedByRole}`,
        timestamp: a.createdAt,
        href: "/governance",
      });
    }

    for (const r of runs) {
      let tone: NotificationTone = "success";
      let prefix = t.notifications.runCompleted;
      if (r.status === "failed") {
        tone = "danger";
        prefix = t.notifications.runFailed;
      } else if (r.status === "cancelled") {
        tone = "warn";
        prefix = t.notifications.runCancelled;
      } else if (ACTIVE_RUN_STATUSES.has(r.status)) {
        tone = "info";
        prefix = t.notifications.runActive;
      }
      list.push({
        id: `run:${r.id}:${r.status}`,
        category: "run",
        tone,
        title: `${prefix} · ${r.id.slice(0, 8)}`,
        subtitle: r.title ?? r.query,
        timestamp: r.updatedAt,
        href: `/runs/${r.id}`,
      });
    }

    for (const l of lessons) {
      list.push({
        id: `lesson:${l.id}`,
        category: "lesson",
        tone: "info",
        title: `${t.notifications.draftLesson}`,
        subtitle: `${l.title} (${l.domain})`,
        timestamp: l.updatedAt,
        href: "/lessons",
      });
    }

    list.sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    );
    return list;
  }, [approvals, runs, lessons, t.notifications]);

  const unreadItems = useMemo(
    () => items.filter((item) => !readSet.has(item.id)),
    [items, readSet],
  );

  const urgentCount = useMemo(
    () =>
      unreadItems.filter(
        (item) => item.category === "approval" || item.tone === "danger",
      ).length,
    [unreadItems],
  );

  const markRead = useCallback(
    (id: string) => {
      const current = parseReadIds(readRawIds());
      if (current.includes(id)) return;
      writeReadIds([...current, id]);
    },
    [],
  );

  const markAllRead = useCallback(() => {
    const current = parseReadIds(readRawIds());
    const merged = Array.from(new Set([...current, ...items.map((x) => x.id)]));
    writeReadIds(merged);
  }, [items]);

  return {
    items,
    readSet,
    unreadCount: unreadItems.length,
    urgentCount,
    pendingApprovalCount: approvals.length,
    loading,
    refresh,
    markRead,
    markAllRead,
  };
}

export function NotificationBellButton({
  unreadCount,
  urgentCount,
  open,
  onClick,
  compact = false,
}: {
  unreadCount: number;
  urgentCount: number;
  open: boolean;
  onClick: () => void;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const label =
    unreadCount > 0
      ? `${t.notifications.buttonLabel} (${unreadCount} ${t.notifications.unreadLabel})`
      : t.notifications.buttonLabel;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-expanded={open}
      title={label}
      className={`relative inline-flex shrink-0 items-center justify-center rounded-md border transition-colors ${
        compact ? "h-8 w-8" : "h-7 w-7"
      } ${
        open
          ? "border-accent-border bg-accent-soft text-accent"
          : "border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink"
      }`}
    >
      <Bell className="h-3.5 w-3.5" />
      {unreadCount > 0 && (
        <span
          className={`absolute -top-1.5 -right-1.5 inline-flex min-w-[16px] items-center justify-center rounded-full px-1 py-0.5 text-[9px] font-semibold leading-none tabular-nums ring-2 ring-surface-sidebar ${
            urgentCount > 0
              ? "bg-danger-text text-surface"
              : "bg-accent text-white"
          }`}
        >
          {unreadCount > 9 ? "9+" : unreadCount}
        </span>
      )}
    </button>
  );
}

function NotificationIcon({
  category,
  tone,
}: {
  category: NotificationCategory;
  tone: NotificationTone;
}) {
  const chipClass =
    tone === "danger"
      ? "bg-danger-soft text-danger-text border-danger-border"
      : tone === "warn"
        ? "bg-warn-soft text-warn-text border-line"
        : tone === "success"
          ? "bg-accent-soft text-accent border-accent-border"
          : "bg-info-soft text-info-text border-line";

  const icon =
    category === "approval" ? (
      <ShieldAlert className="h-3.5 w-3.5" />
    ) : category === "lesson" ? (
      <BookOpen className="h-3.5 w-3.5" />
    ) : tone === "danger" ? (
      <XCircle className="h-3.5 w-3.5" />
    ) : tone === "warn" ? (
      <AlertTriangle className="h-3.5 w-3.5" />
    ) : tone === "success" ? (
      <CheckCircle2 className="h-3.5 w-3.5" />
    ) : (
      <Activity className="h-3.5 w-3.5" />
    );

  return (
    <span
      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${chipClass}`}
    >
      {icon}
    </span>
  );
}

export function NotificationPanel({
  open,
  onClose,
  shellMode,
  sidebarWidth,
  notifications,
}: {
  open: boolean;
  onClose: () => void;
  shellMode: ShellMode;
  sidebarWidth: SidebarWidth;
  notifications: NotificationsController;
}) {
  const { t, intlLocale } = useI18n();
  const [tab, setTab] = useState<"all" | NotificationCategory>("all");

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const filtered = useMemo(() => {
    if (tab === "all") return notifications.items;
    return notifications.items.filter((item) => item.category === tab);
  }, [notifications.items, tab]);

  if (!open) return null;

  const desktopPosClass =
    shellMode === "sidebar-right"
      ? sidebarWidth === "wide"
        ? "md:right-[16.75rem] md:left-auto md:top-3"
        : "md:right-[13.75rem] md:left-auto md:top-3"
      : shellMode === "compact-rail"
        ? "md:left-[4.75rem] md:right-auto md:top-3"
        : sidebarWidth === "wide"
          ? "md:left-[16.75rem] md:right-auto md:top-3"
          : "md:left-[13.75rem] md:right-auto md:top-3";

  const tabs: Array<{
    id: "all" | NotificationCategory;
    label: string;
    count?: number;
  }> = [
    { id: "all", label: t.notifications.tabAll },
    {
      id: "approval",
      label: t.notifications.tabApprovals,
      count: notifications.pendingApprovalCount || undefined,
    },
    { id: "run", label: t.notifications.tabRuns },
    { id: "lesson", label: t.notifications.tabLessons },
  ];

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/20 md:bg-transparent"
        onClick={onClose}
      />
      <section
        role="dialog"
        aria-label={t.notifications.title}
        className={`fixed top-14 right-3 z-50 flex max-h-[min(34rem,calc(100dvh-4.5rem))] w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl ${desktopPosClass}`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-ink">
              {t.notifications.title}
            </h2>
            {notifications.unreadCount > 0 && (
              <span className="rounded-full bg-accent-soft px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-accent">
                {notifications.unreadCount}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {notifications.unreadCount > 0 && (
              <button
                type="button"
                onClick={notifications.markAllRead}
                title={t.notifications.markAllRead}
                aria-label={t.notifications.markAllRead}
                className="rounded p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <CheckCheck className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void notifications.refresh()}
              title={t.common.refresh}
              aria-label={t.common.refresh}
              className="rounded p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              {notifications.loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              title={t.common.close}
              aria-label={t.common.close}
              className="rounded p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 overflow-x-auto border-b border-line-subtle bg-surface-subtle px-3 py-2">
          {tabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-line"
                    : "text-ink-faint hover:text-ink"
                }`}
              >
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span className="rounded-full bg-warn-soft px-1.5 text-[9.5px] font-semibold tabular-nums text-warn-text">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-line-subtle">
          {notifications.loading && notifications.items.length === 0 ? (
            <div className="flex items-center justify-center gap-2 px-4 py-12 text-xs text-ink-faint">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t.common.loading}</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <Bell className="mb-2 h-6 w-6 text-ink-placeholder" />
              <p className="text-xs text-ink-faint">{t.notifications.empty}</p>
            </div>
          ) : (
            filtered.map((item) => {
              const unread = !notifications.readSet.has(item.id);
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  onClick={() => {
                    notifications.markRead(item.id);
                    onClose();
                  }}
                  className={`flex items-start gap-3 px-4 py-3 transition-colors hover:bg-surface-row-hover ${
                    unread ? "bg-surface-subtle/70" : "bg-surface"
                  }`}
                >
                  <NotificationIcon category={item.category} tone={item.tone} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p
                        className={`min-w-0 truncate text-xs leading-snug ${
                          unread
                            ? "font-semibold text-ink"
                            : "font-medium text-ink-muted"
                        }`}
                      >
                        {item.title}
                      </p>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-placeholder">
                        {formatRelativeTime(item.timestamp, intlLocale)}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-ink-faint">
                      {item.subtitle}
                    </p>
                  </div>
                  {unread && (
                    <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-accent" />
                  )}
                </Link>
              );
            })
          )}
        </div>
      </section>
    </>
  );
}
