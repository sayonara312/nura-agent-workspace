"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Copy,
  Cpu,
  FileText,
  History,
  Layers,
  Loader2,
  Plug,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { LessonsDrawer } from "@/components/lessons-drawer";
import { McpDrawer } from "@/components/mcp-drawer";
import { ModelsDrawer } from "@/components/models-drawer";
import { SchedulesDrawer } from "@/components/schedules-drawer";
import type {
  CritiqueResult,
  ResearchPlan,
  ResearchReport,
} from "@/mastra/schemas/research";
import type { ReportEvalResult } from "@/mastra/evals/report-scorer";

type RunDetailPayload = {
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

const STATUS_LABELS: Record<string, string> = {
  queued: "Đã xếp hàng chờ background worker…",
  planning: "Lead Orchestrator đang phân rã câu hỏi…",
  researching: "Các Sub-Researcher đang tìm kiếm song song…",
  critiquing: "Critic Agent đang kiểm tra độ phủ & trích dẫn…",
  synthesizing: "Synthesizer Agent đang tổng hợp báo cáo…",
  completed: "Hoàn tất tổng hợp báo cáo.",
  failed: "Phiên nghiên cứu gặp lỗi.",
};

type RunSummary = {
  id: string;
  query: string;
  mode: "live" | "demo";
  status: string;
  maxSubAgents: number;
  title: string | null;
  score: number | null;
  createdAt: string;
};

type ResearcherState = {
  subQueryId: string;
  question: string;
  status: "running" | "done";
  summary?: string;
  findingsCount?: number;
  citationsCount?: number;
};

const EXAMPLE_QUERIES = [
  "So sánh kiến trúc MCP và A2A trong hệ thống Multi-Agent doanh nghiệp 2026",
  "Phân tích trade-off giữa Firecracker microVM và gVisor cho sandbox chạy code AI",
  "Chiến lược Context Engineering & compaction cho coding agent chạy dài hơi",
];

function renderCitedText(text: string, onSelectCitation: (id: string) => void) {
  const parts = text.split(/(\[C\d+\])/g);
  return parts.map((part, idx) => {
    const match = part.match(/^\[(C\d+)\]$/);
    if (match) {
      const id = match[1];
      return (
        <button
          key={`${id}-${idx}`}
          type="button"
          onClick={() => onSelectCitation(id)}
          className="mx-0.5 inline-flex items-center rounded bg-[#e6f2ef] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#0f5c53] transition-colors hover:bg-[#cde7e1]"
          title={`Jump to citation ${id}`}
        >
          {id}
        </button>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function reportToMarkdown(report: ResearchReport): string {
  const lines: string[] = [
    `# ${report.title}`,
    "",
    "## Executive Summary",
    report.executiveSummary,
    "",
  ];
  for (const section of report.sections) {
    lines.push(`## ${section.heading}`, section.bodyMarkdown, "");
  }
  lines.push("## Key Takeaways");
  for (const item of report.keyTakeaways) {
    lines.push(`- ${item}`);
  }
  if (report.limitations.length > 0) {
    lines.push("", "## Limitations");
    for (const item of report.limitations) {
      lines.push(`- ${item}`);
    }
  }
  lines.push("", "## Sources");
  for (const c of report.citations) {
    lines.push(`- [${c.id}] ${c.title} — ${c.url}`);
  }
  return lines.join("\n");
}

export default function HomePage() {
  const [query, setQuery] = useState("");
  const [maxSubAgents, setMaxSubAgents] = useState(3);
  const [isRunning, setIsRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [activeStep, setActiveStep] = useState<string | null>(null);
  const [currentRunId, setCurrentRunId] = useState<string | null>(null);
  const [plan, setPlan] = useState<ResearchPlan | null>(null);
  const [researchers, setResearchers] = useState<Record<string, ResearcherState>>({});
  const [critique, setCritique] = useState<CritiqueResult | null>(null);
  const [report, setReport] = useState<ResearchReport | null>(null);
  const [evalResult, setEvalResult] = useState<ReportEvalResult | null>(null);
  const [reportMode, setReportMode] = useState<"live" | "demo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [highlightedCitation, setHighlightedCitation] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [lessonsOpen, setLessonsOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [historyRuns, setHistoryRuns] = useState<RunSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const researcherList = useMemo(() => Object.values(researchers), [researchers]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const applyRunSnapshot = useCallback((run: RunDetailPayload) => {
    setQuery(run.query);
    setCurrentRunId(run.id);
    setReportMode(run.mode);
    setPlan(run.plan);
    setCritique(run.critique);
    setReport(run.report);
    setEvalResult(run.eval ?? null);
    setError(run.errorMessage);
    setActiveStep(run.status === "completed" ? "done" : run.status);
    setStatusMessage(STATUS_LABELS[run.status] ?? `Status: ${run.status}`);

    const restored: Record<string, ResearcherState> = {};
    for (const s of run.steps) {
      if (s.stepName === "researcher" && s.subQueryId) {
        const prev = restored[s.subQueryId];
        restored[s.subQueryId] = {
          subQueryId: s.subQueryId,
          question:
            (s.payload?.question as string | undefined) ??
            prev?.question ??
            s.subQueryId,
          status: s.status === "done" ? "done" : "running",
          summary: (s.payload?.summary as string | undefined) ?? prev?.summary,
          findingsCount:
            (s.payload?.findingsCount as number | undefined) ??
            prev?.findingsCount,
          citationsCount:
            (s.payload?.citationsCount as number | undefined) ??
            prev?.citationsCount,
        };
      }
    }
    setResearchers(restored);
  }, []);

  const pollRun = useCallback(
    async (runId: string) => {
      stopPolling();
      setIsRunning(true);

      const tick = async () => {
        try {
          const res = await fetch(`/api/runs/${runId}`, { cache: "no-store" });
          if (!res.ok) {
            throw new Error(`Failed to fetch run status (${res.status})`);
          }
          const { run } = (await res.json()) as { run: RunDetailPayload };
          applyRunSnapshot(run);

          if (ACTIVE_STATUSES.has(run.status)) {
            pollTimerRef.current = setTimeout(tick, 800);
          } else {
            setIsRunning(false);
            pollTimerRef.current = null;
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : "Đã xảy ra lỗi kết nối.");
          setIsRunning(false);
          pollTimerRef.current = null;
        }
      };

      await tick();
    },
    [applyRunSnapshot, stopPolling],
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const runParam = params.get("run");
    if (runParam) {
      pollRun(runParam);
    }
    return () => stopPolling();
  }, [pollRun, stopPolling]);

  async function fetchHistory() {
    setHistoryLoading(true);
    try {
      const res = await fetch("/api/runs", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { runs: RunSummary[] };
        setHistoryRuns(data.runs);
      }
    } finally {
      setHistoryLoading(false);
    }
  }

  async function handleOpenHistory() {
    setHistoryOpen(true);
    await fetchHistory();
  }

  async function handleLoadRun(runId: string) {
    setHistoryOpen(false);
    window.history.replaceState(null, "", `?run=${runId}`);
    await pollRun(runId);
  }

  async function handleDeleteRun(runId: string) {
    const res = await fetch(`/api/runs/${runId}`, { method: "DELETE" });
    if (res.ok) {
      setHistoryRuns((prev) => prev.filter((r) => r.id !== runId));
      if (currentRunId === runId) {
        stopPolling();
        setIsRunning(false);
        setCurrentRunId(null);
        window.history.replaceState(null, "", window.location.pathname);
        resetRun();
      }
    }
  }

  function resetRun() {
    stopPolling();
    setStatusMessage("");
    setActiveStep(null);
    setPlan(null);
    setResearchers({});
    setCritique(null);
    setReport(null);
    setEvalResult(null);
    setReportMode(null);
    setError(null);
    setHighlightedCitation(null);
  }

  function handleStop() {
    stopPolling();
    setIsRunning(false);
    setStatusMessage(
      "Đã tạm ngừng theo dõi trên trình duyệt (job nền vẫn tiếp tục chạy và lưu vào DB).",
    );
  }

  async function handleStartResearch(e?: React.FormEvent, presetQuery?: string) {
    e?.preventDefault();
    const targetQuery = (presetQuery ?? query).trim();
    if (targetQuery.length < 3 || isRunning) return;

    if (presetQuery) setQuery(presetQuery);
    resetRun();
    setIsRunning(true);
    setStatusMessage(STATUS_LABELS.queued);

    try {
      const response = await fetch("/api/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: targetQuery, maxSubAgents }),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(text || `Request failed (${response.status})`);
      }

      const payload = (await response.json()) as {
        runId: string;
        mode: "live" | "demo";
      };

      setCurrentRunId(payload.runId);
      setReportMode(payload.mode);
      window.history.replaceState(null, "", `?run=${payload.runId}`);
      await pollRun(payload.runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Đã xảy ra lỗi kết nối.");
      setIsRunning(false);
    }
  }

  function handleSelectCitation(id: string) {
    setHighlightedCitation(id);
    const el = document.getElementById(`citation-${id}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => setHighlightedCitation(null), 2000);
  }

  async function handleCopyMarkdown() {
    if (!report) return;
    await navigator.clipboard.writeText(reportToMarkdown(report));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  const hasActivity = Boolean(plan || researcherList.length > 0 || report || error || isRunning);

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-20 border-b border-[#e4e4e0] bg-[#f7f7f5]/90 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[#0f5c53] text-white">
              <Layers className="h-4 w-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-[#14171a]">
              Nura Agent Workspace
            </span>
            <span className="hidden rounded border border-[#dededa] bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#5c636a] sm:inline-block">
              Mastra · Next.js
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            {reportMode && (
              <span
                className={`rounded-full px-2.5 py-1 font-mono text-[11px] font-medium ${
                  reportMode === "live"
                    ? "bg-[#e6f2ef] text-[#0f5c53]"
                    : "bg-[#f0ece1] text-[#7a5c1d]"
                }`}
              >
                {reportMode === "live" ? "LIVE SOURCES" : "DEMO STREAM"}
              </span>
            )}
            <button
              id="open-models-btn"
              type="button"
              onClick={() => setModelsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#dededa] bg-white px-3 py-1.5 text-xs font-medium text-[#14171a] transition-colors hover:bg-[#f0f0ec]"
            >
              <Cpu className="h-3.5 w-3.5 text-[#0f5c53]" />
              Models
            </button>
            <button
              id="open-schedules-btn"
              type="button"
              onClick={() => setSchedulesOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#dededa] bg-white px-3 py-1.5 text-xs font-medium text-[#14171a] transition-colors hover:bg-[#f0f0ec]"
            >
              <CalendarClock className="h-3.5 w-3.5 text-[#0f5c53]" />
              Lịch chạy
            </button>
            <button
              id="open-lessons-btn"
              type="button"
              onClick={() => setLessonsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#dededa] bg-white px-3 py-1.5 text-xs font-medium text-[#14171a] transition-colors hover:bg-[#f0f0ec]"
            >
              <BookOpen className="h-3.5 w-3.5 text-[#0f5c53]" />
              Lessons
            </button>
            <button
              id="open-mcp-btn"
              type="button"
              onClick={() => setMcpOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#dededa] bg-white px-3 py-1.5 text-xs font-medium text-[#14171a] transition-colors hover:bg-[#f0f0ec]"
            >
              <Plug className="h-3.5 w-3.5 text-[#0f5c53]" />
              MCP
            </button>
            <button
              id="open-history-btn"
              type="button"
              onClick={handleOpenHistory}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#dededa] bg-white px-3 py-1.5 text-xs font-medium text-[#14171a] transition-colors hover:bg-[#f0f0ec]"
            >
              <History className="h-3.5 w-3.5 text-[#5c636a]" />
              Lịch sử
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-10">
        <section className={hasActivity ? "mb-8" : "mx-auto max-w-3xl py-10"}>
          {!hasActivity && (
            <div className="mb-8 text-center">
              <h1 className="text-3xl font-semibold tracking-tight text-[#14171a] sm:text-4xl">
                Nghiên cứu sâu với Multi-Agent
              </h1>
              <p className="mt-3 text-base text-[#5c636a]">
                Orchestrator chia nhỏ câu hỏi → các Sub-Researcher chạy song song
                trong context cô lập → Critic kiểm chứng → Synthesizer xuất báo cáo
                có trích dẫn.
              </p>
            </div>
          )}

          <form
            onSubmit={handleStartResearch}
            className="rounded-xl border border-[#dededa] bg-white p-3 shadow-xs transition-shadow focus-within:border-[#0f5c53]/50 focus-within:shadow-sm"
          >
            <div className="flex items-start gap-3">
              <Search className="mt-2.5 ml-1 h-4 w-4 shrink-0 text-[#8a9199]" />
              <textarea
                id="research-query-input"
                rows={hasActivity ? 2 : 3}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Nhập chủ đề cần nghiên cứu chuyên sâu..."
                className="w-full resize-none bg-transparent py-1.5 text-[15px] leading-relaxed text-[#14171a] placeholder:text-[#9aa1a8] focus:outline-none"
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    handleStartResearch();
                  }
                }}
              />
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-[#f0f0ec] pt-2.5">
              <div className="flex items-center gap-2 text-xs text-[#5c636a]">
                <label htmlFor="max-sub-agents" className="font-medium">
                  Sub-agents song song:
                </label>
                <select
                  id="max-sub-agents"
                  value={maxSubAgents}
                  onChange={(e) => setMaxSubAgents(Number(e.target.value))}
                  disabled={isRunning}
                  className="rounded-md border border-[#dededa] bg-[#f7f7f5] px-2 py-1 font-mono text-xs text-[#14171a] focus:outline-none"
                >
                  {[2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n} agents
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                {isRunning ? (
                  <button
                    id="stop-research-btn"
                    type="button"
                    onClick={handleStop}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6d6d2] bg-white px-3.5 py-2 text-xs font-medium text-[#14171a] transition-colors hover:bg-[#f2f2ef]"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Dừng
                  </button>
                ) : (
                  <button
                    id="start-research-btn"
                    type="submit"
                    disabled={query.trim().length < 3}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f5c53] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0c4a43] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Bắt đầu nghiên cứu
                  </button>
                )}
              </div>
            </div>
          </form>

          {!hasActivity && (
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {EXAMPLE_QUERIES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => handleStartResearch(undefined, example)}
                  className="rounded-full border border-[#e0e0dc] bg-white px-3.5 py-1.5 text-left text-xs text-[#4a5056] transition-colors hover:border-[#0f5c53]/40 hover:text-[#14171a]"
                >
                  {example}
                </button>
              ))}
            </div>
          )}
        </section>

        {hasActivity && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left rail: Multi-Agent Pipeline Monitor */}
            <aside className="space-y-4 lg:col-span-4">
              <div className="rounded-xl border border-[#dededa] bg-white p-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[#666d74]">
                    Luồng thực thi
                  </h2>
                  {isRunning && (
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#0f5c53]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      {activeStep ?? "init"}
                    </span>
                  )}
                </div>
                {statusMessage && (
                  <p className="mt-2 text-xs leading-relaxed text-[#4a5056]">
                    {statusMessage}
                  </p>
                )}
              </div>

              {plan && (
                <div className="rounded-xl border border-[#dededa] bg-white p-4">
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-[#14171a]">
                    <Layers className="h-3.5 w-3.5 text-[#0f5c53]" />
                    Orchestrator Plan
                  </div>
                  <p className="text-xs leading-relaxed text-[#4a5056]">
                    {plan.objective}
                  </p>
                  <p className="mt-2 text-[11px] text-[#7a8189]">{plan.scope}</p>
                </div>
              )}

              {researcherList.length > 0 && (
                <div className="rounded-xl border border-[#dededa] bg-white p-4">
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#666d74]">
                    Sub-Researchers ({researcherList.filter((r) => r.status === "done").length}/{researcherList.length})
                  </h3>
                  <div className="space-y-3">
                    {researcherList.map((r) => (
                      <div
                        key={r.subQueryId}
                        className="rounded-lg border border-[#ecece8] bg-[#fafaf8] p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] font-semibold uppercase text-[#5c636a]">
                            {r.subQueryId}
                          </span>
                          {r.status === "running" ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-[#0f5c53] animate-subtle-pulse">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              đang tìm…
                            </span>
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#0f5c53]" />
                          )}
                        </div>
                        <p className="mt-1.5 text-xs font-medium leading-snug text-[#14171a]">
                          {r.question}
                        </p>
                        {r.summary && (
                          <p className="mt-1.5 text-[11px] leading-relaxed text-[#5c636a]">
                            {r.summary}
                          </p>
                        )}
                        {r.status === "done" && (
                          <div className="mt-2 flex gap-3 font-mono text-[10px] text-[#6f767e]">
                            <span>{r.findingsCount ?? 0} findings</span>
                            <span>{r.citationsCount ?? 0} nguồn</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {critique && (
                <div className="rounded-xl border border-[#dededa] bg-white p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#14171a]">
                      <ShieldCheck className="h-3.5 w-3.5 text-[#0f5c53]" />
                      Critic Gate
                    </div>
                    <span className="rounded bg-[#e6f2ef] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#0f5c53]">
                      {critique.score}/100
                    </span>
                  </div>
                  {critique.gaps.length > 0 && (
                    <ul className="mt-2.5 space-y-1 text-[11px] leading-relaxed text-[#5c636a]">
                      {critique.gaps.map((g, i) => (
                        <li key={i}>• {g}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {evalResult && (
                <div className="rounded-xl border border-[#dededa] bg-white p-4">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-[#14171a]">
                      Eval Scorecard
                    </div>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                        evalResult.verdict === "pass"
                          ? "bg-[#e6f2ef] text-[#0f5c53]"
                          : evalResult.verdict === "warn"
                            ? "bg-[#fbf4e4] text-[#7a5c1d]"
                            : "bg-[#fdf4f4] text-[#8a2b2b]"
                      }`}
                    >
                      {evalResult.verdict} · {evalResult.overallScore}
                    </span>
                  </div>
                  <div className="mt-3 space-y-2">
                    {evalResult.metrics.map((m) => (
                      <div key={m.id}>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[#4a5056]">{m.label}</span>
                          <span className="font-mono text-[10px] font-medium text-[#14171a]">
                            {m.score}%
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#efefe9]">
                          <div
                            className={`h-full rounded-full ${
                              m.status === "pass"
                                ? "bg-[#0f5c53]"
                                : m.status === "warn"
                                  ? "bg-[#c69026]"
                                  : "bg-[#b93838]"
                            }`}
                            style={{ width: `${m.score}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </aside>

            {/* Main Panel: Report & Sources */}
            <section className="lg:col-span-8">
              {error && (
                <div className="mb-4 rounded-xl border border-[#e7c4c4] bg-[#fdf4f4] p-4 text-sm text-[#8a2b2b]">
                  {error}
                </div>
              )}

              {!report && !error && (
                <div className="flex min-h-[320px] flex-col items-center justify-center rounded-xl border border-dashed border-[#d8d8d4] bg-white/70 p-10 text-center">
                  <Loader2 className="h-6 w-6 animate-spin text-[#0f5c53]" />
                  <p className="mt-3 text-sm font-medium text-[#14171a]">
                    Đang tổng hợp bằng chứng đa tác tử…
                  </p>
                  <p className="mt-1 text-xs text-[#666d74]">
                    Các agent chạy trong context riêng và chỉ gửi kết quả đã chắt lọc.
                  </p>
                </div>
              )}

              {report && (
                <article className="rounded-xl border border-[#dededa] bg-white p-6 sm:p-8">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#ecece8] pb-5">
                    <div>
                      <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[11px] text-[#0f5c53]">
                        <FileText className="h-3.5 w-3.5" />
                        SYNTHESIZED REPORT
                      </div>
                      <h2 className="text-2xl font-semibold tracking-tight text-[#14171a]">
                        {report.title}
                      </h2>
                    </div>
                    <button
                      id="copy-markdown-btn"
                      type="button"
                      onClick={handleCopyMarkdown}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#dededa] bg-[#fafaf8] px-3 py-1.5 text-xs font-medium text-[#14171a] transition-colors hover:bg-[#f0f0ec]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {copied ? "Đã copy" : "Copy Markdown"}
                    </button>
                  </div>

                  <div className="mt-6 rounded-lg bg-[#f7f7f5] p-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5c636a]">
                      Tóm tắt điều hành
                    </h3>
                    <p className="mt-2 text-sm leading-relaxed text-[#1f2428]">
                      {renderCitedText(report.executiveSummary, handleSelectCitation)}
                    </p>
                  </div>

                  <div className="mt-7 space-y-6">
                    {report.sections.map((section, idx) => (
                      <div key={idx}>
                        <h3 className="text-base font-semibold text-[#14171a]">
                          {section.heading}
                        </h3>
                        <p className="mt-2 text-sm leading-7 text-[#2b3035]">
                          {renderCitedText(section.bodyMarkdown, handleSelectCitation)}
                        </p>
                      </div>
                    ))}
                  </div>

                  <div className="mt-8 grid grid-cols-1 gap-4 border-t border-[#ecece8] pt-6 sm:grid-cols-2">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5c636a]">
                        Điểm rút ra chính
                      </h3>
                      <ul className="mt-2.5 space-y-1.5 text-sm leading-relaxed text-[#2b3035]">
                        {report.keyTakeaways.map((item, i) => (
                          <li key={i} className="flex gap-2">
                            <span className="text-[#0f5c53]">—</span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {report.limitations.length > 0 && (
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5c636a]">
                          Giới hạn & Lưu ý
                        </h3>
                        <ul className="mt-2.5 space-y-1.5 text-sm leading-relaxed text-[#5c636a]">
                          {report.limitations.map((item, i) => (
                            <li key={i}>• {item}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  <div className="mt-8 border-t border-[#ecece8] pt-6">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5c636a]">
                      Nguồn trích dẫn ({report.citations.length})
                    </h3>
                    <div className="mt-3 space-y-2.5">
                      {report.citations.map((c) => (
                        <div
                          key={c.id}
                          id={`citation-${c.id}`}
                          className={`rounded-lg border p-3 transition-colors ${
                            highlightedCitation === c.id
                              ? "border-[#0f5c53] bg-[#edf6f4]"
                              : "border-[#ecece8] bg-[#fafaf8]"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="rounded bg-[#e6f2ef] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#0f5c53]">
                                  {c.id}
                                </span>
                                <a
                                  href={c.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="truncate text-sm font-medium text-[#14171a] hover:text-[#0f5c53] hover:underline"
                                >
                                  {c.title}
                                </a>
                              </div>
                              <p className="mt-1 text-xs leading-relaxed text-[#5c636a]">
                                {c.snippet}
                              </p>
                            </div>
                            <a
                              href={c.url}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 rounded p-1 text-[#666d74] hover:bg-[#e8e8e4] hover:text-[#14171a]"
                              aria-label={`Open ${c.title}`}
                            >
                              <ArrowUpRight className="h-4 w-4" />
                            </a>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </article>
              )}
            </section>
          </div>
        )}
      </main>

      {historyOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#14171a]/25 backdrop-blur-[1px]">
          <div className="flex h-full w-full max-w-md flex-col border-l border-[#dededa] bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-[#ecece8] px-5 py-4">
              <div>
                <h2 className="text-sm font-semibold text-[#14171a]">
                  Lịch sử nghiên cứu
                </h2>
                <p className="text-[11px] text-[#666d74]">
                  Lưu tự động trong SQLite / LibSQL qua Drizzle ORM
                </p>
              </div>
              <button
                id="close-history-btn"
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="rounded-lg p-1.5 text-[#5c636a] hover:bg-[#f0f0ec] hover:text-[#14171a]"
                aria-label="Đóng lịch sử"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {historyLoading ? (
                <div className="flex items-center justify-center py-12 text-xs text-[#666d74]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#0f5c53]" />
                  Đang tải…
                </div>
              ) : historyRuns.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#dededa] p-8 text-center text-xs text-[#666d74]">
                  Chưa có phiên nghiên cứu nào được lưu.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {historyRuns.map((run) => (
                    <div
                      key={run.id}
                      className={`rounded-lg border p-3 transition-colors ${
                        currentRunId === run.id
                          ? "border-[#0f5c53] bg-[#edf6f4]"
                          : "border-[#ecece8] bg-[#fafaf8] hover:border-[#cfd1cd]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => handleLoadRun(run.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="truncate text-xs font-semibold text-[#14171a]">
                            {run.title ?? run.query}
                          </p>
                          <p className="mt-1 line-clamp-2 text-[11px] text-[#5c636a]">
                            {run.query}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteRun(run.id)}
                          className="shrink-0 rounded p-1 text-[#8a9199] hover:bg-[#faeaea] hover:text-[#9c2b2b]"
                          aria-label="Xóa phiên"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[10px] text-[#6f767e]">
                        <span className="rounded bg-white px-1.5 py-0.5 uppercase border border-[#e4e4e0]">
                          {run.status}
                        </span>
                        <span className="uppercase">{run.mode}</span>
                        {run.score !== null && (
                          <span className="text-[#0f5c53] font-medium">
                            {run.score}/100
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <McpDrawer open={mcpOpen} onClose={() => setMcpOpen(false)} />
      <LessonsDrawer open={lessonsOpen} onClose={() => setLessonsOpen(false)} />
      <SchedulesDrawer
        open={schedulesOpen}
        onClose={() => setSchedulesOpen(false)}
        onRunTriggered={(runId) => {
          setSchedulesOpen(false);
          handleLoadRun(runId);
        }}
      />
      <ModelsDrawer open={modelsOpen} onClose={() => setModelsOpen(false)} />
    </div>
  );
}
