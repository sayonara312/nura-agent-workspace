"use client";

import { Pencil, Trash2, Wrench } from "lucide-react";
import { useI18n } from "@/i18n/context";
import type { McpServerSummary } from "../types";
import { PlatformLogo } from "./platform-logo";

function healthDotClass(
  server: McpServerSummary,
  online?: boolean,
  probed?: boolean,
): string {
  if (server.health.status === "healthy" || online) return "bg-emerald-500";
  if (server.health.status === "unhealthy") return "bg-red-500";
  if (server.health.status === "degraded" || server.missingEnvVars.length > 0) {
    return "bg-amber-500";
  }
  if (probed && server.enabled && online === false) return "bg-red-500";
  return "bg-zinc-400";
}

function formatProbeTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export interface ServerRowActions {
  onToggle: (server: McpServerSummary) => void;
  onOpenTools: (server: McpServerSummary) => void;
  onEdit: (server: McpServerSummary) => void;
  onDelete: (server: McpServerSummary) => void;
}

interface ServerRowProps extends ServerRowActions {
  server: McpServerSummary;
  online?: boolean;
  probed?: boolean;
  toolCount: number;
  busy: boolean;
}

export function ServerRow({
  server: s,
  online,
  probed,
  toolCount,
  busy,
  onToggle,
  onOpenTools,
  onEdit,
  onDelete,
}: ServerRowProps) {
  const { t } = useI18n();
  const ready = s.missingEnvVars.length === 0;
  const checkedTime = formatProbeTime(s.health.lastCheckedAt);

  const statusLabel = !ready
    ? t.connections.missingEnv(s.missingEnvVars.length)
    : s.health.status !== "unknown"
      ? s.health.status
      : online
        ? t.connections.online
        : probed && s.enabled && online === false
          ? t.connections.offline
          : t.connections.untested;

  return (
    <tr className="hover:bg-surface-subtle">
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
        <div
          className="inline-flex flex-col gap-0.5"
          title={s.health.lastError ?? undefined}
        >
          <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
            <span
              className={`h-2 w-2 rounded-full ${healthDotClass(s, online, probed)}`}
            />
            {statusLabel}
          </span>
          {checkedTime && (
            <span className="font-mono text-[10px] tabular-nums text-ink-faint">
              {t.connections.lastChecked}: {checkedTime}
            </span>
          )}
        </div>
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
          disabled={busy}
          onClick={() => onToggle(s)}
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
            onClick={() => onOpenTools(s)}
            title="Tools & Playground"
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-ink-muted hover:bg-surface-sidebar hover:text-ink"
          >
            <Wrench className="h-3.5 w-3.5" />
            <span className="tabular-nums">{toolCount}</span>
          </button>
          <button
            type="button"
            onClick={() => onEdit(s)}
            aria-label={`Sửa ${s.label}`}
            className="rounded p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onDelete(s)}
            aria-label={`Xóa ${s.label}`}
            className="rounded p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-red-500 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </td>
    </tr>
  );
}
