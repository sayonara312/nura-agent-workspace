"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, Wrench } from "lucide-react";

interface UnifiedToolItem {
  id: string;
  name: string;
  source: "builtin" | "mcp";
  description: string;
  configured: boolean;
  enabled: boolean;
  risk: "read" | "write" | "delete";
  envVar: string | null;
  schemaSummary: string;
  guardrails: string[];
  allowedRoles: string[];
  boundAgentIds: string[];
  healthStatus?: string;
}

export function ToolsPanel() {
  const [tools, setTools] = useState<UnifiedToolItem[]>([]);
  const [filter, setFilter] = useState<"all" | "builtin" | "mcp">("all");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await fetch("/api/tools", { cache: "no-store" });
      if (!res.ok || cancelled) return;
      const data = (await res.json()) as { tools: UnifiedToolItem[] };
      if (!cancelled) setTools(data.tools);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const visible =
    filter === "all" ? tools : tools.filter((t) => t.source === filter);

  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-line bg-surface p-0.5 text-xs">
          {(["all", "builtin", "mcp"] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded px-2.5 py-1 font-medium ${
                filter === key
                  ? "bg-surface-sidebar text-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {key === "all"
                ? `Tất cả (${tools.length})`
                : key === "builtin"
                  ? `Built-in (${tools.filter((t) => t.source === "builtin").length})`
                  : `MCP (${tools.filter((t) => t.source === "mcp").length})`}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead>
            <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
              <th className="px-5 py-3">Tool</th>
              <th className="px-4 py-3">Nguồn & Risk</th>
              <th className="px-4 py-3">Schema & Guardrails</th>
              <th className="px-4 py-3">RBAC & Agent</th>
              <th className="px-5 py-3 text-right">Trạng thái</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {visible.map((tool) => (
              <tr key={`${tool.source}-${tool.id}`} className="align-top hover:bg-surface-subtle">
                <td className="px-5 py-3.5">
                  <div className="flex items-center gap-1.5 font-medium text-ink">
                    <Wrench className="h-3.5 w-3.5 text-ink-faint" />
                    <span>{tool.name}</span>
                  </div>
                  <div className="font-mono text-[11px] text-ink-faint">
                    {tool.id}
                  </div>
                  <p className="mt-1 max-w-xs text-xs text-ink-muted">
                    {tool.description}
                  </p>
                </td>
                <td className="px-4 py-3.5">
                  <div className="flex flex-wrap gap-1.5">
                    <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ink">
                      {tool.source}
                    </span>
                    <span className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                      {tool.risk}
                    </span>
                  </div>
                  {tool.envVar && (
                    <div className="mt-1 font-mono text-[10px] text-amber-700 dark:text-amber-300">
                      env: {tool.envVar}
                    </div>
                  )}
                </td>
                <td className="px-4 py-3.5">
                  <div className="max-w-xs font-mono text-[10px] text-ink-muted">
                    {tool.schemaSummary}
                  </div>
                  <ul className="mt-1 space-y-0.5 text-[11px] text-ink-faint">
                    {tool.guardrails.slice(0, 3).map((g) => (
                      <li key={g} className="flex items-center gap-1">
                        <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <span>{g}</span>
                      </li>
                    ))}
                  </ul>
                </td>
                <td className="px-4 py-3.5 text-[11px]">
                  <div className="flex flex-wrap gap-1">
                    {tool.allowedRoles.map((r) => (
                      <span
                        key={r}
                        className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ink-muted"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                  <div className="mt-1.5 text-ink-faint">
                    Agents:{" "}
                    {tool.boundAgentIds.length > 0
                      ? tool.boundAgentIds.join(", ")
                      : "—"}
                  </div>
                </td>
                <td className="px-5 py-3.5 text-right">
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[10px] ${
                      tool.configured && tool.enabled
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    }`}
                  >
                    {tool.configured && tool.enabled
                      ? (tool.healthStatus ?? "ready")
                      : !tool.enabled
                        ? "disabled"
                        : "missing env"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
