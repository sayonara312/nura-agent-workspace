"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Activity, Check, X } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { ModelsPanel } from "./components/models-panel";
import { PermissionsPanel } from "./components/permissions-panel";
import { ReadinessPanel } from "./components/readiness-panel";

type GovernanceTab = "approvals" | "models" | "permissions" | "health";

type Approval = {
  id: string;
  runId: string | null;
  actionType: string;
  targetServer: string;
  summary: string;
  payloadJson?: string | null;
  requestedByRole: string;
  status: "pending" | "approved" | "rejected";
  decidedBy: string | null;
  createdAt: string;
};

type AuditLog = {
  id: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  createdAt: string;
};

export default function GovernancePage() {
  const { t, intlLocale } = useI18n();
  const [tab, setTab] = useState<GovernanceTab>("approvals");
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [aRes, lRes] = await Promise.all([
      fetch("/api/approvals", { cache: "no-store" }),
      fetch("/api/audit", { cache: "no-store" }),
    ]);
    if (aRes.ok) {
      const data = (await aRes.json()) as { approvals: Approval[] };
      setApprovals(data.approvals);
    }
    if (lRes.ok) {
      const data = (await lRes.json()) as { logs: AuditLog[] };
      setLogs(data.logs);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const urlTab = new URLSearchParams(window.location.search).get("tab");
      if (
        !cancelled &&
        (urlTab === "approvals" ||
          urlTab === "models" ||
          urlTab === "permissions" ||
          urlTab === "health")
      ) {
        setTab(urlTab);
      }
      const [aRes, lRes] = await Promise.all([
        fetch("/api/approvals", { cache: "no-store" }),
        fetch("/api/audit", { cache: "no-store" }),
      ]);
      if (cancelled) return;
      if (aRes.ok) {
        const data = (await aRes.json()) as { approvals: Approval[] };
        if (!cancelled) setApprovals(data.approvals);
      }
      if (lRes.ok) {
        const data = (await lRes.json()) as { logs: AuditLog[] };
        if (!cancelled) setLogs(data.logs);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function decide(id: string, status: "approved" | "rejected") {
    setActionError(null);
    const res = await fetch(`/api/approvals/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) {
      let message = `Không thể cập nhật (${res.status}).`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // Keep HTTP fallback message
      }
      setActionError(message);
      return;
    }
    await loadAll();
  }

  const tabs: Array<{ key: GovernanceTab; label: string }> = [
    { key: "approvals", label: t.governance.tabApprovals },
    { key: "models", label: "Models & Keys" },
    { key: "permissions", label: "Phân quyền & Users" },
    { key: "health", label: "Sức khỏe & Audit" },
  ];

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl px-[max(16px,env(safe-area-inset-left,0px))] py-8 sm:px-8">
        <h1 className="text-xl font-semibold tracking-tight text-ink">
          {t.governance.title}
        </h1>

        {actionError ? (
          <div className="mt-4 rounded-md border border-danger-text/30 bg-danger-soft px-4 py-2.5 text-xs text-danger-text">
            {actionError}
          </div>
        ) : null}

        <div className="mt-5 inline-flex flex-wrap rounded-md border border-line bg-surface p-0.5">
          {tabs.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === item.key
                  ? "bg-surface-sidebar text-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="mt-5">
          {tab === "approvals" && (
            <div className="space-y-6">
              <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                      <th className="px-5 py-3">{t.governance.colAction}</th>
                      <th className="px-5 py-3">{t.governance.colTarget}</th>
                      <th className="px-5 py-3">{t.common.role}</th>
                      <th className="px-5 py-3">{t.common.status}</th>
                      <th className="px-5 py-3 text-right">{t.governance.colDecision}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {approvals.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="px-5 py-10 text-center text-xs text-ink-faint"
                        >
                          {t.governance.emptyApprovals}
                        </td>
                      </tr>
                    ) : (
                      approvals.map((a) => (
                        <tr key={a.id} className="hover:bg-surface-subtle">
                          <td className="px-5 py-3.5">
                            <div className="font-medium text-ink">
                              {a.actionType}
                            </div>
                            <div className="max-w-xs truncate text-xs text-ink-faint">
                              {a.summary}
                            </div>
                            <details className="mt-1.5 text-[11px] text-ink-muted">
                              <summary className="cursor-pointer font-mono text-[10px] text-ink-faint hover:text-ink">
                                Xem payload đã redact
                              </summary>
                              <pre className="mt-1 max-h-48 max-w-md overflow-auto rounded border border-line bg-surface-subtle p-2 font-mono text-[10px] leading-relaxed text-ink">
                                {(() => {
                                  try {
                                    return JSON.stringify(
                                      JSON.parse(a.payloadJson ?? "{}"),
                                      null,
                                      2,
                                    );
                                  } catch {
                                    return a.payloadJson ?? "{}";
                                  }
                                })()}
                              </pre>
                            </details>
                            {a.runId ? (
                              <Link
                                href={`/runs/${a.runId}`}
                                className="mt-1 inline-flex items-center gap-1 font-mono text-[10px] text-accent hover:underline"
                              >
                                <Activity className="h-3 w-3" />
                                <span>Trace {a.runId.slice(0, 8)}</span>
                              </Link>
                            ) : null}
                          </td>
                          <td className="px-5 py-3.5 font-mono text-xs text-ink-muted">
                            {a.targetServer}
                          </td>
                          <td className="px-5 py-3.5 capitalize text-xs text-ink-muted">
                            {a.requestedByRole}
                          </td>
                          <td className="px-5 py-3.5">
                            <span
                              className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium uppercase ${
                                a.status === "approved"
                                  ? "bg-accent-soft text-accent"
                                  : a.status === "rejected"
                                    ? "bg-danger-soft text-danger-text"
                                    : "bg-warn-soft text-warn-text"
                              }`}
                            >
                              {a.status === "approved"
                                ? t.governance.statusApproved
                                : a.status === "rejected"
                                  ? t.governance.statusRejected
                                  : t.governance.statusPending}
                            </span>
                          </td>
                          <td className="px-5 py-3.5">
                            {a.status === "pending" ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => decide(a.id, "approved")}
                                  className="rounded p-1 text-accent hover:bg-accent-soft"
                                  title={t.common.approve}
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => decide(a.id, "rejected")}
                                  className="rounded p-1 text-danger-text hover:bg-danger-soft"
                                  title={t.common.reject}
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : (
                              <div className="text-right font-mono text-[10px] text-ink-faint">
                                {a.decidedBy ?? "—"}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                <div className="border-b border-line px-5 py-3 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                  {t.governance.tabAudit}
                </div>
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                      <th className="px-5 py-3">{t.governance.colTime}</th>
                      <th className="px-5 py-3">{t.governance.colActor}</th>
                      <th className="px-5 py-3">{t.governance.colAction}</th>
                      <th className="px-5 py-3">{t.governance.colTarget}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {logs.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-5 py-10 text-center text-xs text-ink-faint"
                        >
                          {t.governance.emptyAudit}
                        </td>
                      </tr>
                    ) : (
                      logs.map((l) => (
                        <tr key={l.id} className="hover:bg-surface-subtle">
                          <td className="px-5 py-3 font-mono text-[11px] text-ink-faint">
                            {new Date(l.createdAt).toLocaleString(intlLocale)}
                          </td>
                          <td className="px-5 py-3 font-mono text-xs text-ink-muted">
                            {l.actorRole}
                          </td>
                          <td className="px-5 py-3 font-mono text-xs font-medium text-ink">
                            {l.action}
                          </td>
                          <td className="px-5 py-3 font-mono text-[11px] text-ink-faint">
                            {l.targetType}:{l.targetId.slice(0, 12)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === "models" && <ModelsPanel />}
          {tab === "permissions" && <PermissionsPanel />}
          {tab === "health" && <ReadinessPanel />}
        </div>
      </div>
    </WorkspaceShell>
  );
}
