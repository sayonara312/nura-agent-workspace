"use client";

import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";

type McpServerSummary = {
  id: string;
  label: string;
  platform: "mattermost" | "gitlab" | "github" | "notion" | "custom";
  transport: "http" | "stdio";
  enabled: boolean;
  missingEnvVars: string[];
};

type ProbeInfo = {
  activeIds: string[];
  toolNames: string[];
  errors: Record<string, string>;
};

export default function ConnectionsPage() {
  const { t } = useI18n();
  const [servers, setServers] = useState<McpServerSummary[]>([]);
  const [filter, setFilter] = useState<"all" | "mattermost" | "gitlab">("all");
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeInfo | null>(null);

  async function load(withProbe = false) {
    if (withProbe) setProbing(true);
    else setLoading(true);
    try {
      const res = await fetch(
        withProbe ? "/api/mcp/servers?probe=1" : "/api/mcp/servers",
        { cache: "no-store" },
      );
      if (res.ok) {
        const data = (await res.json()) as {
          servers: McpServerSummary[];
          probe?: ProbeInfo;
        };
        setServers(data.servers);
        if (data.probe) setProbe(data.probe);
      }
    } finally {
      setLoading(false);
      setProbing(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/mcp/servers", { cache: "no-store" });
        if (res.ok && !cancelled) {
          const data = (await res.json()) as {
            servers: McpServerSummary[];
            probe?: ProbeInfo;
          };
          if (!cancelled) {
            setServers(data.servers);
            if (data.probe) setProbe(data.probe);
          }
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          setProbing(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleToggle(server: McpServerSummary) {
    setBusyId(server.id);
    try {
      const res = await fetch(`/api/mcp/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !server.enabled }),
      });
      if (res.ok) {
        const data = (await res.json()) as { server: McpServerSummary };
        setServers((prev) =>
          prev.map((s) => (s.id === server.id ? data.server : s)),
        );
      }
    } finally {
      setBusyId(null);
    }
  }

  const filtered =
    filter === "all" ? servers : servers.filter((s) => s.platform === filter);

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.connections.title}
          </h1>
          <button
            type="button"
            onClick={() => load(true)}
            disabled={probing}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar disabled:opacity-50"
          >
            {probing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-ink-subtle" />
            )}
            {t.connections.probe}
          </button>
        </div>

        <div className="mt-5 inline-flex rounded-md border border-line bg-surface p-0.5">
          {(["all", "mattermost", "gitlab"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded px-3 py-1 text-xs font-medium capitalize transition-colors ${
                filter === tab
                  ? "bg-surface-sidebar text-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {tab === "all" ? t.connections.tabAll : tab}
            </button>
          ))}
        </div>

        <div className="mt-4 overflow-hidden rounded-lg border border-line bg-surface">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3">{t.connections.colName}</th>
                <th className="px-5 py-3">{t.connections.colType}</th>
                <th className="px-5 py-3">{t.connections.colTransport}</th>
                <th className="px-5 py-3">{t.common.status}</th>
                <th className="px-5 py-3 text-right">{t.common.enabled}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-xs text-ink-faint">
                    {t.common.loading}
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-xs text-ink-faint">
                    {t.connections.empty}
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const ready = s.missingEnvVars.length === 0;
                  const online = probe?.activeIds.includes(s.id);
                  return (
                    <tr key={s.id} className="hover:bg-surface-subtle">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-ink">{s.label}</div>
                        <div className="font-mono text-[11px] text-ink-faint">{s.id}</div>
                      </td>
                      <td className="px-5 py-3.5 capitalize text-ink-muted">
                        {s.platform}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs uppercase text-ink-subtle">
                        {s.transport}
                      </td>
                      <td className="px-5 py-3.5">
                        <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              online
                                ? "bg-[#10b981]"
                                : ready
                                  ? "bg-[#9ca3af]"
                                  : "bg-[#d97706]"
                            }`}
                          />
                          {online
                            ? t.connections.online
                            : ready
                              ? t.connections.offline
                              : t.connections.missingEnv(s.missingEnvVars.length)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={s.enabled}
                          disabled={busyId === s.id}
                          onClick={() => handleToggle(s)}
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors disabled:opacity-50 ${
                            s.enabled ? "bg-accent" : "bg-switch-off"
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                              s.enabled ? "translate-x-4.5" : "translate-x-1"
                            }`}
                          />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {probe && (
          <p className="mt-3 font-mono text-xs text-ink-subtle">
            {t.connections.probeSummary(
              probe.activeIds.length,
              probe.toolNames.length,
            )}
          </p>
        )}
      </div>
    </WorkspaceShell>
  );
}
