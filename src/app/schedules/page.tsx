"use client";

import { useCallback, useEffect, useState } from "react";
import { Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";

type Schedule = {
  id: string;
  name: string;
  query: string;
  cronExpression: string;
  timeZone: string;
  role: "viewer" | "product" | "infra" | "admin";
  enabled: boolean;
  nextRunAt: string | null;
};

export default function SchedulesPage() {
  const [items, setItems] = useState<Schedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [cronExpression, setCronExpression] = useState("0 8 * * 1");
  const [role, setRole] = useState<Schedule["role"]>("infra");
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/schedules", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { schedules: Schedule[] };
        setItems(data.schedules);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !query.trim()) return;
    const res = await fetch("/api/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        query,
        cronExpression,
        timeZone: "Asia/Ho_Chi_Minh",
        role,
      }),
    });
    if (res.ok) {
      setName("");
      setQuery("");
      setShowAdd(false);
      await load();
    }
  }

  async function handleToggle(s: Schedule) {
    await fetch(`/api/schedules/${s.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !s.enabled }),
    });
    await load();
  }

  async function handleRunNow(s: Schedule) {
    const res = await fetch(`/api/schedules/${s.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ triggerNow: true }),
    });
    if (res.ok) {
      const data = (await res.json()) as { runId: string };
      setNotice(`Triggered "${s.name}" → run ${data.runId.slice(0, 8)}`);
      await load();
    }
  }

  async function handleTick() {
    const res = await fetch("/api/schedules/tick", { method: "POST" });
    if (res.ok) {
      const data = (await res.json()) as { dueCount: number };
      setNotice(`Tick checked · ${data.dueCount} due`);
      await load();
    }
  }

  async function handleDelete(id: string) {
    await fetch(`/api/schedules/${id}`, { method: "DELETE" });
    setItems((prev) => prev.filter((x) => x.id !== id));
  }

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-[#14171a]">
            Schedules
          </h1>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTick}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#e6e8ec] px-3 py-1.5 text-xs font-medium text-[#14171a] hover:bg-[#f5f6f8]"
            >
              <RefreshCw className="h-3.5 w-3.5 text-[#5c636a]" />
              Run Tick
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#0f5c53] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0c4a43]"
            >
              <Plus className="h-3.5 w-3.5" />
              New Schedule
            </button>
          </div>
        </div>

        {notice && (
          <p className="mt-4 rounded-md border border-[#cde7e1] bg-[#edf6f4] px-3 py-2 text-xs text-[#0f5c53]">
            {notice}
          </p>
        )}

        {showAdd && (
          <form
            onSubmit={handleCreate}
            className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-[#e6e8ec] bg-[#fafbfc] p-4 sm:grid-cols-4"
          >
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Schedule name"
              className="rounded-md border border-[#e6e8ec] bg-white px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <input
              value={cronExpression}
              onChange={(e) => setCronExpression(e.target.value)}
              placeholder="0 8 * * 1"
              className="rounded-md border border-[#e6e8ec] bg-white px-3 py-2 font-mono text-xs focus:outline-none"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Schedule["role"])}
              className="rounded-md border border-[#e6e8ec] bg-white px-3 py-2 text-xs focus:outline-none"
            >
              <option value="viewer">viewer</option>
              <option value="product">product</option>
              <option value="infra">infra</option>
              <option value="admin">admin</option>
            </select>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Prompt / task to run…"
              className="rounded-md border border-[#e6e8ec] bg-white px-3 py-2 text-xs focus:outline-none sm:col-span-3"
            />
            <button
              type="submit"
              className="rounded-md bg-[#0f5c53] px-3 py-2 text-xs font-medium text-white hover:bg-[#0c4a43]"
            >
              Save
            </button>
          </form>
        )}

        <div className="mt-4 overflow-hidden rounded-lg border border-[#e6e8ec] bg-white">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#e6e8ec] text-[11px] font-medium uppercase tracking-wider text-[#6b7280]">
                <th className="px-5 py-3">Name</th>
                <th className="px-5 py-3">Cron</th>
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3">Next Run</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eef0f3]">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-xs text-[#6b7280]">
                    Loading…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-xs text-[#6b7280]">
                    No schedules yet.
                  </td>
                </tr>
              ) : (
                items.map((s) => (
                  <tr key={s.id} className="hover:bg-[#fafbfc]">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-[#14171a]">{s.name}</div>
                      <div className="max-w-xs truncate text-xs text-[#6b7280]">
                        {s.query}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-[#4a5056]">
                      {s.cronExpression}
                    </td>
                    <td className="px-5 py-3.5 capitalize text-xs text-[#4a5056]">
                      {s.role}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-[#6b7280]">
                      {s.nextRunAt
                        ? new Date(s.nextRunAt).toLocaleString("vi-VN", {
                            timeZone: s.timeZone,
                          })
                        : "—"}
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => handleRunNow(s)}
                          className="rounded p-1 text-[#4a5056] hover:bg-[#edf6f4] hover:text-[#0f5c53]"
                          title="Run now"
                        >
                          <Play className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={s.enabled}
                          onClick={() => handleToggle(s)}
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                            s.enabled ? "bg-[#0f5c53]" : "bg-[#d1d5db]"
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                              s.enabled ? "translate-x-4.5" : "translate-x-1"
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(s.id)}
                          className="rounded p-1 text-[#8a9199] hover:text-[#9c2b2b]"
                          title="Delete"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </WorkspaceShell>
  );
}
