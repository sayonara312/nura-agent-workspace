"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Activity,
  ArrowUp,
  ArrowUpRight,
  CheckCircle2,
  Copy,
  Loader2,
  PanelLeft,
  PanelLeftOpen,
  SquarePen,
} from "lucide-react";
import { AgentActivityBlock } from "./agent-activity-block";
import { ChatHistorySidebar, type ThreadSummary } from "./chat-history-sidebar";
import { RichMessageContent } from "./rich-message-content";
import { RunPipelineDrawer } from "./run-pipeline-drawer";
import {
  buildRunActivity,
  isAgentActivityRecord,
  type AgentActivityRecord,
} from "@/lib/agent-activity";
import type { ResearchReport } from "@/mastra/schemas/research";
import type { ReportEvalResult } from "@/mastra/evals/report-scorer";
import {
  normalizeRunErrorCode,
  type LocalQueuePosition,
  type NormalizedRunErrorCode,
  type Tier2JudgeSummary,
} from "@/lib/run-diagnostics";
import { useI18n } from "@/i18n/context";

type AgentOption = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
};

const HISTORY_COLLAPSED_KEY = "nura-chat-history-collapsed";
const historyCollapseListeners = new Set<() => void>();
let fallbackHistoryCollapsed: boolean | null = null;

function subscribeHistoryCollapsed(listener: () => void): () => void {
  historyCollapseListeners.add(listener);
  return () => {
    historyCollapseListeners.delete(listener);
  };
}

function readHistoryCollapsed(): boolean {
  if (fallbackHistoryCollapsed !== null) return fallbackHistoryCollapsed;
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(HISTORY_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHistoryCollapsed(collapsed: boolean) {
  fallbackHistoryCollapsed = collapsed;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(HISTORY_COLLAPSED_KEY, collapsed ? "1" : "0");
      fallbackHistoryCollapsed = null;
    } catch {
      // Ignore storage access errors.
    }
  }
  historyCollapseListeners.forEach((listener) => listener());
}

type LinkedRun = {
  id: string;
  status: string;
  mode: "live" | "demo";
  plan?: {
    subQueries?: Array<{ id?: string; question?: string }>;
  } | null;
  critique?: {
    score?: number;
    needsMoreResearch?: boolean;
    gaps?: string[];
  } | null;
  report: ResearchReport | null;
  steps?: Array<{
    stepName: string;
    subQueryId?: string | null;
    status: "running" | "done" | "failed";
    payload?: unknown;
  }> | null;
  eval: ReportEvalResult | null;
  tier2Eval?: Tier2JudgeSummary | null;
  errorCode?: NormalizedRunErrorCode | null;
  queue?: LocalQueuePosition | null;
  errorMessage: string | null;
  telemetrySummary?: {
    totalLatencyMs: number;
    totalFallbacks: number;
    totalCostUsd: number;
    lastModel?: string | null;
    lastProviderId?: string | null;
    pendingApprovals?: number;
  } | null;
};

type ThreadMessage = {
  id: string;
  sender: "user" | "assistant" | "system";
  content: string;
  runId: string | null;
  meta: {
    agentName?: string;
    promptVersion?: number;
    skillsLoaded?: string[];
    activity?: AgentActivityRecord;
  } | null;
  run: LinkedRun | null;
};

const ACTIVE_STATUSES = new Set([
  "queued",
  "planning",
  "researching",
  "critiquing",
  "synthesizing",
]);

function reportToMarkdown(
  report: ResearchReport,
  sourcesHeading: string,
): string {
  const lines = [`# ${report.title}`, "", report.executiveSummary, ""];
  for (const s of report.sections) {
    lines.push(`## ${s.heading}`, s.bodyMarkdown, "");
  }
  lines.push(`## ${sourcesHeading}`);
  for (const c of report.citations) {
    lines.push(`- [${c.id}] ${c.title} — ${c.url}`);
  }
  return lines.join("\n");
}

export function ChatWorkspace() {
  const { t } = useI18n();
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState("deep-researcher");
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
  const historyCollapsed = useSyncExternalStore(
    subscribeHistoryCollapsed,
    readHistoryCollapsed,
    () => false,
  );
  const [activeThread, setActiveThread] = useState<ThreadSummary | null>(null);

  const agentNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agents) {
      map.set(agent.id, agent.name);
    }
    return map;
  }, [agents]);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<NormalizedRunErrorCode | null>(null);
  const [debugRunId, setDebugRunId] = useState<string | null>(null);

  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const loadThreads = useCallback(async () => {
    const res = await fetch("/api/threads", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { threads: ThreadSummary[] };
      setThreads(data.threads);
    }
  }, []);

  const pollThread = useCallback(
    async (threadId: string) => {
      stopPolling();
      const tick = async () => {
        try {
          const res = await fetch(`/api/threads/${threadId}`, {
            cache: "no-store",
          });
          if (!res.ok) return;
          const data = (await res.json()) as {
            thread: ThreadSummary;
            messages: ThreadMessage[];
          };
          setActiveThread(data.thread);
          setMessages(data.messages);
          if (data.thread.agentProfileId) {
            setSelectedAgentId(data.thread.agentProfileId);
          }

          const hasActive = data.messages.some(
            (m) => m.run && ACTIVE_STATUSES.has(m.run.status),
          );
          if (hasActive) {
            pollRef.current = setTimeout(tick, 900);
          } else {
            loadThreads();
          }
        } catch {
          stopPolling();
        }
      };
      await tick();
    },
    [loadThreads, stopPolling],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [aRes, tRes] = await Promise.all([
          fetch("/api/agents", { cache: "no-store" }),
          fetch("/api/threads", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (aRes.ok) {
          const data = (await aRes.json()) as { agents: AgentOption[] };
          const enabled = data.agents.filter((a) => a.enabled);
          if (!cancelled) {
            setAgents(enabled);
            setSelectedAgentId((current) =>
              enabled.length > 0 && !enabled.some((a) => a.id === current)
                ? enabled[0].id
                : current,
            );
          }
        }
        if (tRes.ok) {
          const data = (await tRes.json()) as { threads: ThreadSummary[] };
          if (!cancelled) setThreads(data.threads);
        }
      } finally {
        if (!cancelled) setLoadingThreads(false);
      }
      if (cancelled) return;
      const threadParam = new URLSearchParams(window.location.search).get(
        "thread",
      );
      if (threadParam) {
        await pollThread(threadParam);
      }
    })();
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [pollThread, stopPolling]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault();
    const content = input.trim();
    if (content.length < 2 || sending) return;

    setSending(true);
    setError(null);
    setErrorCode(null);
    setInput("");

    try {
      let threadId = activeThread?.id;
      if (!threadId) {
        const createRes = await fetch("/api/threads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: content.slice(0, 60),
            agentProfileId: selectedAgentId,
          }),
        });
        if (!createRes.ok) {
          throw new Error(t.chat.errCreateThread);
        }
        const created = (await createRes.json()) as { thread: ThreadSummary };
        threadId = created.thread.id;
        setActiveThread(created.thread);
        window.history.replaceState(null, "", `?thread=${threadId}`);
      }

      const msgRes = await fetch(`/api/threads/${threadId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content,
          agentProfileId: selectedAgentId,
          maxSubAgents: 3,
        }),
      });
      if (!msgRes.ok) {
        const body = (await msgRes.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        const code = normalizeRunErrorCode(body.error, "failed", body.code);
        setErrorCode(code);
        throw new Error(body.error ?? t.chat.errSendMessage);
      }

      await pollThread(threadId);
      await loadThreads();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.chat.errSendMessage);
    } finally {
      setSending(false);
    }
  }

  function handleSelectThread(threadId: string) {
    window.history.replaceState(null, "", `?thread=${threadId}`);
    setError(null);
    setErrorCode(null);
    setMobileHistoryOpen(false);
    pollThread(threadId);
  }

  function handleNewThread() {
    stopPolling();
    setActiveThread(null);
    setMessages([]);
    setError(null);
    setErrorCode(null);
    setMobileHistoryOpen(false);
    window.history.replaceState(null, "", "/");
  }

  async function handleRenameThread(
    threadId: string,
    title: string,
  ): Promise<boolean> {
    setError(null);
    setErrorCode(null);
    const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? t.chat.errRenameThread);
      return false;
    }
    const data = (await res.json()) as { thread: ThreadSummary };
    setThreads((prev) =>
      prev.map((item) => (item.id === threadId ? data.thread : item)),
    );
    if (activeThread?.id === threadId) {
      setActiveThread(data.thread);
    }
    return true;
  }

  async function handleDeleteThread(threadId: string) {
    setError(null);
    setErrorCode(null);
    const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? t.chat.errDeleteThread);
      return;
    }
    setThreads((prev) => prev.filter((item) => item.id !== threadId));
    if (activeThread?.id === threadId) handleNewThread();
  }

  async function handleCopyReport(msgId: string, report: ResearchReport) {
    await navigator.clipboard.writeText(
      reportToMarkdown(report, t.chat.sourcesHeading),
    );
    setCopiedId(msgId);
    setTimeout(() => setCopiedId(null), 1500);
  }

  return (
    <div className="flex h-[calc(100dvh-3.25rem)] overflow-hidden md:h-screen">
      {/* Desktop collapsible thread history sidebar */}
      {!historyCollapsed && (
        <aside className="hidden w-72 shrink-0 flex-col border-r border-line bg-surface-subtle md:flex">
          <ChatHistorySidebar
            threads={threads}
            loading={loadingThreads}
            activeThreadId={activeThread?.id ?? null}
            agentNameMap={agentNameMap}
            onSelectThread={handleSelectThread}
            onNewThread={handleNewThread}
            onRenameThread={handleRenameThread}
            onDeleteThread={handleDeleteThread}
            closeMode="collapse"
            onClose={() => writeHistoryCollapsed(true)}
          />
        </aside>
      )}

      {/* Mobile thread history drawer */}
      {mobileHistoryOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/40 md:hidden"
          onClick={() => setMobileHistoryOpen(false)}
        >
          <aside
            className="flex h-full w-80 max-w-[85vw] flex-col border-r border-line bg-surface-subtle shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <ChatHistorySidebar
              threads={threads}
              loading={loadingThreads}
              activeThreadId={activeThread?.id ?? null}
              agentNameMap={agentNameMap}
              onSelectThread={handleSelectThread}
              onNewThread={handleNewThread}
              onRenameThread={handleRenameThread}
              onDeleteThread={handleDeleteThread}
              closeMode="close"
              onClose={() => setMobileHistoryOpen(false)}
            />
          </aside>
        </div>
      )}

      {/* Main multi-turn conversation pane */}
      <div className="flex min-w-0 flex-1 flex-col bg-surface">
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-line px-[max(16px,env(safe-area-inset-left,0px))] sm:px-6">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileHistoryOpen(true)}
              aria-label={t.chat.toggleHistory}
              title={t.chat.toggleHistory}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-surface-subtle text-ink-muted hover:bg-surface-hover hover:text-ink md:hidden"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            {historyCollapsed && (
              <div className="hidden shrink-0 items-center gap-1 md:flex">
                <button
                  type="button"
                  onClick={() => writeHistoryCollapsed(false)}
                  aria-label={t.chat.toggleHistory}
                  title={t.chat.toggleHistory}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface-subtle text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleNewThread}
                  aria-label={t.chat.newThread}
                  title={t.chat.newThread}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface-subtle text-ink-muted hover:border-accent-border hover:bg-accent-tint hover:text-accent"
                >
                  <SquarePen className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <h1 className="truncate text-sm font-semibold text-ink">
              {activeThread?.title ?? t.chat.newThread}
            </h1>
            <select
              aria-label={t.chat.selectAgent}
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="max-w-[140px] shrink-0 rounded-md border border-line bg-surface-subtle px-2 py-1 text-xs font-medium text-ink-muted focus:border-accent focus:outline-none sm:max-w-none"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          {activeThread && (
            <span className="shrink-0 rounded bg-surface-sidebar px-2 py-0.5 font-mono text-[10px] uppercase text-ink-subtle">
              {activeThread.role}
            </span>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-8">
          {messages.length === 0 ? (
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center text-center">
              <p className="text-lg font-medium text-ink">
                {t.chat.emptyTitle}
              </p>
              <p className="mt-1.5 text-sm text-ink-faint">
                {t.chat.emptySubtitle}
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {t.chat.presets.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setInput(preset)}
                    className="rounded-full border border-line bg-surface-subtle px-3.5 py-1.5 text-xs text-ink-muted hover:border-accent/40 hover:text-ink"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-2xl space-y-6">
              {messages.map((m) => {
                if (m.sender === "user") {
                  return (
                    <div key={m.id} className="flex gap-3">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-active text-xs font-medium text-ink-muted">
                        U
                      </div>
                      <div className="pt-0.5 text-sm leading-relaxed text-ink">
                        {m.content}
                      </div>
                    </div>
                  );
                }

                const working = m.run
                  ? ACTIVE_STATUSES.has(m.run.status)
                  : false;
                const skillsLoaded = m.meta?.skillsLoaded ?? [];
                const activity: AgentActivityRecord | null = m.run
                  ? buildRunActivity(m.run)
                  : isAgentActivityRecord(m.meta?.activity)
                    ? m.meta.activity
                    : null;

                return (
                  <div key={m.id} className="flex gap-3">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-medium text-white">
                      N
                    </div>
                    <div className="min-w-0 flex-1 space-y-2.5 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-ink">
                          {m.meta?.agentName ?? "Nura"}
                        </span>
                        {m.run && (
                          <span className="inline-flex items-center gap-1 rounded border border-line bg-surface-subtle px-2 py-0.5 font-mono text-[10px] text-ink-muted">
                            {working ? (
                              <Loader2 className="h-2.5 w-2.5 animate-spin text-accent" />
                            ) : (
                              <CheckCircle2 className="h-2.5 w-2.5 text-accent" />
                            )}
                            {m.run.status}
                          </span>
                        )}
                        {skillsLoaded.map((sid) => (
                          <span
                            key={sid}
                            className="rounded bg-info-soft px-1.5 py-0.5 font-mono text-[10px] text-info-text"
                          >
                            skill:{sid}
                          </span>
                        ))}
                        {m.run?.status === "queued" && m.run.queue && (
                          <span className="rounded border border-line bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-muted">
                            {m.run.queue.position !== null
                              ? `FIFO #${m.run.queue.position}`
                              : `FIFO ${m.run.queue.activeCount}/${m.run.queue.concurrencyLimit}`}
                          </span>
                        )}
                        {m.run?.eval && (
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase ${
                              m.run.eval.verdict === "pass"
                                ? "bg-accent-soft text-accent"
                                : m.run.eval.verdict === "warn"
                                  ? "bg-warn-soft text-warn-text"
                                  : "bg-danger-soft text-danger-text"
                            }`}
                          >
                            eval {m.run.eval.overallScore}
                          </span>
                        )}
                        {m.run?.tier2Eval && (
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums ${
                              m.run.tier2Eval.mode === "llm" &&
                              m.run.tier2Eval.unsupportedClaims.length === 0
                                ? "bg-accent-soft text-accent"
                                : m.run.tier2Eval.mode === "llm"
                                  ? "bg-warn-soft text-warn-text"
                                  : "bg-surface-subtle text-ink-muted"
                            }`}
                          >
                            {m.run.tier2Eval.mode === "llm" &&
                            m.run.tier2Eval.groundednessScore !== null
                              ? `judge ${m.run.tier2Eval.groundednessScore}`
                              : `judge ${m.run.tier2Eval.mode}`}
                          </span>
                        )}
                      </div>

                      {activity && (
                        <AgentActivityBlock
                          activity={activity}
                          runId={m.runId}
                          onInspectDeep={(rid) => setDebugRunId(rid)}
                        />
                      )}

                      {(m.run?.errorMessage || m.run?.errorCode) && (
                        <div className="space-y-1 rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text">
                          {m.run.errorCode && (
                            <span className="inline-block rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                              {m.run.errorCode}
                            </span>
                          )}
                          {m.run.errorMessage ? (
                            <p>{m.run.errorMessage}</p>
                          ) : m.run.status === "cancelled" ? (
                            <p>Run đã bị hủy.</p>
                          ) : null}
                        </div>
                      )}

                      {!m.run?.report && m.content.trim().length > 0 && (
                        <RichMessageContent
                          text={m.content}
                          citationPrefix={m.id}
                        />
                      )}

                      {m.run?.report && (
                        <div className="space-y-3">
                          <RichMessageContent
                            text={m.run.report.executiveSummary}
                            citationPrefix={m.id}
                          />

                          {m.run.report.sections.map((section, idx) => (
                            <div key={idx} className="min-w-0 space-y-1">
                              <h2 className="text-sm font-semibold text-ink">
                                {section.heading}
                              </h2>
                              <RichMessageContent
                                text={section.bodyMarkdown}
                                citationPrefix={m.id}
                                className="text-ink-secondary"
                              />
                            </div>
                          ))}

                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {m.run.report.citations.map((c) => (
                              <a
                                key={c.id}
                                id={`citation-${m.id}-${c.id}`}
                                href={c.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-line bg-surface-subtle px-2 py-0.5 text-[11px] text-ink-muted hover:border-accent/40 hover:text-accent"
                              >
                                <span className="font-mono text-[10px] font-semibold text-accent">
                                  {c.id}
                                </span>
                                <span className="max-w-[160px] truncate">
                                  {c.title}
                                </span>
                                <ArrowUpRight className="h-3 w-3 shrink-0" />
                              </a>
                            ))}
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyReport(m.id, m.run!.report!)
                              }
                              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-ink-faint hover:bg-surface-sidebar hover:text-ink"
                            >
                              <Copy className="h-3 w-3" />
                              {copiedId === m.id ? t.chat.copied : t.chat.copyMd}
                            </button>
                            {m.runId ? (
                              <Link
                                href={`/runs/${m.runId}`}
                                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-ink-faint hover:bg-surface-sidebar hover:text-accent"
                              >
                                <Activity className="h-3 w-3" />
                                {t.chat.viewTrace}
                              </Link>
                            ) : null}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {/* Clean multi-turn composer */}
        <div className="shrink-0 border-t border-line bg-surface px-6 py-4">
          <form
            onSubmit={handleSend}
            className="mx-auto flex max-w-2xl items-end gap-2 rounded-xl border border-line-strong bg-surface px-3 py-2 focus-within:border-accent"
          >
            <textarea
              id="chat-input"
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={
                activeThread
                  ? t.chat.replyPlaceholder
                  : t.chat.messagePlaceholder
              }
              className="max-h-32 flex-1 resize-none bg-transparent py-1.5 text-sm text-ink placeholder:text-ink-placeholder focus:outline-none"
            />
            <button
              id="chat-send-btn"
              type="submit"
              disabled={sending || input.trim().length < 2}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-white transition-colors hover:bg-accent-hover disabled:opacity-40"
              aria-label={t.chat.sendMessage}
            >
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowUp className="h-4 w-4" />
              )}
            </button>
          </form>
          {error && (
            <p className="mx-auto mt-2 flex max-w-2xl flex-wrap items-center gap-2 text-xs text-danger-text">
              {errorCode && (
                <span className="rounded border border-danger-border bg-danger-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                  {errorCode}
                </span>
              )}
              <span>{error}</span>
            </p>
          )}
        </div>
      </div>

      <RunPipelineDrawer
        runId={debugRunId}
        onClose={() => setDebugRunId(null)}
        onSelectRun={(id) => setDebugRunId(id)}
      />
    </div>
  );
}
