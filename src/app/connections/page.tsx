"use client";

import { useState, useEffect, type ChangeEvent } from "react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { ChannelSetupPanel } from "./components/channel-setup-panel";
import { ConnectionsHeader } from "./components/connections-header";
import { McpSetupDrawer } from "./components/mcp-setup-drawer";
import { McpToolsDrawer } from "./components/mcp-tools-drawer";
import { PlatformCatalog } from "./components/platform-catalog";
import {
  PlatformFilterTabs,
  type PlatformFilter,
} from "./components/platform-filter-tabs";
import { ServersTable } from "./components/servers-table";
import {
  type McpPlatformTemplate,
  type McpServerSummary,
  type ProbeInfo,
} from "./types";

export default function ConnectionsPage() {
  const { t } = useI18n();
  const [servers, setServers] = useState<McpServerSummary[]>([]);
  const [catalog, setCatalog] = useState<McpPlatformTemplate[]>([]);
  const [filter, setFilter] = useState<PlatformFilter>("all");
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeInfo | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [setupOpen, setSetupOpen] = useState<{
    mode: "create" | "edit";
    template?: McpPlatformTemplate | null;
    server?: McpServerSummary | null;
  } | null>(null);
  const [toolsServerId, setToolsServerId] = useState<string | null>(null);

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
          catalog?: McpPlatformTemplate[];
          probe?: ProbeInfo;
        };
        setServers(data.servers);
        if (data.catalog) setCatalog(data.catalog);
        if (data.probe) setProbe(data.probe);
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setNotice({ kind: "err", text: err.error ?? "Không thể tải kết nối MCP." });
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
            catalog?: McpPlatformTemplate[];
            probe?: ProbeInfo;
          };
          if (!cancelled) {
            setServers(data.servers);
            if (data.catalog) setCatalog(data.catalog);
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
    setNotice(null);
    try {
      const res = await fetch(`/api/mcp/servers/${encodeURIComponent(server.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !server.enabled }),
      });
      if (res.ok) {
        const data = (await res.json()) as { server: McpServerSummary };
        setServers((prev) =>
          prev.map((s) => (s.id === server.id ? data.server : s)),
        );
      } else {
        const err = (await res.json()) as { error?: string };
        setNotice({ kind: "err", text: err.error ?? "Không thể cập nhật trạng thái." });
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(server: McpServerSummary) {
    if (!window.confirm(`Xóa kết nối MCP "${server.label}" (${server.id})?`)) return;
    setBusyId(server.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/mcp/servers/${encodeURIComponent(server.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setServers((prev) => prev.filter((s) => s.id !== server.id));
        if (toolsServerId === server.id) setToolsServerId(null);
        setNotice({ kind: "ok", text: `Đã xóa "${server.label}".` });
      } else {
        const err = (await res.json()) as { error?: string };
        setNotice({ kind: "err", text: err.error ?? "Không thể xóa kết nối." });
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleExport() {
    setNotice(null);
    const res = await fetch("/api/mcp/servers?export=1", { cache: "no-store" });
    if (!res.ok) {
      setNotice({ kind: "err", text: "Không thể export cấu hình." });
      return;
    }
    const text = JSON.stringify(await res.json(), null, 2);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "mcp.servers.redacted.json";
    a.click();
    URL.revokeObjectURL(url);
    setNotice({ kind: "ok", text: "Đã export cấu hình (đã che secret bằng __REDACTED__)." });
  }

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setNotice(null);
    try {
      const raw = JSON.parse(await file.text()) as unknown;
      const res = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import", config: raw, merge: true }),
      });
      const data = (await res.json()) as {
        importedCount?: number;
        servers?: McpServerSummary[];
        error?: string;
      };
      if (!res.ok || !data.servers) {
        setNotice({ kind: "err", text: data.error ?? "Import thất bại." });
        return;
      }
      setServers(data.servers);
      setNotice({
        kind: "ok",
        text: `Đã import ${data.importedCount ?? 0} server (secret cũ được giữ nguyên với __REDACTED__).`,
      });
    } catch {
      setNotice({ kind: "err", text: "File JSON không hợp lệ." });
    }
  }

  const filtered =
    filter === "all" ? servers : servers.filter((s) => s.platform === filter);

  const toolsServer = toolsServerId
    ? (servers.find((s) => s.id === toolsServerId) ?? null)
    : null;

  const toolsForDrawer = toolsServer
    ? (probe?.tools ?? []).filter((tool) => tool.serverId === toolsServer.id)
    : [];

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl px-[max(16px,env(safe-area-inset-left,0px))] py-8 sm:px-8">
        <ConnectionsHeader
          probing={probing}
          onImportFile={handleImportFile}
          onExport={handleExport}
          onProbe={() => load(true)}
          onCreate={() => setSetupOpen({ mode: "create", template: null })}
        />

        {notice && (
          <div
            className={`mt-4 rounded-md border px-3 py-2 text-xs ${
              notice.kind === "ok"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
            }`}
          >
            {notice.text}
          </div>
        )}

        <div className="mt-5">
          <ChannelSetupPanel />
        </div>

        <PlatformFilterTabs filter={filter} onChange={setFilter} />

        <ServersTable
          loading={loading}
          servers={filtered}
          probe={probe}
          busyId={busyId}
          onToggle={handleToggle}
          onOpenTools={(s) => setToolsServerId(s.id)}
          onEdit={(s) => setSetupOpen({ mode: "edit", server: s, template: null })}
          onDelete={handleDelete}
        />

        {probe && (
          <p className="mt-3 font-mono text-xs tabular-nums text-ink-subtle">
            {t.connections.probeSummary(
              probe.activeIds.length,
              probe.toolNames.length,
            )}
          </p>
        )}

        {/* Static Platform Catalog */}
        <PlatformCatalog
          catalog={catalog}
          onPick={(tpl) => setSetupOpen({ mode: "create", template: tpl })}
        />
      </div>

      {setupOpen && (
        <McpSetupDrawer
          mode={setupOpen.mode}
          initialTemplate={setupOpen.template}
          initialServer={setupOpen.server}
          onClose={() => setSetupOpen(null)}
          onSaved={(saved) => {
            setServers((prev) => {
              const exists = prev.some((s) => s.id === saved.id);
              return exists
                ? prev.map((s) => (s.id === saved.id ? saved : s))
                : [...prev, saved];
            });
            setSetupOpen(null);
            setNotice({
              kind: "ok",
              text:
                setupOpen.mode === "create"
                  ? `Đã thêm kết nối "${saved.label}".`
                  : `Đã cập nhật kết nối "${saved.label}".`,
            });
          }}
        />
      )}

      {toolsServer && (
        <McpToolsDrawer
          server={toolsServer}
          discoveredTools={toolsForDrawer}
          onClose={() => setToolsServerId(null)}
          onServerUpdated={(updated) => {
            setServers((prev) =>
              prev.map((s) => (s.id === updated.id ? updated : s)),
            );
          }}
        />
      )}
    </WorkspaceShell>
  );
}
