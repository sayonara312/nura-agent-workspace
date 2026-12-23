"use client";

import { useI18n } from "@/i18n/context";
import type { McpServerSummary, ProbeInfo } from "../types";
import { ServerRow, type ServerRowActions } from "./server-row";

interface ServersTableProps extends ServerRowActions {
  loading: boolean;
  servers: McpServerSummary[];
  probe: ProbeInfo | null;
  busyId: string | null;
}

export function ServersTable({
  loading,
  servers,
  probe,
  busyId,
  ...actions
}: ServersTableProps) {
  const { t } = useI18n();

  return (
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
          ) : servers.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-5 py-10 text-center text-xs text-ink-faint">
                {t.connections.empty}
              </td>
            </tr>
          ) : (
            servers.map((s) => (
              <ServerRow
                key={s.id}
                server={s}
                online={probe?.activeIds.includes(s.id)}
                probed={probe !== null}
                toolCount={probe?.tools.filter((tool) => tool.serverId === s.id).length ?? 0}
                busy={busyId === s.id}
                {...actions}
              />
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
