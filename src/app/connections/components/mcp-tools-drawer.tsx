"use client";

import { useState } from "react";
import {
  Activity,
  AlertTriangle,
  Loader2,
  Play,
  ShieldAlert,
  Wrench,
  X,
} from "lucide-react";
import type {
  McpDiscoveredTool,
  McpHealthStatus,
  McpServerSummary,
  McpToolRisk,
} from "../types";
import { PlatformLogo } from "./platform-logo";

interface McpToolsDrawerProps {
  server: McpServerSummary;
  discoveredTools: McpDiscoveredTool[];
  onClose: () => void;
  onServerUpdated: (server: McpServerSummary) => void;
}

type PlaygroundResult = {
  ok: boolean;
  isError: boolean;
  latencyMs: number;
  risk: McpToolRisk;
  output?: unknown;
  error?: string;
};

function healthBadgeClass(status: McpHealthStatus): string {
  if (status === "healthy") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (status === "degraded") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  }
  if (status === "unhealthy") {
    return "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300";
  }
  return "border-line bg-surface-subtle text-ink-faint";
}

function riskBadgeClass(risk: McpToolRisk): string {
  if (risk === "delete") {
    return "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400";
  }
  if (risk === "write") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400";
  }
  return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
}

export function McpToolsDrawer({
  server,
  discoveredTools,
  onClose,
  onServerUpdated,
}: McpToolsDrawerProps) {
  const [busyTool, setBusyTool] = useState<string | null>(null);
  const [selectedTool, setSelectedTool] = useState<string>(
    discoveredTools[0]?.toolName ?? "",
  );
  const [argsJson, setArgsJson] = useState("{}");
  const [running, setRunning] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [playResult, setPlayResult] = useState<PlaygroundResult | null>(null);

  async function updatePolicy(
    toolName: string,
    patch: { enabled?: boolean; requireApproval?: boolean },
  ) {
    setBusyTool(toolName);
    try {
      const res = await fetch(`/api/mcp/servers/${encodeURIComponent(server.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "tool_policy",
          toolName,
          policy: patch,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { server: McpServerSummary };
        onServerUpdated(data.server);
      }
    } finally {
      setBusyTool(null);
    }
  }

  async function handleRunTool() {
    setPlayError(null);
    setPlayResult(null);
    const toolName = selectedTool.trim();
    if (!toolName) {
      setPlayError("Vui lòng chọn hoặc nhập tên tool.");
      return;
    }

    let parsedArgs: Record<string, unknown> = {};
    try {
      const raw = JSON.parse(argsJson || "{}") as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        setPlayError("Args JSON phải là một object.");
        return;
      }
      parsedArgs = raw as Record<string, unknown>;
    } catch {
      setPlayError("JSON arguments không hợp lệ.");
      return;
    }

    setRunning(true);
    try {
      const res = await fetch(`/api/mcp/servers/${encodeURIComponent(server.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "call_tool",
          toolName,
          args: parsedArgs,
        }),
      });
      const data = (await res.json()) as {
        result?: PlaygroundResult & { health?: McpServerSummary["health"] };
        error?: string;
      };
      if (!res.ok || !data.result) {
        setPlayError(data.error ?? "Không thể gọi tool.");
        return;
      }
      setPlayResult(data.result);
      if (data.result.health) {
        onServerUpdated({ ...server, health: data.result.health });
      }
    } catch {
      setPlayError("Lỗi mạng khi gọi tool.");
    } finally {
      setRunning(false);
    }
  }

  const errorRatePct = (server.health.errorRate * 100).toFixed(1);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-line bg-surface shadow-xl">
        <div className="flex items-start justify-between border-b border-line px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <PlatformLogo platform={server.platform} size="lg" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-base font-semibold text-ink">
                  {server.label}
                </h2>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${healthBadgeClass(server.health.status)}`}
                >
                  {server.health.status}
                </span>
              </div>
              <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
                {server.id} · {server.platform} · {server.transport.toUpperCase()}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-md p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Health metrics */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg border border-line bg-surface-subtle p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-ink-faint">
                <Activity className="h-3.5 w-3.5" />
                Latency gần nhất
              </div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-ink">
                {server.health.lastLatencyMs !== null
                  ? `${server.health.lastLatencyMs} ms`
                  : "—"}
              </div>
            </div>
            <div className="rounded-lg border border-line bg-surface-subtle p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-ink-faint">
                <AlertTriangle className="h-3.5 w-3.5" />
                Tỷ lệ isError
              </div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-ink">
                {errorRatePct}%
              </div>
            </div>
            <div className="rounded-lg border border-line bg-surface-subtle p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-ink-faint">
                <Wrench className="h-3.5 w-3.5" />
                Tổng lượt gọi
              </div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-ink">
                {server.health.totalCalls}
              </div>
            </div>
          </div>

          {server.missingEnvVars.length > 0 && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              <div className="flex items-center gap-1.5 font-medium">
                <ShieldAlert className="h-4 w-4" />
                Thiếu biến môi trường
              </div>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {server.missingEnvVars.map((envName) => (
                  <code
                    key={envName}
                    className="rounded border border-amber-500/30 bg-surface/60 px-1.5 py-0.5 font-mono text-[11px]"
                  >
                    {envName}
                  </code>
                ))}
              </div>
            </div>
          )}

          {server.health.lastError && (
            <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 font-mono text-[11px] text-red-700 dark:text-red-300">
              Lỗi gần nhất: {server.health.lastError}
            </div>
          )}

          {/* Tool list & policies */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
                Danh sách tools ({discoveredTools.length})
              </h3>
              <span className="text-[11px] text-ink-faint">
                Nhấn &ldquo;Kiểm tra kết nối&rdquo; để làm mới
              </span>
            </div>

            {discoveredTools.length === 0 ? (
              <div className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-xs text-ink-faint">
                Chưa discover tool nào cho server này. Bật server và chạy Probe để nạp danh sách.
              </div>
            ) : (
              <div className="divide-y divide-line-subtle overflow-hidden rounded-lg border border-line">
                {discoveredTools.map((tool) => {
                  const policy = server.toolPolicies[tool.toolName];
                  const isEnabled = policy?.enabled ?? tool.enabled;
                  const requireApproval =
                    policy?.requireApproval ?? tool.requireApproval;
                  const isBusy = busyTool === tool.toolName;

                  return (
                    <div
                      key={tool.namespacedName}
                      className="flex flex-col gap-2 bg-surface px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedTool(tool.toolName)}
                            className="truncate font-mono text-xs font-medium text-ink hover:text-accent"
                          >
                            {tool.toolName}
                          </button>
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${riskBadgeClass(tool.risk)}`}
                          >
                            {tool.risk}
                          </span>
                        </div>
                        {tool.description && (
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-ink-faint">
                            {tool.description}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-3 text-[11px] text-ink-muted">
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            disabled={isBusy}
                            checked={requireApproval}
                            onChange={(e) =>
                              updatePolicy(tool.toolName, {
                                requireApproval: e.target.checked,
                              })
                            }
                            className="rounded border-line accent-accent"
                          />
                          Duyệt HITL
                        </label>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isEnabled}
                          disabled={isBusy}
                          onClick={() =>
                            updatePolicy(tool.toolName, { enabled: !isEnabled })
                          }
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors disabled:opacity-50 ${
                            isEnabled ? "bg-accent" : "bg-switch-off"
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                              isEnabled ? "translate-x-4.5" : "translate-x-1"
                            }`}
                          />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Tool Playground */}
          <section className="rounded-lg border border-line bg-surface-subtle p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-faint">
              Tool Playground (Safe Sanitized)
            </h3>
            <p className="mt-0.5 text-[11px] text-ink-faint">
              Gọi thử tool trực tiếp qua <code className="font-mono">sanitizeUntrustedContent()</code> và ghi nhận latency/lỗi.
            </p>

            <div className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-ink-muted">
                  Tên tool
                </label>
                <input
                  value={selectedTool}
                  onChange={(e) => setSelectedTool(e.target.value)}
                  list={`tools-${server.id}`}
                  placeholder="list_channels"
                  className="w-full rounded-md border border-line bg-surface px-3 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
                <datalist id={`tools-${server.id}`}>
                  {discoveredTools.map((t) => (
                    <option key={t.toolName} value={t.toolName} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-ink-muted">
                  Arguments (JSON)
                </label>
                <textarea
                  rows={4}
                  value={argsJson}
                  onChange={(e) => setArgsJson(e.target.value)}
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={handleRunTool}
                disabled={running}
                className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {running ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Chạy thử tool
              </button>

              {playError && (
                <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {playError}
                </div>
              )}

              {playResult && (
                <div className="overflow-hidden rounded-md border border-line bg-surface">
                  <div className="flex items-center justify-between border-b border-line px-3 py-1.5 text-[11px]">
                    <span
                      className={`font-medium ${
                        playResult.ok
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-red-700 dark:text-red-400"
                      }`}
                    >
                      {playResult.ok ? "OK" : playResult.isError ? "isError" : "Error"}
                    </span>
                    <span className="font-mono tabular-nums text-ink-faint">
                      {playResult.risk} · {playResult.latencyMs}ms
                    </span>
                  </div>
                  <pre className="max-h-60 overflow-auto p-3 font-mono text-[11px] text-ink-muted">
                    {playResult.error
                      ? playResult.error
                      : JSON.stringify(playResult.output ?? null, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
