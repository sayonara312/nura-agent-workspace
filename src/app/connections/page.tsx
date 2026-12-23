"use client";

import { useRef, useState, useEffect, type ChangeEvent } from "react";
import {
  Download,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Wrench,
} from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { McpSetupDrawer } from "./components/mcp-setup-drawer";
import { McpToolsDrawer } from "./components/mcp-tools-drawer";
import { PlatformLogo } from "./components/platform-logo";
import {
  ALL_MCP_PLATFORMS,
  type McpPlatform,
  type McpPlatformTemplate,
  type McpServerSummary,
  type ProbeInfo,
} from "./types";

function healthDotClass(server: McpServerSummary, online?: boolean): string {
  if (server.health.status === "healthy" || online) return "bg-emerald-500";
  if (server.health.status === "unhealthy") return "bg-red-500";
  if (server.health.status === "degraded" || server.missingEnvVars.length > 0) {
    return "bg-amber-500";
  }
  return "bg-zinc-400";
}

export default function ConnectionsPage() {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [servers, setServers] = useState<McpServerSummary[]>([]);
  const [catalog, setCatalog] = useState<McpPlatformTemplate[]>([]);
  const [filter, setFilter] = useState<"all" | McpPlatform>("all");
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
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-ink">
              {t.connections.title}
            </h1>
            <p className="mt-0.5 text-xs text-ink-faint">
              Quản lý MCP Gateway thật, policy từng tool và Tool Playground.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={handleImportFile}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar"
            >
              <Upload className="h-3.5 w-3.5 text-ink-subtle" />
              Import
            </button>
            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar"
            >
              <Download className="h-3.5 w-3.5 text-ink-subtle" />
              Export
            </button>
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
            <button
              type="button"
              onClick={() => setSetupOpen({ mode: "create", template: null })}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              Thêm kết nối
            </button>
          </div>
        </div>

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

        <div className="mt-5 flex flex-wrap gap-1 rounded-md border border-line bg-surface p-1">
          {(["all", ...ALL_MCP_PLATFORMS] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                filter === tab
                  ? "bg-surface-sidebar text-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {tab === "all" ? t.connections.tabAll : tab}
            </button>
          ))}
        </div>

        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[680px] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3">{t.connections.colName}</th>
                <th className="px-4 py-3">{t.connections.colType}</th>
                <th className="px-4 py-3">{t.connections.colTransport}</th>
                <th className="px-4 py-3">{t.common.status}</th>
                <th className="px-4 py-3">Latency</th>
                <th className="px-4 py-3 text-right">{t.common.enabled}</th>
                <th className="px-5 py-3 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-xs text-ink-faint">
                    {t.common.loading}
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-xs text-ink-faint">
                    {t.connections.empty}
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const ready = s.missingEnvVars.length === 0;
                  const online = probe?.activeIds.includes(s.id);
                  const toolCount =
                    probe?.tools.filter((tool) => tool.serverId === s.id).length ?? 0;

                  return (
                    <tr key={s.id} className="hover:bg-surface-subtle">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <PlatformLogo platform={s.platform} size="sm" />
                          <div className="min-w-0">
                            <div className="font-medium text-ink">{s.label}</div>
                            <div className="font-mono text-[11px] text-ink-faint">{s.id}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 capitalize text-ink-muted">
                        {s.platform}
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs uppercase text-ink-subtle">
                        {s.transport}
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
                          <span
                            className={`h-2 w-2 rounded-full ${healthDotClass(s, online)}`}
                          />
                          {s.health.status !== "unknown"
                            ? s.health.status
                            : online
                              ? t.connections.online
                              : ready
                                ? t.connections.offline
                                : t.connections.missingEnv(s.missingEnvVars.length)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs tabular-nums text-ink-subtle">
                        {s.health.lastLatencyMs !== null
                          ? `${s.health.lastLatencyMs}ms`
                          : "—"}
                      </td>
                      <td className="px-4 py-3.5 text-right">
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
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setToolsServerId(s.id)}
                            title="Tools & Playground"
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-ink-muted hover:bg-surface-sidebar hover:text-ink"
                          >
                            <Wrench className="h-3.5 w-3.5" />
                            <span className="tabular-nums">{toolCount}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSetupOpen({ mode: "edit", server: s, template: null })
                            }
                            aria-label={`Sửa ${s.label}`}
                            className="rounded p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busyId === s.id}
                            onClick={() => handleDelete(s)}
                            aria-label={`Xóa ${s.label}`}
                            className="rounded p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-red-500 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {probe && (
          <p className="mt-3 font-mono text-xs tabular-nums text-ink-subtle">
            {t.connections.probeSummary(
              probe.activeIds.length,
              probe.toolNames.length,
            )}
          </p>
        )}

        {/* Static Platform Catalog */}
        <section className="mt-10">
          <div className="mb-3">
            <h2 className="text-sm font-semibold text-ink">
              Thư viện nền tảng phổ biến
            </h2>
            <p className="mt-0.5 text-xs text-ink-faint">
              Chọn template mẫu để điền sẵn cấu hình. Các mẫu này chỉ tạo kết nối thật sau khi bạn lưu.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {catalog.map((tpl) => (
              <button
                key={tpl.templateId}
                type="button"
                onClick={() => setSetupOpen({ mode: "create", template: tpl })}
                className="flex min-w-0 flex-col items-start rounded-lg border border-line bg-surface p-4 text-left transition-colors hover:border-accent/60 hover:bg-surface-subtle"
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <PlatformLogo platform={tpl.platform} size="md" />
                    <span className="truncate text-sm font-medium text-ink">
                      {tpl.label}
                    </span>
                  </div>
                  <span className="shrink-0 rounded border border-line bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] uppercase text-ink-subtle">
                    {tpl.transport}
                  </span>
                </div>
                <p className="mt-1.5 line-clamp-2 text-xs text-ink-faint">
                  {tpl.shortDesc}
                </p>
                <span className="mt-3 inline-flex items-center gap-1 text-[11px] font-medium text-accent">
                  <Plus className="h-3 w-3" />
                  Thiết lập ngay
                </span>
              </button>
            ))}
          </div>
        </section>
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
