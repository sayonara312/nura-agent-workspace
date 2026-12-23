"use client";

import { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  PlugZap,
  Plus,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  ALL_MCP_PLATFORMS,
  type McpPlatform,
  type McpPlatformTemplate,
  type McpServerSummary,
  type McpToolRisk,
} from "../types";
import { PlatformLogo } from "./platform-logo";

type KvRow = { key: string; value: string };

type DraftProbeResult = {
  ok: boolean;
  latencyMs: number;
  missingEnvVars: string[];
  tools: Array<{ name: string; description: string; risk: McpToolRisk }>;
  error?: string;
};

interface McpSetupDrawerProps {
  mode: "create" | "edit";
  initialTemplate?: McpPlatformTemplate | null;
  initialServer?: McpServerSummary | null;
  onClose: () => void;
  onSaved: (server: McpServerSummary) => void;
}

const REDACTED = "__REDACTED__";

function buildInitialHeaders(
  mode: "create" | "edit",
  template?: McpPlatformTemplate | null,
  server?: McpServerSummary | null,
): KvRow[] {
  if (mode === "edit" && server?.headerKeys?.length) {
    return server.headerKeys.map((k) => ({ key: k, value: REDACTED }));
  }
  if (template && template.transport === "http") {
    const rows = template.envFields
      .filter((f) => f.target === "header" && f.headerName)
      .map((f) => ({
        key: f.headerName!,
        value: `${f.headerPrefix ?? ""}${f.placeholder}`,
      }));
    if (rows.length > 0) return rows;
  }
  return [];
}

function buildInitialEnv(
  mode: "create" | "edit",
  template?: McpPlatformTemplate | null,
  server?: McpServerSummary | null,
): KvRow[] {
  if (mode === "edit" && server?.envKeys?.length) {
    return server.envKeys.map((k) => ({ key: k, value: REDACTED }));
  }
  if (template && template.transport === "stdio") {
    return template.envFields
      .filter((f) => f.target === "env")
      .map((f) => ({ key: f.key, value: f.placeholder }));
  }
  return [];
}

function rowsToRecord(rows: KvRow[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (!k) continue;
    out[k] = row.value.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function riskBadgeClass(risk: McpToolRisk): string {
  if (risk === "delete") {
    return "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400";
  }
  if (risk === "write") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400";
  }
  return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
}

export function McpSetupDrawer({
  mode,
  initialTemplate,
  initialServer,
  onClose,
  onSaved,
}: McpSetupDrawerProps) {
  const [serverId, setServerId] = useState(
    mode === "edit"
      ? (initialServer?.id ?? "")
      : (initialTemplate?.defaultServerId ?? ""),
  );
  const [label, setLabel] = useState(
    mode === "edit"
      ? (initialServer?.label ?? "")
      : (initialTemplate?.label ?? ""),
  );
  const [platform, setPlatform] = useState<McpPlatform>(
    mode === "edit"
      ? (initialServer?.platform ?? "custom")
      : (initialTemplate?.platform ?? "custom"),
  );
  const [description, setDescription] = useState(
    mode === "edit"
      ? (initialServer?.description ?? "")
      : (initialTemplate?.shortDesc ?? ""),
  );
  const [transport, setTransport] = useState<"http" | "stdio">(
    mode === "edit"
      ? (initialServer?.transport ?? "http")
      : (initialTemplate?.transport ?? "http"),
  );
  const [enabled, setEnabled] = useState(
    mode === "edit" ? (initialServer?.enabled ?? true) : true,
  );
  const [url, setUrl] = useState(
    mode === "edit"
      ? (initialServer?.url ?? "")
      : (initialTemplate?.defaultUrl ?? ""),
  );
  const [command, setCommand] = useState(
    mode === "edit"
      ? (initialServer?.command ?? "npx")
      : (initialTemplate?.defaultCommand ?? "npx"),
  );
  const [argsText, setArgsText] = useState(
    mode === "edit"
      ? (initialServer?.args ?? []).join(" ")
      : (initialTemplate?.defaultArgs ?? []).join(" "),
  );
  const [headers, setHeaders] = useState<KvRow[]>(() =>
    buildInitialHeaders(mode, initialTemplate, initialServer),
  );
  const [envRows, setEnvRows] = useState<KvRow[]>(() =>
    buildInitialEnv(mode, initialTemplate, initialServer),
  );
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probeResult, setProbeResult] = useState<DraftProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  function buildPayloadServer() {
    const common = {
      label: label.trim(),
      platform,
      enabled,
      ...(description.trim() ? { description: description.trim() } : {}),
    };
    if (transport === "http") {
      // On edit, omitted `headers` means "keep them", so send {} once all rows are removed.
      const rec = rowsToRecord(headers) ?? (mode === "edit" ? {} : undefined);
      return {
        ...common,
        transport: "http" as const,
        url: url.trim(),
        ...(rec ? { headers: rec } : {}),
      };
    }
    const parsedArgs = argsText
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const rec = rowsToRecord(envRows);
    return {
      ...common,
      transport: "stdio" as const,
      command: command.trim(),
      args: parsedArgs,
      ...(rec ? { env: rec } : {}),
    };
  }

  async function handleTestConnection() {
    setError(null);
    setProbeResult(null);
    setTesting(true);
    try {
      const res = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "probe_draft",
          id: serverId.trim() || "draft_probe",
          server: buildPayloadServer(),
        }),
      });
      const data = (await res.json()) as {
        probe?: DraftProbeResult;
        error?: string;
      };
      if (!res.ok || !data.probe) {
        setError(data.error ?? "Failed to probe connection");
        return;
      }
      setProbeResult(data.probe);
    } catch {
      setError("Network error while testing connection");
    } finally {
      setTesting(false);
    }
  }

  async function handleSave() {
    setError(null);
    const cleanId = serverId.trim();
    if (!cleanId || !/^[a-z0-9_]+$/i.test(cleanId)) {
      setError("Server ID chỉ được chứa chữ, số và dấu gạch dưới (_).");
      return;
    }
    if (!label.trim()) {
      setError("Vui lòng nhập tên hiển thị.");
      return;
    }
    if (transport === "http" && !url.trim()) {
      setError("Vui lòng nhập HTTP MCP URL.");
      return;
    }
    if (transport === "stdio" && !command.trim()) {
      setError("Vui lòng nhập command để chạy STDIO MCP.");
      return;
    }

    setSaving(true);
    try {
      const serverPayload = buildPayloadServer();
      const res =
        mode === "create"
          ? await fetch("/api/mcp/servers", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "create",
                id: cleanId,
                server: serverPayload,
              }),
            })
          : await fetch(`/api/mcp/servers/${encodeURIComponent(cleanId)}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "update",
                ...serverPayload,
              }),
            });

      const data = (await res.json()) as {
        server?: McpServerSummary;
        error?: string;
      };
      if (!res.ok || !data.server) {
        setError(data.error ?? "Không thể lưu cấu hình MCP server.");
        return;
      }
      onSaved(data.server);
    } catch {
      setError("Lỗi mạng khi lưu cấu hình MCP server.");
    } finally {
      setSaving(false);
    }
  }

  const activeRows = transport === "http" ? headers : envRows;
  const setActiveRows = transport === "http" ? setHeaders : setEnvRows;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-xl flex-col border-l border-line bg-surface shadow-xl">
        <div className="flex items-start justify-between border-b border-line px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <PlatformLogo platform={platform} size="lg" />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-ink">
                {mode === "create" ? "Thêm kết nối MCP" : `Chỉnh sửa: ${initialServer?.label}`}
              </h2>
              <p className="mt-0.5 text-xs text-ink-faint">
                Dùng cú pháp <code className="font-mono">{"${ENV_VAR}"}</code> để tham chiếu biến môi trường an toàn.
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

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {initialTemplate?.docsUrl && (
            <a
              href={initialTemplate.docsUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-ink-muted hover:text-ink"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Tài liệu thiết lập {initialTemplate.label}
            </a>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Server ID
              </label>
              <input
                value={serverId}
                disabled={mode === "edit"}
                onChange={(e) => setServerId(e.target.value)}
                placeholder="mattermost_prod"
                className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none disabled:opacity-60"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Nền tảng
              </label>
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as McpPlatform)}
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs capitalize text-ink focus:border-accent focus:outline-none"
              >
                {ALL_MCP_PLATFORMS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">
              Tên hiển thị
            </label>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Mattermost Production"
              className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">
              Mô tả (tùy chọn)
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Channels, threads & incident digests"
              className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-ink-muted">
              Transport
            </label>
            <div className="inline-flex rounded-md border border-line bg-surface-subtle p-0.5">
              {(["http", "stdio"] as const).map((tMode) => (
                <button
                  key={tMode}
                  type="button"
                  onClick={() => setTransport(tMode)}
                  className={`rounded px-3 py-1.5 text-xs font-medium uppercase transition-colors ${
                    transport === tMode
                      ? "bg-surface text-ink shadow-xs"
                      : "text-ink-faint hover:text-ink"
                  }`}
                >
                  {tMode}
                </button>
              ))}
            </div>
          </div>

          {transport === "http" ? (
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Endpoint URL (http/https)
              </label>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://your-mcp.company.com/mcp"
                className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-muted">
                  Command
                </label>
                <input
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx"
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-ink-muted">
                  Args (phân cách bằng dấu cách)
                </label>
                <input
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder="-y @modelcontextprotocol/server-github"
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-xs font-medium text-ink-muted">
                {transport === "http" ? "Headers" : "Biến môi trường (Env)"}
              </label>
              <button
                type="button"
                onClick={() => setActiveRows((prev) => [...prev, { key: "", value: "" }])}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-ink-muted hover:bg-surface-sidebar hover:text-ink"
              >
                <Plus className="h-3 w-3" />
                Thêm dòng
              </button>
            </div>

            {initialTemplate && initialTemplate.envFields.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {initialTemplate.envFields.map((field) => (
                  <span
                    key={field.key}
                    className="rounded border border-line bg-surface-subtle px-2 py-0.5 font-mono text-[10px] text-ink-subtle"
                  >
                    {field.key}
                    {field.required ? "*" : ""}
                  </span>
                ))}
              </div>
            )}

            <div className="space-y-2">
              {activeRows.length === 0 ? (
                <p className="text-[11px] text-ink-faint">Chưa có mục nào.</p>
              ) : (
                activeRows.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      value={row.key}
                      onChange={(e) =>
                        setActiveRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, key: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder={transport === "http" ? "Authorization" : "API_KEY"}
                      className="w-2/5 rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                    />
                    <input
                      value={row.value}
                      onChange={(e) =>
                        setActiveRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, value: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder={
                        row.value === REDACTED
                          ? "Giữ nguyên secret cũ"
                          : transport === "http"
                            ? "Bearer ${TOKEN}"
                            : "${API_KEY}"
                      }
                      className="flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      aria-label="Xóa dòng"
                      onClick={() =>
                        setActiveRows((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="rounded p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-red-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
            {mode === "edit" && (
              <p className="mt-1.5 text-[11px] text-ink-faint">
                Giữ nguyên giá trị <code className="font-mono">{REDACTED}</code> để không ghi đè secret hiện tại.
              </p>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs text-ink-muted">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="rounded border-line accent-accent"
            />
            Kích hoạt kết nối ngay sau khi lưu
          </label>

          {error && (
            <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}

          {probeResult && (
            <div
              className={`rounded-md border px-3 py-2.5 text-xs ${
                probeResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-medium">
                <span className="inline-flex items-center gap-1.5">
                  {probeResult.ok ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  {probeResult.ok
                    ? `Kết nối thành công (${probeResult.tools.length} tools)`
                    : "Kết nối thất bại"}
                </span>
                <span className="font-mono text-[11px] tabular-nums opacity-80">
                  {probeResult.latencyMs}ms
                </span>
              </div>
              {probeResult.error && (
                <p className="mt-1 font-mono text-[11px]">{probeResult.error}</p>
              )}
              {probeResult.missingEnvVars.length > 0 && (
                <p className="mt-1 font-mono text-[11px]">
                  Thiếu env: {probeResult.missingEnvVars.join(", ")}
                </p>
              )}
              {probeResult.tools.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {probeResult.tools.slice(0, 12).map((t) => (
                    <span
                      key={t.name}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${riskBadgeClass(t.risk)}`}
                    >
                      {t.name}
                    </span>
                  ))}
                  {probeResult.tools.length > 12 && (
                    <span className="text-[10px] opacity-80">
                      +{probeResult.tools.length - 12} tools nữa
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-line px-6 py-4">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testing || saving}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-sidebar disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            ) : (
              <PlugZap className="h-3.5 w-3.5 text-ink-subtle" />
            )}
            Test kết nối
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-muted hover:bg-surface-sidebar"
            >
              Hủy
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-4 py-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Lưu
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
