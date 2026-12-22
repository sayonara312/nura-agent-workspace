"use client";

import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { ROLE_POLICIES } from "@/mastra/auth/scopes";

export default function PermissionsPage() {
  const { t } = useI18n();
  const policies = Object.values(ROLE_POLICIES);

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <h1 className="text-xl font-semibold tracking-tight text-ink">
          {t.permissions.title}
        </h1>

        <div className="mt-5 overflow-hidden rounded-lg border border-line bg-surface">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3">{t.permissions.colRole}</th>
                <th className="px-5 py-3">{t.permissions.colAllowedMcp}</th>
                <th className="px-5 py-3">{t.permissions.colManageMcp}</th>
                <th className="px-5 py-3">{t.permissions.colApproveLessons}</th>
                <th className="px-5 py-3">{t.permissions.colManageModels}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {policies.map((p) => (
                <tr key={p.role} className="hover:bg-surface-subtle">
                  <td className="px-5 py-3.5 font-medium capitalize text-ink">
                    {p.role}
                  </td>
                  <td className="px-5 py-3.5">
                    {p.allowedMcpServers.length === 0 ? (
                      <span className="text-xs text-ink-faint">
                        {t.permissions.webOnly}
                      </span>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {p.allowedMcpServers.map((id) => (
                          <span
                            key={id}
                            className="rounded bg-surface-sidebar px-2 py-0.5 font-mono text-[11px] text-ink-muted"
                          >
                            {id}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-xs text-ink-muted">
                    {p.canManageMcp ? t.common.yes : t.common.no}
                  </td>
                  <td className="px-5 py-3.5 text-xs text-ink-muted">
                    {p.canApproveLessons ? t.common.yes : t.common.no}
                  </td>
                  <td className="px-5 py-3.5 text-xs text-ink-muted">
                    {p.canManageModels ? t.common.yes : t.common.no}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </WorkspaceShell>
  );
}
