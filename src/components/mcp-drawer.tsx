"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Loader2,
  Plug,
  RefreshCw,
  Server,
  Wrench,
  X,
} from "lucide-react";

type McpServerSummary = {
  id: string;
  label: string;
  platform: "mattermost" | "gitlab" | "github" | "notion" | "custom";
  transport: "http" | "stdio";
  enabled: boolean;
  description?: string;
  missingEnvVars: string[];
};

type McpProbeResult = {
  activeIds: string[];
  toolNames: string[];
  skipped: Array<{ id: string; reason: string }>;
  errors: Record<string, string>;
};

export function McpDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [servers, setServers] = useState<McpServerSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [probe, setProbe] = useState<McpProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadServers(withProbe = false) {
    if (withProbe) setProbing(true);
    else setLoading(true);
    setError(null);

    try {
      const url = withProbe ? "/api/mcp/servers?probe=1" : "/api/mcp/servers";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`Failed to load MCP servers (${res.status})`);
      }
      const data = (await res.json()) as {
        sourcePath: string | null;
        servers: McpServerSummary[];
        probe?: McpProbeResult;
      };
      setSourcePath(data.sourcePath);
      setServers(data.servers);
      if (data.probe) {
        setProbe(data.probe);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải danh sách MCP.");
    } finally {
      setLoading(false);
      setProbing(false);
    }
  }

  useEffect(() => {
    if (open) {
      loadServers(false);
    }
  }, [open]);

  async function handleToggle(server: McpServerSummary) {
    setTogglingId(server.id);
    setError(null);
    try {
      const res = await fetch(`/api/mcp/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !server.enabled }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Failed to toggle ${server.id}`);
      }
      const data = (await res.json()) as { server: McpServerSummary };
      setServers((prev) =>
        prev.map((item) => (item.id === server.id ? data.server : item)),
      );
      setSourcePath("mcp.servers.json");
      setProbe(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể cập nhật server.");
    } finally {
      setTogglingId(null);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#14171a]/25 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-[#dededa] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#ecece8] px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <Plug className="h-4 w-4 text-[#0f5c53]" />
              <h2 className="text-sm font-semibold text-[#14171a]">
                MCP Servers Registry
              </h2>
            </div>
            <p className="mt-0.5 text-[11px] text-[#666d74]">
              Nguồn cấu hình:{" "}
              <span className="font-mono text-[#14171a]">
                {sourcePath ?? "none"}
              </span>{" "}
              (tokens chỉ đọc từ env)
            </p>
          </div>
          <button
            id="close-mcp-btn"
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#5c636a] hover:bg-[#f0f0ec] hover:text-[#14171a]"
            aria-label="Đóng MCP Registry"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between border-b border-[#f0f0ec] bg-[#fafaf8] px-5 py-2.5">
          <span className="font-mono text-[11px] text-[#5c636a]">
            {servers.filter((s) => s.enabled).length}/{servers.length} enabled
          </span>
          <button
            id="probe-mcp-btn"
            type="button"
            onClick={() => loadServers(true)}
            disabled={probing || loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#dededa] bg-white px-2.5 py-1 text-xs font-medium text-[#14171a] transition-colors hover:bg-[#f0f0ec] disabled:opacity-50"
          >
            {probing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0f5c53]" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-[#5c636a]" />
            )}
            Kiểm tra kết nối (Probe)
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {error && (
            <div className="rounded-lg border border-[#e7c4c4] bg-[#fdf4f4] p-3 text-xs text-[#8a2b2b]">
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-[#666d74]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#0f5c53]" />
              Đang tải cấu hình MCP…
            </div>
          ) : servers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#dededa] p-8 text-center text-xs text-[#666d74]">
              Chưa có MCP server nào trong cấu hình.
            </div>
          ) : (
            servers.map((server) => {
              const isBusy = togglingId === server.id;
              const isActiveInProbe = probe?.activeIds.includes(server.id);
              const skipInfo = probe?.skipped.find((s) => s.id === server.id);

              return (
                <div
                  key={server.id}
                  className={`rounded-xl border p-4 transition-colors ${
                    server.enabled
                      ? "border-[#0f5c53]/35 bg-[#f4faf8]"
                      : "border-[#ecece8] bg-[#fafaf8]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Server className="h-3.5 w-3.5 shrink-0 text-[#5c636a]" />
                        <span className="truncate text-xs font-semibold text-[#14171a]">
                          {server.label}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        <span className="rounded border border-[#e4e4e0] bg-white px-1.5 py-0.5 text-[#4a5056]">
                          {server.id}
                        </span>
                        <span className="rounded bg-[#eaeae6] px-1.5 py-0.5 uppercase text-[#4a5056]">
                          {server.platform}
                        </span>
                        <span className="rounded bg-[#eaeae6] px-1.5 py-0.5 uppercase text-[#4a5056]">
                          {server.transport}
                        </span>
                        {isActiveInProbe && (
                          <span className="rounded bg-[#e6f2ef] px-1.5 py-0.5 font-medium text-[#0f5c53]">
                            ACTIVE
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      id={`toggle-mcp-${server.id}`}
                      type="button"
                      role="switch"
                      aria-checked={server.enabled}
                      disabled={isBusy}
                      onClick={() => handleToggle(server)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
                        server.enabled ? "bg-[#0f5c53]" : "bg-[#cfd3d7]"
                      }`}
                      title={server.enabled ? "Tắt server" : "Bật server"}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                          server.enabled ? "translate-x-4.5" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>

                  {server.description && (
                    <p className="mt-2 text-xs leading-relaxed text-[#5c636a]">
                      {server.description}
                    </p>
                  )}

                  {server.missingEnvVars.length > 0 && (
                    <div className="mt-2.5 flex items-start gap-1.5 rounded-md bg-[#fbf4e4] px-2.5 py-1.5 text-[11px] text-[#7a5c1d]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        Thiếu biến môi trường:{" "}
                        <span className="font-mono font-medium">
                          {server.missingEnvVars.join(", ")}
                        </span>
                      </span>
                    </div>
                  )}

                  {skipInfo && skipInfo.reason !== "disabled" && (
                    <p className="mt-1.5 font-mono text-[10px] text-[#7a5c1d]">
                      skipped: {skipInfo.reason}
                    </p>
                  )}
                </div>
              );
            })
          )}

          {probe && (
            <div className="rounded-xl border border-[#dededa] bg-white p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#14171a]">
                <Wrench className="h-3.5 w-3.5 text-[#0f5c53]" />
                Kết quả Probe ({probe.toolNames.length} tools)
              </div>
              {probe.toolNames.length === 0 ? (
                <p className="mt-2 text-xs text-[#666d74]">
                  Chưa phát hiện tool MCP nào (các server đang tắt hoặc thiếu biến môi trường).
                </p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {probe.toolNames.map((name) => (
                    <span
                      key={name}
                      className="rounded border border-[#dce8e5] bg-[#f4faf8] px-2 py-0.5 font-mono text-[10px] text-[#0f5c53]"
                    >
                      {name}
                    </span>
                  ))}
                </div>
              )}
              {Object.keys(probe.errors).length > 0 && (
                <div className="mt-2.5 space-y-1 text-[11px] text-[#8a2b2b]">
                  {Object.entries(probe.errors).map(([k, msg]) => (
                    <p key={k}>
                      • <span className="font-mono">{k}</span>: {msg}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
