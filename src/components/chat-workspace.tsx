"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import type {
  CritiqueResult,
  ResearchPlan,
  ResearchReport,
} from "@/mastra/schemas/research";
import type { ReportEvalResult } from "@/mastra/evals/report-scorer";

type RunSummary = {
  id: string;
  query: string;
  mode: "live" | "demo";
  status: string;
  title: string | null;
  score: number | null;
  createdAt: string;
};

type RunDetail = {
  id: string;
  query: string;
  mode: "live" | "demo";
  status: string;
  plan: ResearchPlan | null;
  critique: CritiqueResult | null;
  report: ResearchReport | null;
  eval?: ReportEvalResult | null;
  errorMessage: string | null;
  steps: Array<{
    stepName: string;
    subQueryId: string | null;
    status: "running" | "done" | "failed";
    payload: Record<string, unknown> | null;
  }>;
};

const ACTIVE_STATUSES = new Set([
  "queued",
  "planning",
  "researching",
  "critiquing",
  "synthesizing",
]);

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

export function ChatWorkspace() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [activeRun, setActiveRun] = useState<RunDetail | null>(null);
  const [input, setInput] = useState("");
  const [maxSubAgents, setMaxSubAgents] = useState(3);
  const [sending, setSending] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const loadRuns = useCallback(async () => {
    const res = await fetch("/api/runs", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { runs: RunSummary[] };
      setRuns(data.runs);
    }
  }, []);

  const pollRun = useCallback(
    async (runId: string) => {
      stopPolling();
      const tick = async () => {
        try {
          const res = await fetch(`/api/runs/${runId}`, { cache: "no-store" });
          if (!res.ok) return;
          const { run } = (await res.json()) as { run: RunDetail };
          setActiveRun(run);
          if (ACTIVE_STATUSES.has(run.status)) {
            pollRef.current = setTimeout(tick, 800);
          } else {
            loadRuns();
          }
        } catch {
          stopPolling();
        }
      };
      await tick();
    },
    [loadRuns, stopPolling],
  );

  useEffect(() => {
    loadRuns();
    const runParam = new URLSearchParams(window.location.search).get("run");
    if (runParam) {
      pollRun(runParam);
    }
    return () => stopPolling();
  }, [loadRuns, pollRun, stopPolling]);

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault();
    const query = input.trim();
    if (query.length < 3 || sending) return;

    setSending(true);
    setError(null);
    setInput("");

    try {
      const res = await fetch("/api/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, maxSubAgents }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Request failed (${res.status})`);
      }
      const data = (await res.json()) as { runId: string };
      window.history.replaceState(null, "", `?run=${data.runId}`);
      setShowDetails(false);
      await pollRun(data.runId);
      await loadRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message.");
    } finally {
      setSending(false);
    }
  }

  function handleSelectRun(runId: string) {
    window.history.replaceState(null, "", `?run=${runId}`);
    setShowDetails(false);
    setError(null);
    pollRun(runId);
  }

  function handleNewChat() {
    stopPolling();
    setActiveRun(null);
    setError(null);
    setShowDetails(false);
    window.history.replaceState(null, "", "/");
  }

  async function handleDeleteRun(runId: string) {
    const res = await fetch(`/api/runs/${runId}`, { method: "DELETE" });
    if (res.ok) {
      setRuns((prev) => prev.filter((r) => r.id !== runId));
      if (activeRun?.id === runId) handleNewChat();
    }
  }

  async function handleCopy() {
    if (!activeRun?.report) return;
    await navigator.clipboard.writeText(reportToMarkdown(activeRun.report));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const isWorking = activeRun ? ACTIVE_STATUSES.has(activeRun.status) : false;
  const researcherCount = activeRun
    ? activeRun.steps.filter(
        (s) => s.stepName === "researcher" && s.status === "done",
      ).length
    : 0;

  return (
    <div className="flex h-screen overflow-hidden">
      {/* Compact thread sidebar */}
      <div className="hidden w-60 shrink-0 flex-col border-r border-[#e6e8ec] bg-[#fafbfc] md:flex">
        <div className="flex items-center justify-between px-4 py-3.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6b7280]">
            Threads
          </span>
          <button
            id="new-chat-btn"
            type="button"
            onClick={handleNewChat}
            className="rounded p-1 text-[#4a5056] hover:bg-[#e8eaee] hover:text-[#14171a]"
            title="New thread"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
          {runs.length === 0 ? (
            <p className="px-2 py-6 text-xs text-[#8a9199]">
              No threads yet.
            </p>
          ) : (
            runs.map((r) => {
              const selected = activeRun?.id === r.id;
              return (
                <div
                  key={r.id}
                  className={`group flex items-center justify-between rounded-md px-2.5 py-2 text-xs transition-colors ${
                    selected
                      ? "bg-[#e8eaee] font-medium text-[#14171a]"
                      : "text-[#4a5056] hover:bg-[#eef0f3]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectRun(r.id)}
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    {r.title ?? r.query}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteRun(r.id)}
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

      {/* Main chat pane */}
      <div className="flex min-w-0 flex-1 flex-col bg-white">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-[#e6e8ec] px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="truncate text-sm font-semibold text-[#14171a]">
              {activeRun?.report?.title ?? "Nura Assistant"}
            </h1>
            {activeRun && (
              <span className="shrink-0 rounded bg-[#f5f6f8] px-2 py-0.5 font-mono text-[10px] uppercase text-[#5c636a]">
                {activeRun.mode}
              </span>
            )}
          </div>
          {activeRun?.report && (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#e6e8ec] px-2.5 py-1 text-xs font-medium text-[#4a5056] hover:bg-[#f5f6f8]"
            >
              <Copy className="h-3.5 w-3.5" />
              {copied ? "Copied" : "Copy"}
            </button>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-8">
          {!activeRun ? (
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center text-center">
              <p className="text-lg font-medium text-[#14171a]">
                How can Nura help today?
              </p>
              <p className="mt-1.5 text-sm text-[#6b7280]">
                Ask a question to dispatch parallel agents across web and connected MCP servers.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {[
                  "So sánh MCP và A2A 2026",
                  "Kiểm tra độ trễ webhook GitLab",
                  "Tổng hợp sự cố Mattermost tuần qua",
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
              {/* User message */}
              <div className="flex gap-3">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#e6e8ec] text-xs font-medium text-[#4a5056]">
                  U
                </div>
                <div className="pt-0.5 text-sm leading-relaxed text-[#14171a]">
                  {activeRun.query}
                </div>
              </div>

              {/* Assistant response */}
              <div className="flex gap-3">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0f5c53] text-xs font-medium text-white">
                  N
                </div>
                <div className="min-w-0 flex-1 space-y-3 pt-0.5">
                  {/* Single crisp status chip */}
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-[#e6e8ec] bg-[#fafbfc] px-2.5 py-1 text-xs text-[#4a5056]">
                      {isWorking ? (
                        <Loader2 className="h-3 w-3 animate-spin text-[#0f5c53]" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3 text-[#0f5c53]" />
                      )}
                      {isWorking
                        ? `${activeRun.status}…`
                        : `${researcherCount} tracks · ${activeRun.report?.citations.length ?? 0} sources`}
                    </span>

                    {activeRun.eval && (
                      <span
                        className={`rounded px-2 py-1 font-mono text-[10px] font-medium uppercase ${
                          activeRun.eval.verdict === "pass"
                            ? "bg-[#e6f2ef] text-[#0f5c53]"
                            : activeRun.eval.verdict === "warn"
                              ? "bg-[#fbf4e4] text-[#7a5c1d]"
                              : "bg-[#fdf4f4] text-[#8a2b2b]"
                        }`}
                      >
                        Eval {activeRun.eval.overallScore}/100
                      </span>
                    )}
                  </div>

                  {activeRun.errorMessage && (
                    <p className="rounded-lg border border-[#e7c4c4] bg-[#fdf4f4] px-3 py-2 text-xs text-[#8a2b2b]">
                      {activeRun.errorMessage}
                    </p>
                  )}

                  {activeRun.report && (
                    <div className="space-y-4 text-sm leading-relaxed text-[#1f2428]">
                      <p>{renderCited(activeRun.report.executiveSummary)}</p>

                      {activeRun.report.sections.map((section, idx) => (
                        <div key={idx}>
                          <h2 className="mb-1 text-sm font-semibold text-[#14171a]">
                            {section.heading}
                          </h2>
                          <p className="text-[#374151]">
                            {renderCited(section.bodyMarkdown)}
                          </p>
                        </div>
                      ))}

                      {/* Clean inline source chips */}
                      <div className="flex flex-wrap gap-2 pt-1">
                        {activeRun.report.citations.map((c) => (
                          <a
                            key={c.id}
                            href={c.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-[#e6e8ec] bg-[#fafbfc] px-2 py-1 text-xs text-[#4a5056] hover:border-[#0f5c53]/40 hover:text-[#0f5c53]"
                          >
                            <span className="font-mono text-[10px] font-semibold text-[#0f5c53]">
                              {c.id}
                            </span>
                            <span className="max-w-[180px] truncate">{c.title}</span>
                            <ArrowUpRight className="h-3 w-3 shrink-0" />
                          </a>
                        ))}
                      </div>

                      {/* Collapsible trace details */}
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => setShowDetails((v) => !v)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#6b7280] hover:text-[#14171a]"
                        >
                          {showDetails ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                          {showDetails ? "Hide run details" : "Show run details"}
                        </button>

                        {showDetails && activeRun.eval && (
                          <div className="mt-2.5 grid grid-cols-2 gap-2 rounded-lg border border-[#e6e8ec] bg-[#fafbfc] p-3 sm:grid-cols-3">
                            {activeRun.eval.metrics.map((m) => (
                              <div key={m.id}>
                                <p className="text-[10px] text-[#6b7280]">{m.label}</p>
                                <p className="font-mono text-xs font-semibold text-[#14171a]">
                                  {m.score}%
                                </p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Minimal composer */}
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
              placeholder="Message Nura…"
              className="max-h-32 flex-1 resize-none bg-transparent py-1.5 text-sm text-[#14171a] placeholder:text-[#9aa1a8] focus:outline-none"
            />
            <select
              aria-label="Parallel agents"
              value={maxSubAgents}
              onChange={(e) => setMaxSubAgents(Number(e.target.value))}
              className="rounded-md bg-[#f5f6f8] px-2 py-1.5 font-mono text-[11px] text-[#4a5056] focus:outline-none"
            >
              {[2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}x
                </option>
              ))}
            </select>
            <button
              id="chat-send-btn"
              type="submit"
              disabled={sending || input.trim().length < 3}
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
            <p className="mx-auto mt-2 max-w-2xl text-xs text-[#8a2b2b]">{error}</p>
          )}
        </div>
      </div>
    </div>
  );
}
