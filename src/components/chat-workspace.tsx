"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  CheckCircle2,
  Copy,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import type { ResearchReport } from "@/mastra/schemas/research";
import type { ReportEvalResult } from "@/mastra/evals/report-scorer";

type AgentOption = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
};

type ThreadSummary = {
  id: string;
  title: string;
  agentProfileId: string | null;
  role: string;
  updatedAt: string;
};

type LinkedRun = {
  id: string;
  status: string;
  mode: "live" | "demo";
  report: ResearchReport | null;
  eval: ReportEvalResult | null;
  errorMessage: string | null;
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

function renderCited(text: string) {
  return text.split(/(\[C\d+\])/g).map((part, i) => {
    const match = part.match(/^\[(C\d+)\]$/);
    if (match) {
      return (
        <span
          key={i}
          className="mx-0.5 inline-flex rounded bg-[#e6f2ef] px-1 py-0.5 font-mono text-[10px] font-medium text-[#0f5c53]"
        >
          {match[1]}
        </span>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

function reportToMarkdown(report: ResearchReport): string {
  const lines = [`# ${report.title}`, "", report.executiveSummary, ""];
  for (const s of report.sections) {
    lines.push(`## ${s.heading}`, s.bodyMarkdown, "");
  }
  lines.push("## Sources");
  for (const c of report.citations) {
    lines.push(`- [${c.id}] ${c.title} — ${c.url}`);
  }
  return lines.join("\n");
}

export function ChatWorkspace() {
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState("deep-researcher");
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeThread, setActiveThread] = useState<ThreadSummary | null>(null);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const loadAgents = useCallback(async () => {
    const res = await fetch("/api/agents", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { agents: AgentOption[] };
      const enabled = data.agents.filter((a) => a.enabled);
      setAgents(enabled);
      if (enabled.length > 0 && !enabled.some((a) => a.id === selectedAgentId)) {
        setSelectedAgentId(enabled[0].id);
      }
    }
  }, [selectedAgentId]);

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
    loadAgents();
    loadThreads();
    const threadParam = new URLSearchParams(window.location.search).get(
      "thread",
    );
    if (threadParam) {
      pollThread(threadParam);
    }
    return () => stopPolling();
  }, [loadAgents, loadThreads, pollThread, stopPolling]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault();
    const content = input.trim();
    if (content.length < 2 || sending) return;

    setSending(true);
    setError(null);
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
          throw new Error("Failed to create thread");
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
        const body = (await msgRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Failed to send message");
      }

      await pollThread(threadId);
      await loadThreads();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message.");
    } finally {
      setSending(false);
    }
  }

  function handleSelectThread(threadId: string) {
    window.history.replaceState(null, "", `?thread=${threadId}`);
    setError(null);
    pollThread(threadId);
  }

  function handleNewThread() {
    stopPolling();
    setActiveThread(null);
    setMessages([]);
    setError(null);
    window.history.replaceState(null, "", "/");
  }

  async function handleDeleteThread(threadId: string) {
    const res = await fetch(`/api/threads/${threadId}`, { method: "DELETE" });
    if (res.ok) {
      setThreads((prev) => prev.filter((t) => t.id !== threadId));
      if (activeThread?.id === threadId) handleNewThread();
    }
  }

  async function handleCopyReport(msgId: string, report: ResearchReport) {
    await navigator.clipboard.writeText(reportToMarkdown(report));
    setCopiedId(msgId);
    setTimeout(() => setCopiedId(null), 1500);
  }

  return (
    <div className="flex h-screen overflow-hidden">
      {/* Compact thread sidebar */}
      <div className="hidden w-60 shrink-0 flex-col border-r border-[#e6e8ec] bg-[#fafbfc] md:flex">
        <div className="flex items-center justify-between px-4 py-3.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6b7280]">
            Threads
          </span>
          <button
            id="new-thread-btn"
            type="button"
            onClick={handleNewThread}
            className="rounded p-1 text-[#4a5056] hover:bg-[#e8eaee] hover:text-[#14171a]"
            title="New thread"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
          {threads.length === 0 ? (
            <p className="px-2 py-6 text-xs text-[#8a9199]">No threads yet.</p>
          ) : (
            threads.map((t) => {
              const selected = activeThread?.id === t.id;
              return (
                <div
                  key={t.id}
                  className={`group flex items-center justify-between rounded-md px-2.5 py-2 text-xs transition-colors ${
                    selected
                      ? "bg-[#e8eaee] font-medium text-[#14171a]"
                      : "text-[#4a5056] hover:bg-[#eef0f3]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectThread(t.id)}
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    {t.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteThread(t.id)}
                    className="ml-1 hidden shrink-0 rounded p-0.5 text-[#8a9199] hover:text-[#9c2b2b] group-hover:block"
                    aria-label="Delete thread"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Main multi-turn conversation pane */}
      <div className="flex min-w-0 flex-1 flex-col bg-white">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-[#e6e8ec] px-6">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="truncate text-sm font-semibold text-[#14171a]">
              {activeThread?.title ?? "New Thread"}
            </h1>
            <select
              aria-label="Select agent"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="rounded-md border border-[#e6e8ec] bg-[#fafbfc] px-2 py-1 text-xs font-medium text-[#4a5056] focus:border-[#0f5c53] focus:outline-none"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          {activeThread && (
            <span className="rounded bg-[#f5f6f8] px-2 py-0.5 font-mono text-[10px] uppercase text-[#5c636a]">
              {activeThread.role}
            </span>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-8">
          {messages.length === 0 ? (
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center text-center">
              <p className="text-lg font-medium text-[#14171a]">
                Message your agents
              </p>
              <p className="mt-1.5 text-sm text-[#6b7280]">
                Multi-turn threads keep context across follow-ups and auto-load matching skills.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {[
                  "So sánh MCP và A2A 2026",
                  "Audit security cho GitLab MR mới nhất",
                  "Tóm tắt incident latency trên Mattermost",
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setInput(preset)}
                    className="rounded-full border border-[#e6e8ec] bg-[#fafbfc] px-3.5 py-1.5 text-xs text-[#4a5056] hover:border-[#0f5c53]/40 hover:text-[#14171a]"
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
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#e6e8ec] text-xs font-medium text-[#4a5056]">
                        U
                      </div>
                      <div className="pt-0.5 text-sm leading-relaxed text-[#14171a]">
                        {m.content}
                      </div>
                    </div>
                  );
                }

                const working = m.run
                  ? ACTIVE_STATUSES.has(m.run.status)
                  : false;
                const skillsLoaded = m.meta?.skillsLoaded ?? [];

                return (
                  <div key={m.id} className="flex gap-3">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0f5c53] text-xs font-medium text-white">
                      N
                    </div>
                    <div className="min-w-0 flex-1 space-y-2.5 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-[#14171a]">
                          {m.meta?.agentName ?? "Nura"}
                        </span>
                        {m.run && (
                          <span className="inline-flex items-center gap-1 rounded border border-[#e6e8ec] bg-[#fafbfc] px-2 py-0.5 font-mono text-[10px] text-[#4a5056]">
                            {working ? (
                              <Loader2 className="h-2.5 w-2.5 animate-spin text-[#0f5c53]" />
                            ) : (
                              <CheckCircle2 className="h-2.5 w-2.5 text-[#0f5c53]" />
                            )}
                            {m.run.status}
                          </span>
                        )}
                        {skillsLoaded.map((sid) => (
                          <span
                            key={sid}
                            className="rounded bg-[#f0f4ff] px-1.5 py-0.5 font-mono text-[10px] text-[#2b4cb0]"
                          >
                            skill:{sid}
                          </span>
                        ))}
                        {m.run?.eval && (
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase ${
                              m.run.eval.verdict === "pass"
                                ? "bg-[#e6f2ef] text-[#0f5c53]"
                                : m.run.eval.verdict === "warn"
                                  ? "bg-[#fbf4e4] text-[#7a5c1d]"
                                  : "bg-[#fdf4f4] text-[#8a2b2b]"
                            }`}
                          >
                            eval {m.run.eval.overallScore}
                          </span>
                        )}
                      </div>

                      {m.run?.errorMessage && (
                        <p className="rounded-lg border border-[#e7c4c4] bg-[#fdf4f4] px-3 py-2 text-xs text-[#8a2b2b]">
                          {m.run.errorMessage}
                        </p>
                      )}

                      {m.run?.report && (
                        <div className="space-y-3 text-sm leading-relaxed text-[#1f2428]">
                          <p>{renderCited(m.run.report.executiveSummary)}</p>

                          {m.run.report.sections.map((section, idx) => (
                            <div key={idx}>
                              <h2 className="mb-0.5 text-sm font-semibold text-[#14171a]">
                                {section.heading}
                              </h2>
                              <p className="text-[#374151]">
                                {renderCited(section.bodyMarkdown)}
                              </p>
                            </div>
                          ))}

                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {m.run.report.citations.map((c) => (
                              <a
                                key={c.id}
                                href={c.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-[#e6e8ec] bg-[#fafbfc] px-2 py-0.5 text-[11px] text-[#4a5056] hover:border-[#0f5c53]/40 hover:text-[#0f5c53]"
                              >
                                <span className="font-mono text-[10px] font-semibold text-[#0f5c53]">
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
                              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[#6b7280] hover:bg-[#f5f6f8] hover:text-[#14171a]"
                            >
                              <Copy className="h-3 w-3" />
                              {copiedId === m.id ? "Copied" : "Copy MD"}
                            </button>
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
        <div className="shrink-0 border-t border-[#e6e8ec] bg-white px-6 py-4">
          <form
            onSubmit={handleSend}
            className="mx-auto flex max-w-2xl items-end gap-2 rounded-xl border border-[#d8dce2] bg-white px-3 py-2 focus-within:border-[#0f5c53]"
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
                  ? "Reply in thread…"
                  : "Message Nura…"
              }
              className="max-h-32 flex-1 resize-none bg-transparent py-1.5 text-sm text-[#14171a] placeholder:text-[#9aa1a8] focus:outline-none"
            />
            <button
              id="chat-send-btn"
              type="submit"
              disabled={sending || input.trim().length < 2}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#0f5c53] text-white transition-colors hover:bg-[#0c4a43] disabled:opacity-40"
              aria-label="Send message"
            >
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowUp className="h-4 w-4" />
              )}
            </button>
          </form>
          {error && (
            <p className="mx-auto mt-2 max-w-2xl text-xs text-[#8a2b2b]">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
