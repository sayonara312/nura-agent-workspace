"use client";

import { useEffect, useState } from "react";
import { PlatformLogo } from "@/app/connections/components/platform-logo";
import type { McpServerSummary } from "@/app/connections/types";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { computeEffectiveMcpAccess } from "@/mastra/auth/effective-mcp";
import { ROLE_POLICIES } from "@/mastra/auth/scopes";

type AgentSummary = {
  id: string;
  name: string;
  enabled: boolean;
  allowedMcpServers: string[];
};

export default function PermissionsPage() {
  const { t } = useI18n();
  const policies = Object.values(ROLE_POLICIES);
  const [servers, setServers] = useState<McpServerSummary[] | null>(null);
  const [agents, setAgents] = useState<AgentSummary[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [mRes, aRes] = await Promise.all([
          fetch("/api/mcp/servers", { cache: "no-store" }),
          fetch("/api/agents", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (mRes.ok) {
          const mData = (await mRes.json()) as { servers: McpServerSummary[] };
          if (!cancelled) setServers(mData.servers);
        } else if (!cancelled) {
          setServers([]);
        }
        if (aRes.ok) {
          const aData = (await aRes.json()) as { agents: AgentSummary[] };
          if (!cancelled) setAgents(aData.agents);
        }
      } catch {
        if (!cancelled) setServers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const serverMap = new Map((servers ?? []).map((s) => [s.id, s]));

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl px-[max(16px,env(safe-area-inset-left,0px))] py-8 sm:px-8">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.permissions.title}
          </h1>
          <p className="mt-0.5 text-xs text-ink-faint">
            Đối chiếu trần quyền tĩnh (<code className="font-mono">ROLE_POLICIES</code>) với kết nối thật từ <code className="font-mono">/connections</code> và các Agent đang bật.
          </p>
        </div>

        <div className="mt-5 overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[740px] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3">{t.permissions.colRole}</th>
                <th className="px-4 py-3">{t.permissions.colAllowedMcp}</th>
                <th className="px-4 py-3">Agent dùng được MCP</th>
                <th className="px-4 py-3">{t.permissions.colManageMcp}</th>
                <th className="px-4 py-3">{t.permissions.colApproveLessons}</th>
                <th className="px-4 py-3">{t.permissions.colManageModels}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {policies.map((p) => {
                const isWildcard = p.allowedMcpServers.includes("*");
                const effectiveForRole =
                  servers === null
                    ? []
                    : computeEffectiveMcpAccess({
                        requestedServers: isWildcard ? ["*"] : p.allowedMcpServers,
                        registeredServers: servers,
                        role: p.role,
                      }).effectiveServerIds;

                const agentsWithMcp =
                  servers === null
                    ? []
                    : agents.filter(
                        (a) =>
                          a.enabled &&
                          computeEffectiveMcpAccess({
                            requestedServers: a.allowedMcpServers,
                            registeredServers: servers,
                            role: p.role,
                          }).effectiveServerIds.length > 0,
                      );

                return (
                  <tr key={p.role} className="hover:bg-surface-subtle">
                    <td className="px-5 py-3.5 font-medium capitalize text-ink">
                      {p.role}
                    </td>
                    <td className="px-4 py-3.5">
                      {servers === null ? (
                        <span className="text-xs text-ink-faint">…</span>
                      ) : effectiveForRole.length === 0 ? (
                        <span className="text-xs text-ink-faint">
                          {isWildcard
                            ? "* (chưa có kết nối bật)"
                            : p.allowedMcpServers.length === 0
                              ? t.permissions.webOnly
                              : "Chưa kết nối MCP server hợp lệ"}
                        </span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {effectiveForRole.map((id) => {
                            const srv = serverMap.get(id);
                            return (
                              <span
                                key={id}
                                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-ink"
                              >
                                {srv && (
                                  <PlatformLogo
                                    platform={srv.platform}
                                    size="sm"
                                  />
                                )}
                                {id}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      {servers === null ? (
                        <span className="text-xs text-ink-faint">…</span>
                      ) : agentsWithMcp.length === 0 ? (
                        <span className="text-xs text-ink-faint">0 agent</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {agentsWithMcp.map((a) => (
                            <span
                              key={a.id}
                              className="rounded bg-surface-sidebar px-2 py-0.5 text-[11px] text-ink-muted"
                            >
                              {a.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-ink-muted">
                      {p.canManageMcp ? t.common.yes : t.common.no}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-ink-muted">
                      {p.canApproveLessons ? t.common.yes : t.common.no}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-ink-muted">
                      {p.canManageModels ? t.common.yes : t.common.no}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </WorkspaceShell>
  );
}
