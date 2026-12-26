"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import {
  ScheduleDrawer,
  type ScheduleAgentOption,
  type ScheduleRecord,
} from "./components/schedule-drawer";

type DrawerState =
  | { mode: "create" }
  | { mode: "edit"; schedule: ScheduleRecord }
  | null;

export default function SchedulesPage() {
  const { t, intlLocale } = useI18n();
  const [items, setItems] = useState<ScheduleRecord[]>([]);
  const [agents, setAgents] = useState<ScheduleAgentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [drawerState, setDrawerState] = useState<DrawerState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const agentNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agents) {
      map.set(agent.id, agent.name);
    }
    return map;
  }, [agents]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/schedules", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { schedules: ScheduleRecord[] };
        setItems(data.schedules);
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? t.schedules.saveError);
      }
    } finally {
      setLoading(false);
    }
  }, [t.schedules.saveError]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [sRes, aRes] = await Promise.all([
          fetch("/api/schedules", { cache: "no-store" }),
          fetch("/api/agents", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (sRes.ok) {
          const data = (await sRes.json()) as { schedules: ScheduleRecord[] };
          if (!cancelled) setItems(data.schedules);
        }
        if (aRes.ok) {
          const data = (await aRes.json()) as { agents: ScheduleAgentOption[] };
          if (!cancelled) setAgents(data.agents);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleToggle(s: ScheduleRecord) {
    setError(null);
    const res = await fetch(`/api/schedules/${encodeURIComponent(s.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !s.enabled }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? t.schedules.saveError);
      return;
    }
    await load();
  }

  async function handleRunNow(s: ScheduleRecord) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/schedules/${encodeURIComponent(s.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ triggerNow: true }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? t.schedules.runError);
      return;
    }
    const data = (await res.json()) as { runId: string };
    setNotice(t.schedules.triggeredNotice(s.name, data.runId.slice(0, 8)));
    await load();
  }

  async function handleTick() {
    setError(null);
    setNotice(null);
    const res = await fetch("/api/schedules/tick", { method: "POST" });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? t.schedules.runError);
      return;
    }
    const data = (await res.json()) as { dueCount: number };
    setNotice(t.schedules.tickNotice(data.dueCount));
    await load();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(`/api/schedules/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? t.schedules.saveError);
      return;
    }
    setItems((prev) => prev.filter((x) => x.id !== id));
  }

  async function handleDrawerSaved() {
    setDrawerState(null);
    setError(null);
    setNotice(t.schedules.savedNotice);
    await load();
  }

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-[max(16px,env(safe-area-inset-left,0px))] py-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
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
              onClick={() => setDrawerState({ mode: "create" })}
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

        {error && (
          <p className="mt-4 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text">
            {error}
          </p>
        )}

        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[680px] text-left text-sm">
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
                  <td
                    colSpan={5}
                    className="px-5 py-10 text-center text-xs text-ink-faint"
                  >
                    {t.common.loading}
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-5 py-10 text-center text-xs text-ink-faint"
                  >
                    {t.schedules.empty}
                  </td>
                </tr>
              ) : (
                items.map((s) => {
                  const boundAgentName = s.agentId
                    ? agentNameMap.get(s.agentId) ?? s.agentId
                    : null;
                  return (
                    <tr key={s.id} className="hover:bg-surface-subtle">
                      <td className="min-w-0 px-5 py-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setDrawerState({ mode: "edit", schedule: s })
                            }
                            className="text-left font-medium text-ink hover:text-accent"
                          >
                            {s.name}
                          </button>
                          {boundAgentName && (
                            <span className="rounded bg-info-soft px-1.5 py-0.5 font-mono text-[10px] text-info-text">
                              {boundAgentName}
                            </span>
                          )}
                        </div>
                        <div className="max-w-xs truncate text-xs text-ink-faint">
                          {s.query}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs tabular-nums text-ink-muted">
                        {s.cronExpression}
                      </td>
                      <td className="px-5 py-3.5 text-xs capitalize text-ink-muted">
                        {s.role}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs tabular-nums text-ink-faint">
                        <div>
                          {s.nextRunAt
                            ? new Date(s.nextRunAt).toLocaleString(intlLocale, {
                                timeZone: s.timeZone,
                              })
                            : "—"}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-ink-placeholder">
                          <span>{s.timeZone}</span>
                          {s.lastRunId && (
                            <Link
                              href={`/runs/${s.lastRunId}`}
                              className="inline-flex items-center gap-1 text-accent hover:underline"
                              title={t.schedules.lastRun}
                            >
                              <Activity className="h-3 w-3" />
                              <span>{s.lastRunId.slice(0, 8)}</span>
                            </Link>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setDrawerState({ mode: "edit", schedule: s })
                            }
                            className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                            title={t.common.edit}
                            aria-label={`${t.common.edit} ${s.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRunNow(s)}
                            className="rounded p-1 text-ink-muted hover:bg-accent-tint hover:text-accent"
                            title={t.schedules.runNow}
                            aria-label={`${t.schedules.runNow} ${s.name}`}
                          >
                            <Play className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={s.enabled}
                            aria-label={t.schedules.fieldEnabled}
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
                            aria-label={`${t.common.delete} ${s.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {drawerState && (
        <ScheduleDrawer
          mode={drawerState.mode}
          initialSchedule={
            drawerState.mode === "edit" ? drawerState.schedule : null
          }
          agents={agents}
          onClose={() => setDrawerState(null)}
          onSaved={handleDrawerSaved}
        />
      )}
    </WorkspaceShell>
  );
}
