"use client";

import { useCallback, useEffect, useState } from "react";
import { Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";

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
  const { t, intlLocale } = useI18n();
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
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/schedules", { cache: "no-store" });
        if (res.ok && !cancelled) {
          const data = (await res.json()) as { schedules: Schedule[] };
          if (!cancelled) setItems(data.schedules);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
      setNotice(t.schedules.triggeredNotice(s.name, data.runId.slice(0, 8)));
      await load();
    }
  }

  async function handleTick() {
    const res = await fetch("/api/schedules/tick", { method: "POST" });
    if (res.ok) {
      const data = (await res.json()) as { dueCount: number };
      setNotice(t.schedules.tickNotice(data.dueCount));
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
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.schedules.title}
          </h1>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTick}
              className="inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-sidebar"
            >
              <RefreshCw className="h-3.5 w-3.5 text-ink-subtle" />
              {t.schedules.runTick}
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.schedules.newSchedule}
            </button>
          </div>
        </div>

        {notice && (
          <p className="mt-4 rounded-md border border-accent-border bg-accent-tint px-3 py-2 text-xs text-accent">
            {notice}
          </p>
        )}

        {showAdd && (
          <form
            onSubmit={handleCreate}
            className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface-subtle p-4 sm:grid-cols-4"
          >
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.schedules.namePlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <input
              value={cronExpression}
              onChange={(e) => setCronExpression(e.target.value)}
              placeholder="0 8 * * 1"
              className="rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs focus:outline-none"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Schedule["role"])}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none"
            >
              <option value="viewer">viewer</option>
              <option value="product">product</option>
              <option value="infra">infra</option>
              <option value="admin">admin</option>
            </select>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.schedules.promptPlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none sm:col-span-3"
            />
            <button
              type="submit"
              className="rounded-md bg-accent px-3 py-2 text-xs font-medium text-white hover:bg-accent-hover"
            >
              {t.common.save}
            </button>
          </form>
        )}

        <div className="mt-4 overflow-hidden rounded-lg border border-line bg-surface">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3">{t.common.name}</th>
                <th className="px-5 py-3">{t.schedules.colCron}</th>
                <th className="px-5 py-3">{t.common.role}</th>
                <th className="px-5 py-3">{t.schedules.colNextRun}</th>
                <th className="px-5 py-3 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-xs text-ink-faint">
                    {t.common.loading}
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-xs text-ink-faint">
                    {t.schedules.empty}
                  </td>
                </tr>
              ) : (
                items.map((s) => (
                  <tr key={s.id} className="hover:bg-surface-subtle">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-ink">{s.name}</div>
                      <div className="max-w-xs truncate text-xs text-ink-faint">
                        {s.query}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-ink-muted">
                      {s.cronExpression}
                    </td>
                    <td className="px-5 py-3.5 capitalize text-xs text-ink-muted">
                      {s.role}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-ink-faint">
                      <div>
                        {s.nextRunAt
                          ? new Date(s.nextRunAt).toLocaleString(intlLocale, {
                              timeZone: s.timeZone,
                            })
                          : "—"}
                      </div>
                      <div className="mt-0.5 text-[11px] text-ink-placeholder">
                        {s.timeZone}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => handleRunNow(s)}
                          className="rounded p-1 text-ink-muted hover:bg-accent-tint hover:text-accent"
                          title={t.schedules.runNow}
                        >
                          <Play className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={s.enabled}
                          onClick={() => handleToggle(s)}
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                            s.enabled ? "bg-accent" : "bg-switch-off"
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
                          className="rounded p-1 text-ink-placeholder hover:text-danger-hover"
                          title={t.common.delete}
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
