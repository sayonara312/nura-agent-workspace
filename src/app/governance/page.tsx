"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";

type Approval = {
  id: string;
  actionType: string;
  targetServer: string;
  summary: string;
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
  const [tab, setTab] = useState<"approvals" | "audit">("approvals");
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);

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
    loadAll();
  }, [loadAll]);

  async function decide(id: string, status: "approved" | "rejected") {
    await fetch(`/api/approvals/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    await loadAll();
  }

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <h1 className="text-xl font-semibold tracking-tight text-[#14171a]">
          Governance
        </h1>

        <div className="mt-5 inline-flex rounded-md border border-[#e6e8ec] bg-white p-0.5">
          {(["approvals", "audit"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`rounded px-3 py-1 text-xs font-medium capitalize transition-colors ${
                tab === t
                  ? "bg-[#f5f6f8] text-[#14171a]"
                  : "text-[#6b7280] hover:text-[#14171a]"
              }`}
            >
              {t === "approvals" ? "Approvals" : "Audit Log"}
            </button>
          ))}
        </div>

        <div className="mt-4 overflow-hidden rounded-lg border border-[#e6e8ec] bg-white">
          {tab === "approvals" ? (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#e6e8ec] text-[11px] font-medium uppercase tracking-wider text-[#6b7280]">
                  <th className="px-5 py-3">Action</th>
                  <th className="px-5 py-3">Target</th>
                  <th className="px-5 py-3">Role</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Decision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef0f3]">
                {approvals.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-5 py-10 text-center text-xs text-[#6b7280]"
                    >
                      No pending approval requests.
                    </td>
                  </tr>
                ) : (
                  approvals.map((a) => (
                    <tr key={a.id} className="hover:bg-[#fafbfc]">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-[#14171a]">
                          {a.actionType}
                        </div>
                        <div className="max-w-xs truncate text-xs text-[#6b7280]">
                          {a.summary}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs text-[#4a5056]">
                        {a.targetServer}
                      </td>
                      <td className="px-5 py-3.5 capitalize text-xs text-[#4a5056]">
                        {a.requestedByRole}
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium uppercase ${
                            a.status === "approved"
                              ? "bg-[#e6f2ef] text-[#0f5c53]"
                              : a.status === "rejected"
                                ? "bg-[#fdf4f4] text-[#8a2b2b]"
                                : "bg-[#fbf4e4] text-[#7a5c1d]"
                          }`}
                        >
                          {a.status}
                        </span>
                      </td>
                      <td className="px-5 py-3.5">
                        {a.status === "pending" ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => decide(a.id, "approved")}
                              className="rounded p-1 text-[#0f5c53] hover:bg-[#e6f2ef]"
                              title="Approve"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => decide(a.id, "rejected")}
                              className="rounded p-1 text-[#8a2b2b] hover:bg-[#fdf4f4]"
                              title="Reject"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="text-right font-mono text-[10px] text-[#6b7280]">
                            {a.decidedBy ?? "—"}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#e6e8ec] text-[11px] font-medium uppercase tracking-wider text-[#6b7280]">
                  <th className="px-5 py-3">Time</th>
                  <th className="px-5 py-3">Actor</th>
                  <th className="px-5 py-3">Action</th>
                  <th className="px-5 py-3">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef0f3]">
                {logs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={4}
                      className="px-5 py-10 text-center text-xs text-[#6b7280]"
                    >
                      No audit events yet.
                    </td>
                  </tr>
                ) : (
                  logs.map((l) => (
                    <tr key={l.id} className="hover:bg-[#fafbfc]">
                      <td className="px-5 py-3 font-mono text-[11px] text-[#6b7280]">
                        {new Date(l.createdAt).toLocaleString("vi-VN")}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs text-[#4a5056]">
                        {l.actorRole}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs font-medium text-[#14171a]">
                        {l.action}
                      </td>
                      <td className="px-5 py-3 font-mono text-[11px] text-[#6b7280]">
                        {l.targetType}:{l.targetId.slice(0, 12)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </WorkspaceShell>
  );
}
