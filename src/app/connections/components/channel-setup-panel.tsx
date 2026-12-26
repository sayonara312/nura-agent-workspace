"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  Loader2,
  MessageSquare,
  Play,
  PlugZap,
  Settings2,
  Square,
} from "lucide-react";
import { PlatformLogo } from "./platform-logo";

type ChannelConnection = {
  id: string;
  platform: string;
  enabled: boolean;
  mode: "websocket" | "webhook" | "hybrid";
  defaultRole: "viewer" | "product" | "infra";
  agentId?: string;
  replyMode?: "direct_agent" | "deep_research";
};

type ListenerSnapshot = {
  connectionId: string;
  platform: "mattermost";
  status: "idle" | "starting" | "healthy" | "degraded" | "stopped" | "error";
  running: boolean;
  botUsername: string | null;
  agentId: string | null;
  replyMode: "direct_agent" | "deep_research";
  reconnectAttempts: number;
  lastEventAt: string | null;
  lastError: string | null;
  startedAt: string | null;
};

type AgentOption = {
  id: string;
  name: string;
  modelRole: string;
};

type McpSource = {
  id: string;
  label: string;
  hasUrl: boolean;
  hasToken: boolean;
};

type ChannelSummary = {
  source: "file" | "legacy_env" | "empty" | "malformed";
  warnings: string[];
  connections: ChannelConnection[];
  listeners: ListenerSnapshot[];
  agents: AgentOption[];
  webhookPath: string;
  envStatus: {
    MATTERMOST_URL: boolean;
    MATTERMOST_BOT_TOKEN: boolean;
    MATTERMOST_WEBHOOK_TOKENS: boolean;
  };
  mattermostUrlPreview: string;
  mcpSources: McpSource[];
};

const WORKER_COMMAND = "npm run worker:channels";

const STATUS_BADGE: Record<ListenerSnapshot["status"], { label: string; cls: string }> = {
  healthy: {
    label: "Đang chạy",
    cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  },
  starting: {
    label: "Đang kết nối",
    cls: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400",
  },
  degraded: {
    label: "Kết nối yếu",
    cls: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  },
  error: {
    label: "Lỗi kết nối",
    cls: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300",
  },
  idle: {
    label: "Chờ",
    cls: "border-line bg-surface-subtle text-ink-faint",
  },
  stopped: {
    label: "Đã dừng",
    cls: "border-line bg-surface-subtle text-ink-faint",
  },
};

export function ChannelSetupPanel() {
  const [summary, setSummary] = useState<ChannelSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);

  const [connId, setConnId] = useState("mattermost_default");
  const [mode, setMode] = useState<"websocket" | "webhook" | "hybrid">("websocket");
  const [defaultRole, setDefaultRole] = useState<"viewer" | "product" | "infra">("viewer");
  const [agentId, setAgentId] = useState("mattermost-assistant");
  const [replyMode, setReplyMode] = useState<"direct_agent" | "deep_research">(
    "direct_agent",
  );
  const [enabled, setEnabled] = useState(true);
  const [reuseMcpId, setReuseMcpId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [botToken, setBotToken] = useState("");
  const [webhookTokens, setWebhookTokens] = useState("");

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [togglingListener, setTogglingListener] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );

  const applySummary = useCallback((data: ChannelSummary) => {
    setSummary(data);
    const mm = data.connections.find((c) => c.platform === "mattermost");
    if (mm) {
      setConnId(mm.id);
      setMode(mm.mode);
      setDefaultRole(mm.defaultRole);
      setEnabled(mm.enabled);
      if (mm.agentId) setAgentId(mm.agentId);
      if (mm.replyMode) setReplyMode(mm.replyMode);
    } else if (data.agents.some((a) => a.id === "mattermost-assistant")) {
      setAgentId("mattermost-assistant");
    } else if (data.agents[0]) {
      setAgentId((prev) => prev || data.agents[0].id);
    }
    if (data.mattermostUrlPreview) {
      setBaseUrl((prev) => prev || data.mattermostUrlPreview);
    }
    const firstReadyMcp = data.mcpSources.find((s) => s.hasUrl && s.hasToken);
    if (firstReadyMcp && !data.envStatus.MATTERMOST_BOT_TOKEN) {
      setReuseMcpId((prev) => prev || firstReadyMcp.id);
    }
  }, []);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/integrations/channels", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as ChannelSummary;
    setSummary(data);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/integrations/channels", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as ChannelSummary;
        if (!cancelled) applySummary(data);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applySummary]);

  const activeListener = summary?.listeners.find((l) => l.connectionId === connId)
    ?? summary?.listeners[0]
    ?? null;

  // Poll live status while listener is active
  useEffect(() => {
    if (!activeListener?.running) return;
    const timer = setInterval(() => {
      void refresh();
    }, 5_000);
    return () => clearInterval(timer);
  }, [activeListener?.running, refresh]);

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      // Clipboard blocked in non-secure context.
    }
  }

  async function handleListenerToggle() {
    setTogglingListener(true);
    setFeedback(null);
    const nextAction = activeListener?.running ? "stop_listener" : "start_listener";
    try {
      const res = await fetch("/api/integrations/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: nextAction,
          id: connId.trim() || "mattermost_default",
        }),
      });
      const data = (await res.json()) as ChannelSummary & {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setFeedback({
          kind: "err",
          text:
            data.error ??
            (nextAction === "start_listener"
              ? "Không thể bật listener."
              : "Không thể dừng listener."),
        });
        return;
      }
      applySummary(data);
      setFeedback({
        kind: "ok",
        text:
          nextAction === "start_listener"
            ? "Đã bật listener WebSocket trong tiến trình server."
            : "Đã dừng listener WebSocket.",
      });
    } catch {
      setFeedback({ kind: "err", text: "Lỗi mạng khi điều khiển listener." });
    } finally {
      setTogglingListener(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/integrations/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          baseUrl: baseUrl.trim() || undefined,
          botToken: botToken.trim() || undefined,
          reuseMcpServerId: reuseMcpId || undefined,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        botUsername?: string;
        latencyMs?: number;
        error?: string;
      };
      if (res.ok && data.ok) {
        setFeedback({
          kind: "ok",
          text: `Kết nối thành công: @${data.botUsername || "bot"} (${data.latencyMs ?? 0}ms).`,
        });
      } else {
        setFeedback({
          kind: "err",
          text: data.error ?? "Không thể kết nối Mattermost.",
        });
      }
    } catch {
      setFeedback({ kind: "err", text: "Lỗi mạng khi kiểm tra kết nối." });
    } finally {
      setTesting(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/integrations/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          id: connId.trim() || "mattermost_default",
          mode,
          defaultRole,
          agentId: agentId.trim() || undefined,
          replyMode,
          enabled,
          baseUrl: baseUrl.trim() || undefined,
          botToken: botToken.trim() || undefined,
          webhookTokens: webhookTokens.trim() || undefined,
          reuseMcpServerId: reuseMcpId || undefined,
        }),
      });
      const data = (await res.json()) as ChannelSummary & {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setFeedback({
          kind: "err",
          text: data.error ?? "Không thể lưu cấu hình kênh chat.",
        });
        return;
      }
      applySummary(data);
      setBotToken("");
      setWebhookTokens("");
      setFeedback({
        kind: "ok",
        text: "Đã lưu cấu hình. Bấm \"Bật listener\" để bắt đầu nhận tin từ Mattermost.",
      });
    } catch {
      setFeedback({ kind: "err", text: "Lỗi mạng khi lưu cấu hình." });
    } finally {
      setSaving(false);
    }
  }

  const mmConn = summary?.connections.find((c) => c.platform === "mattermost");
  const envReady = Boolean(
    summary?.envStatus.MATTERMOST_URL && summary?.envStatus.MATTERMOST_BOT_TOKEN,
  );
  const webhookRequired = mode === "webhook" || mode === "hybrid";
  const badge = STATUS_BADGE[activeListener?.status ?? "stopped"];

  if (loading || !summary) return null;

  return (
    <section className="rounded-xl border border-line bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <PlatformLogo platform="mattermost" size="md" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-ink">
                Kênh chat đến (Mattermost Bot)
              </h2>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}
              >
                {badge.label}
                {activeListener?.botUsername ? ` · @${activeListener.botUsername}` : ""}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-ink-faint">
              Gắn trực tiếp Agent để phản hồi tin nhắn DM /{" "}
              <code className="font-mono">@mention</code> trong thread ngay trên UI.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleListenerToggle()}
            disabled={togglingListener || (!activeListener?.running && (!mmConn || !envReady))}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
              activeListener?.running
                ? "border border-red-500/30 bg-red-500/10 text-red-700 hover:bg-red-500/20 dark:text-red-300"
                : "bg-accent text-white hover:opacity-90"
            }`}
          >
            {togglingListener ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : activeListener?.running ? (
              <Square className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {activeListener?.running ? "Tắt listener" : "Bật listener"}
          </button>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar"
          >
            <Settings2 className="h-3.5 w-3.5 text-ink-subtle" />
            {expanded ? "Thu gọn" : "Cấu hình"}
          </button>
        </div>
      </div>

      {/* Live status strip */}
      <div className="mt-4 grid gap-2 sm:grid-cols-4">
        <div className="min-w-0 rounded-lg border border-line bg-surface-subtle px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wide text-ink-faint">
            Agent đang gắn
          </div>
          <div className="mt-0.5 truncate font-mono text-xs font-medium text-ink">
            {mmConn?.agentId || "chưa gắn"}
          </div>
        </div>
        <div className="min-w-0 rounded-lg border border-line bg-surface-subtle px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wide text-ink-faint">
            Chế độ trả lời
          </div>
          <div className="mt-0.5 truncate text-xs font-medium text-ink">
            {mmConn?.replyMode === "direct_agent"
              ? "Trực tiếp bằng Agent"
              : "Deep Research 4 bước"}
          </div>
        </div>
        <div className="min-w-0 rounded-lg border border-line bg-surface-subtle px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wide text-ink-faint">
            Tin nhắn cuối
          </div>
          <div className="mt-0.5 truncate text-xs font-medium tabular-nums text-ink">
            {activeListener?.lastEventAt
              ? new Date(activeListener.lastEventAt).toLocaleTimeString()
              : "Chưa có"}
          </div>
        </div>
        <div className="min-w-0 rounded-lg border border-line bg-surface-subtle px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium uppercase tracking-wide text-ink-faint">
              Chạy CLI dự phòng
            </span>
            <button
              type="button"
              onClick={() => void copyText("cmd", WORKER_COMMAND)}
              className="inline-flex items-center gap-1 text-[10px] font-medium text-accent hover:underline"
            >
              {copiedKey === "cmd" ? (
                <Check className="h-3 w-3" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedKey === "cmd" ? "Đã chép" : "Copy"}
            </button>
          </div>
          <div className="mt-0.5 truncate font-mono text-xs text-ink">
            {WORKER_COMMAND}
          </div>
        </div>
      </div>

      {activeListener?.lastError && (
        <div className="mt-3 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          Lỗi gần nhất: {activeListener.lastError}
        </div>
      )}

      {summary.warnings.length > 0 && (
        <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          {summary.warnings[0]}
        </div>
      )}

      {!expanded && feedback && (
        <div
          className={`mt-3 rounded-md border px-3 py-2 text-xs ${
            feedback.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
              : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {expanded && (
        <form
          onSubmit={handleSave}
          className="mt-4 space-y-4 border-t border-line pt-4"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Agent phản hồi
              </label>
              <select
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              >
                {summary.agents.length === 0 ? (
                  <option value="">Chưa có agent nào đang bật</option>
                ) : (
                  summary.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.id})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Chế độ trả lời
              </label>
              <select
                value={replyMode}
                onChange={(e) =>
                  setReplyMode(e.target.value as "direct_agent" | "deep_research")
                }
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              >
                <option value="direct_agent">
                  Trả lời trực tiếp bằng Agent (nhanh, tiết kiệm token)
                </option>
                <option value="deep_research">
                  Đẩy vào Deep Research 4 bước
                </option>
              </select>
            </div>
          </div>

          {summary.mcpSources.length > 0 && (
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Dùng lại thông tin từ MCP có sẵn (không cần chép token)
              </label>
              <select
                value={reuseMcpId}
                onChange={(e) => setReuseMcpId(e.target.value)}
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              >
                <option value="">-- Nhập thủ công --</option>
                {summary.mcpSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.label} ({src.id})
                    {src.hasUrl && src.hasToken ? " · đầy đủ URL & token" : " · thiếu env"}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Connection ID
              </label>
              <input
                value={connId}
                onChange={(e) => setConnId(e.target.value)}
                placeholder="mattermost_default"
                className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Chế độ nhận tin
              </label>
              <select
                value={mode}
                onChange={(e) =>
                  setMode(e.target.value as "websocket" | "webhook" | "hybrid")
                }
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              >
                <option value="websocket">WebSocket (khuyên dùng)</option>
                <option value="webhook">Webhook / Slash Command</option>
                <option value="hybrid">Hybrid (cả hai)</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Role mặc định (không cấp admin)
              </label>
              <select
                value={defaultRole}
                onChange={(e) =>
                  setDefaultRole(e.target.value as "viewer" | "product" | "infra")
                }
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              >
                <option value="viewer">viewer (ít quyền nhất)</option>
                <option value="product">product</option>
                <option value="infra">infra</option>
              </select>
            </div>
          </div>

          {reuseMcpId ? (
            <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
              Đang dùng URL &amp; Bot Token trực tiếp từ MCP{" "}
              <code className="font-mono font-medium">{reuseMcpId}</code> — không
              cần nhập lại secret.
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-muted">
                  Mattermost URL
                </label>
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://mattermost.example.com:8065"
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-ink-muted">
                  Bot Access Token
                </label>
                <input
                  type="password"
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder={
                    summary.envStatus.MATTERMOST_BOT_TOKEN
                      ? "Đã lưu — để trống để giữ nguyên"
                      : "Nhập token mới"
                  }
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
            </div>
          )}

          {webhookRequired && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-muted">
                  Webhook Verification Token
                </label>
                <input
                  type="password"
                  value={webhookTokens}
                  onChange={(e) => setWebhookTokens(e.target.value)}
                  placeholder={
                    summary.envStatus.MATTERMOST_WEBHOOK_TOKENS
                      ? "Đã lưu — để trống để giữ nguyên"
                      : "Token từ Mattermost Outgoing Webhook"
                  }
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-muted">
                  Callback URL
                </label>
                <div className="flex items-center gap-2 rounded-md border border-line bg-surface-subtle px-3 py-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs text-ink">
                    {summary.webhookPath}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyText("wh", summary.webhookPath)}
                    className="shrink-0 text-[11px] font-medium text-accent hover:underline"
                  >
                    {copiedKey === "wh" ? "Đã chép" : "Copy"}
                  </button>
                </div>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-ink-muted">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="rounded border-line accent-accent"
            />
            Kích hoạt kết nối Mattermost này
          </label>

          {feedback && (
            <div
              className={`rounded-md border px-3 py-2 text-xs ${
                feedback.kind === "ok"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                  : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-faint">
              <MessageSquare className="h-3.5 w-3.5" />
              Secret chỉ ghi vào <code className="font-mono">.env.local</code>, không
              lưu trong JSON.
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleTest()}
                disabled={testing}
                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar disabled:opacity-50"
              >
                {testing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5 text-ink-subtle" />
                )}
                Kiểm tra kết nối
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Lưu cấu hình
              </button>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
