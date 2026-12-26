"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, X } from "lucide-react";
import { useI18n } from "@/i18n/context";

export type ScheduleRecord = {
  id: string;
  name: string;
  query: string;
  cronExpression: string;
  timeZone: string;
  role: "viewer" | "product" | "infra" | "admin";
  maxSubAgents: number;
  agentId: string | null;
  paramsJson?: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  lastRunId: string | null;
  nextRunAt: string | null;
};

export type ScheduleAgentOption = {
  id: string;
  name: string;
  enabled: boolean;
};

const COMMON_TIMEZONES = [
  "Asia/Ho_Chi_Minh",
  "UTC",
  "Asia/Singapore",
  "Asia/Tokyo",
  "America/New_York",
  "Europe/London",
] as const;

const CRON_PRESETS = [
  { cron: "17 7 * * *", label: "07:17" },
  { cron: "5 8 * * 1", label: "Mon 08:05" },
  { cron: "15 */6 * * *", label: "6h (:15)" },
  { cron: "20 18 * * 1-5", label: "Weekday 18:20" },
] as const;

interface ScheduleDrawerProps {
  mode: "create" | "edit";
  initialSchedule?: ScheduleRecord | null;
  agents: ScheduleAgentOption[];
  onClose: () => void;
  onSaved: (schedule: ScheduleRecord) => void;
}

export function ScheduleDrawer({
  mode,
  initialSchedule,
  agents,
  onClose,
  onSaved,
}: ScheduleDrawerProps) {
  const { t } = useI18n();
  const [name, setName] = useState(initialSchedule?.name ?? "");
  const [query, setQuery] = useState(initialSchedule?.query ?? "");
  const [cronExpression, setCronExpression] = useState(
    initialSchedule?.cronExpression ?? "17 7 * * *",
  );
  const [timeZone, setTimeZone] = useState(
    initialSchedule?.timeZone ?? "Asia/Ho_Chi_Minh",
  );
  const [role, setRole] = useState<ScheduleRecord["role"]>(
    initialSchedule?.role ?? "infra",
  );
  const [agentId, setAgentId] = useState(initialSchedule?.agentId ?? "");
  const [maxSubAgents, setMaxSubAgents] = useState(
    initialSchedule?.maxSubAgents ?? 3,
  );
  const [paramsText, setParamsText] = useState(() => {
    if (!initialSchedule?.paramsJson) return "";
    try {
      return JSON.stringify(JSON.parse(initialSchedule.paramsJson), null, 2);
    } catch {
      return initialSchedule.paramsJson;
    }
  });
  const [enabled, setEnabled] = useState(initialSchedule?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const timeZoneOptions = useMemo(() => {
    const list: string[] = [...COMMON_TIMEZONES];
    if (timeZone && !list.includes(timeZone)) {
      list.unshift(timeZone);
    }
    return list;
  }, [timeZone]);

  const enabledAgents = useMemo(
    () => agents.filter((a) => a.enabled || a.id === agentId),
    [agents, agentId],
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const trimmedQuery = query.trim();
    const trimmedCron = cronExpression.trim();

    if (trimmedName.length < 2 || trimmedQuery.length < 3 || trimmedCron.length < 9) {
      setError(t.schedules.saveError);
      return;
    }

    let parsedParams: Record<string, string> | null = null;
    const trimmedParams = paramsText.trim();
    if (trimmedParams) {
      try {
        const obj: unknown = JSON.parse(trimmedParams);
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
          setError("Params must be a JSON object mapping string keys to string values.");
          return;
        }
        const entries = Object.entries(obj);
        if (entries.some(([, v]) => typeof v !== "string")) {
          setError("Every value in Params must be a string.");
          return;
        }
        parsedParams = entries.length > 0 ? Object.fromEntries(entries as [string, string][]) : null;
      } catch {
        setError("Params JSON is invalid.");
        return;
      }
    }

    setSaving(true);
    try {
      const payload = {
        name: trimmedName,
        query: trimmedQuery,
        cronExpression: trimmedCron,
        timeZone,
        role,
        agentId: agentId.trim() || null,
        params: parsedParams,
        maxSubAgents,
        enabled,
      };

      const res =
        mode === "create"
          ? await fetch("/api/schedules", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            })
          : await fetch(
              `/api/schedules/${encodeURIComponent(initialSchedule!.id)}`,
              {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
              },
            );

      const data = (await res.json().catch(() => ({}))) as {
        schedule?: ScheduleRecord;
        error?: string;
      };
      if (!res.ok || !data.schedule) {
        setError(data.error ?? t.schedules.saveError);
        return;
      }
      onSaved(data.schedule);
    } catch {
      setError(t.schedules.saveError);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={
          mode === "create"
            ? t.schedules.createScheduleTitle
            : t.schedules.editSchedule
        }
        className="flex h-full w-full max-w-lg flex-col border-l border-line bg-surface shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-line px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-ink">
              {mode === "create"
                ? t.schedules.createScheduleTitle
                : t.schedules.editSchedule}
            </h2>
            <p className="mt-0.5 text-xs text-ink-faint">
              {t.schedules.drawerSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="rounded-md p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
            {error && (
              <p className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text">
                {error}
              </p>
            )}

            <div>
              <label
                htmlFor="schedule-name"
                className="mb-1 block text-xs font-medium text-ink-muted"
              >
                {t.schedules.fieldName}
              </label>
              <input
                id="schedule-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t.schedules.namePlaceholder}
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink placeholder:text-ink-placeholder focus:border-accent focus:outline-none"
                required
                minLength={2}
                maxLength={100}
              />
            </div>

            <div>
              <label
                htmlFor="schedule-query"
                className="mb-1 block text-xs font-medium text-ink-muted"
              >
                {t.schedules.fieldPrompt}
              </label>
              <textarea
                id="schedule-query"
                rows={4}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t.schedules.promptPlaceholder}
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink placeholder:text-ink-placeholder focus:border-accent focus:outline-none"
                required
                minLength={3}
                maxLength={1000}
              />
              <p className="mt-1 text-[10.5px] text-ink-faint">
                Biến có sẵn:{" "}
                <code className="font-mono text-ink-muted">
                  {"{{today}}"} {"{{yesterday}}"} {"{{startDate}}"} {"{{endDate}}"} {"{{timeZone}}"} {"{{runAt}}"}
                </code>
              </p>
            </div>

            <div>
              <label
                htmlFor="schedule-params"
                className="mb-1 block text-xs font-medium text-ink-muted"
              >
                Params (JSON)
              </label>
              <textarea
                id="schedule-params"
                rows={3}
                value={paramsText}
                onChange={(e) => setParamsText(e.target.value)}
                placeholder={'{"topic": "AI", "startDate": "{{yesterday}}"}'}
                className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-placeholder focus:border-accent focus:outline-none"
                spellCheck={false}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="schedule-cron"
                  className="mb-1 block text-xs font-medium text-ink-muted"
                >
                  {t.schedules.fieldCron}
                </label>
                <input
                  id="schedule-cron"
                  value={cronExpression}
                  onChange={(e) => setCronExpression(e.target.value)}
                  placeholder="17 7 * * *"
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs tabular-nums text-ink placeholder:text-ink-placeholder focus:border-accent focus:outline-none"
                  required
                  minLength={9}
                  maxLength={80}
                />
              </div>

              <div>
                <label
                  htmlFor="schedule-timezone"
                  className="mb-1 block text-xs font-medium text-ink-muted"
                >
                  {t.schedules.fieldTimezone}
                </label>
                <select
                  id="schedule-timezone"
                  value={timeZone}
                  onChange={(e) => setTimeZone(e.target.value)}
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  {timeZoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] text-ink-faint">
                {t.schedules.cronPresetsLabel}:
              </span>
              {CRON_PRESETS.map((preset) => (
                <button
                  key={preset.cron}
                  type="button"
                  onClick={() => setCronExpression(preset.cron)}
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] tabular-nums transition-colors ${
                    cronExpression.trim() === preset.cron
                      ? "border-accent-border bg-accent-soft text-accent"
                      : "border-line bg-surface-subtle text-ink-muted hover:border-line-strong hover:text-ink"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="schedule-role"
                  className="mb-1 block text-xs font-medium text-ink-muted"
                >
                  {t.schedules.fieldRole}
                </label>
                <select
                  id="schedule-role"
                  value={role}
                  onChange={(e) =>
                    setRole(e.target.value as ScheduleRecord["role"])
                  }
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs capitalize text-ink focus:border-accent focus:outline-none"
                >
                  <option value="viewer">viewer</option>
                  <option value="product">product</option>
                  <option value="infra">infra</option>
                  <option value="admin">admin</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="schedule-agent"
                  className="mb-1 block text-xs font-medium text-ink-muted"
                >
                  {t.schedules.fieldAgent}
                </label>
                <select
                  id="schedule-agent"
                  value={agentId}
                  onChange={(e) => setAgentId(e.target.value)}
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  <option value="">{t.schedules.fieldAgentDefault}</option>
                  {enabledAgents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="schedule-max-subagents"
                  className="mb-1 block text-xs font-medium text-ink-muted"
                >
                  {t.schedules.fieldMaxSubAgents}
                </label>
                <select
                  id="schedule-max-subagents"
                  value={maxSubAgents}
                  onChange={(e) => setMaxSubAgents(Number(e.target.value))}
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs tabular-nums text-ink focus:border-accent focus:outline-none"
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-line bg-surface-subtle px-3.5 py-2.5">
              <span className="text-xs font-medium text-ink">
                {t.schedules.fieldEnabled}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                onClick={() => setEnabled((v) => !v)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  enabled ? "bg-accent" : "bg-switch-off"
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                    enabled ? "translate-x-4.5" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line bg-surface-subtle px-6 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-line bg-surface px-3.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-4 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t.common.save}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
