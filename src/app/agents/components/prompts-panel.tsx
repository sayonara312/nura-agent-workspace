"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, History, RotateCcw, ShieldAlert } from "lucide-react";
import type { AgentProfile } from "./agent-drawer";

interface PromptVersionItem {
  id: string;
  agentId: string;
  version: number;
  rolePrompt: string;
  createdByRole: string;
  changeNote: string | null;
  gateStatus: "seed" | "passed" | "rollback";
  createdAt: string;
}

interface GateResult {
  ok: boolean;
  score: number;
  estimatedTokens: number;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
  blockers: string[];
}

export function PromptsPanel({
  agents,
  onChanged,
}: {
  agents: AgentProfile[];
  onChanged: () => Promise<void>;
}) {
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    agents[0]?.id ?? "",
  );
  const [versions, setVersions] = useState<PromptVersionItem[]>([]);
  const [draft, setDraft] = useState("");
  const [changeNote, setChangeNote] = useState("");
  const [diffVersion, setDiffVersion] = useState<PromptVersionItem | null>(null);
  const [gateResult, setGateResult] = useState<GateResult | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const effectiveAgentId =
    selectedAgentId && agents.some((a) => a.id === selectedAgentId)
      ? selectedAgentId
      : (agents[0]?.id ?? "");

  const loadVersions = useCallback(async (agentId: string) => {
    if (!agentId) return;
    const res = await fetch(
      `/api/prompts?agentId=${encodeURIComponent(agentId)}`,
      { cache: "no-store" },
    );
    if (!res.ok) return;
    const data = (await res.json()) as {
      agent: AgentProfile;
      versions: PromptVersionItem[];
    };
    setVersions(data.versions);
    setDraft(data.agent.rolePrompt);
    setDiffVersion(null);
  }, []);

  useEffect(() => {
    if (!effectiveAgentId) return;
    let cancelled = false;
    void (async () => {
      const res = await fetch(
        `/api/prompts?agentId=${encodeURIComponent(effectiveAgentId)}`,
        { cache: "no-store" },
      );
      if (!res.ok || cancelled) return;
      const data = (await res.json()) as {
        agent: AgentProfile;
        versions: PromptVersionItem[];
      };
      if (cancelled) return;
      setVersions(data.versions);
      setDraft(data.agent.rolePrompt);
      setDiffVersion(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [effectiveAgentId]);

  async function handlePublish() {
    if (!effectiveAgentId) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setGateResult(null);
    try {
      const res = await fetch(
        `/api/prompts/${encodeURIComponent(effectiveAgentId)}/publish`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rolePrompt: draft, changeNote }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        gate?: GateResult;
        version?: PromptVersionItem;
      };
      if (data.gate) setGateResult(data.gate);
      if (!res.ok) {
        setErrorMsg(data.error ?? "Publish blocked");
        return;
      }
      setChangeNote("");
      setStatusMsg(
        `Đã publish v${data.version?.version ?? "?"} (gate ${data.gate?.score ?? 100}/100).`,
      );
      await loadVersions(effectiveAgentId);
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleRollback(targetVersion: number) {
    if (!effectiveAgentId) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setGateResult(null);
    try {
      const res = await fetch(
        `/api/prompts/${encodeURIComponent(effectiveAgentId)}/rollback`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetVersion }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        version?: PromptVersionItem;
      };
      if (!res.ok) {
        setErrorMsg(data.error ?? "Rollback failed");
        return;
      }
      setStatusMsg(
        `Đã rollback về v${targetVersion} (tạo snapshot mới v${data.version?.version ?? "?"}).`,
      );
      await loadVersions(effectiveAgentId);
      await onChanged();
    } finally {
      setBusy(false);
    }
  }

  const currentAgent = agents.find((a) => a.id === effectiveAgentId);
  const estTokens = Math.ceil(draft.trim().length / 4);

  return (
    <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
      <div className="min-w-0 space-y-3 rounded-lg border border-line bg-surface p-4 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <select
              value={effectiveAgentId}
              onChange={(e) => {
                setSelectedAgentId(e.target.value);
                setGateResult(null);
                setStatusMsg(null);
                setErrorMsg(null);
              }}
              className="rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 text-xs font-medium text-ink focus:outline-none"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.id}) — v{a.promptVersion}
                </option>
              ))}
            </select>
            {currentAgent && (
              <span className="rounded bg-surface-sidebar px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-muted">
                ~{estTokens} tokens
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={busy || !draft.trim()}
            onClick={handlePublish}
            className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            Chạy gate & Publish
          </button>
        </div>

        <textarea
          rows={8}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="w-full rounded-md border border-line bg-surface-subtle p-3 font-mono text-xs leading-relaxed text-ink focus:outline-none"
          placeholder="Nhập system prompt..."
        />

        <input
          value={changeNote}
          onChange={(e) => setChangeNote(e.target.value)}
          placeholder="Ghi chú thay đổi (tùy chọn)..."
          className="w-full rounded-md border border-line bg-surface-subtle px-3 py-2 text-xs text-ink focus:outline-none"
        />

        {statusMsg && (
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}
        {errorMsg && (
          <div className="flex items-center gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {gateResult && (
          <div className="rounded-md border border-line bg-surface-subtle p-3">
            <div className="mb-2 flex items-center justify-between text-xs font-medium text-ink">
              <span>Publish Gate</span>
              <span className="font-mono tabular-nums">
                {gateResult.score}/100
              </span>
            </div>
            <ul className="space-y-1 text-xs">
              {gateResult.checks.map((c) => (
                <li
                  key={c.name}
                  className={
                    c.ok
                      ? "text-emerald-700 dark:text-emerald-300"
                      : "text-red-700 dark:text-red-300"
                  }
                >
                  {c.ok ? "PASS" : "BLOCK"} ·{" "}
                  <span className="font-mono">{c.name}</span>: {c.detail}
                </li>
              ))}
            </ul>
          </div>
        )}

        {diffVersion && (
          <div className="rounded-md border border-line bg-surface-subtle p-3">
            <div className="mb-2 flex items-center justify-between text-xs font-medium text-ink">
              <span>
                So sánh v{diffVersion.version} với bản đang sửa
              </span>
              <button
                type="button"
                onClick={() => setDiffVersion(null)}
                className="text-[11px] text-ink-faint hover:text-ink"
              >
                Đóng
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-line bg-surface p-2 font-mono text-[11px] text-ink-muted">
                {diffVersion.rolePrompt}
              </pre>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-line bg-surface p-2 font-mono text-[11px] text-ink">
                {draft}
              </pre>
            </div>
          </div>
        )}
      </div>

      <div className="min-w-0 rounded-lg border border-line bg-surface p-4">
        <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-ink">
          <History className="h-3.5 w-3.5 text-ink-faint" />
          <span>Lịch sử bất biến ({versions.length})</span>
        </div>
        <div className="space-y-2">
          {versions.map((v, idx) => (
            <div
              key={v.id}
              className="rounded-md border border-line bg-surface-subtle p-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold tabular-nums text-ink">
                  v{v.version}
                  {idx === 0 && (
                    <span className="ml-1.5 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                      active
                    </span>
                  )}
                </span>
                <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                  {v.gateStatus}
                </span>
              </div>
              {v.changeNote && (
                <p className="mt-1 truncate text-[11px] text-ink-muted">
                  {v.changeNote}
                </p>
              )}
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDiffVersion(v)}
                  className="rounded border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-muted hover:text-ink"
                >
                  Diff
                </button>
                {idx !== 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleRollback(v.version)}
                    className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 text-[11px] text-ink hover:bg-surface-sidebar disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Rollback
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
