"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CalendarClock,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";

type ScheduleItem = {
  id: string;
  name: string;
  query: string;
  cronExpression: string;
  timeZone: string;
  role: "viewer" | "product" | "infra" | "admin";
  maxSubAgents: number;
  enabled: boolean;
  lastRunAt: string | null;
  lastRunId: string | null;
  nextRunAt: string | null;
};

const CRON_PRESETS = [
  { label: "Mỗi ngày 08:00", value: "0 8 * * *" },
  { label: "Thứ 2 08:00", value: "0 8 * * 1" },
  { label: "Mỗi giờ", value: "0 * * * *" },
];

export function SchedulesDrawer({
  open,
  onClose,
  onRunTriggered,
}: {
  open: boolean;
  onClose: () => void;
  onRunTriggered?: (runId: string) => void;
}) {
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [ticking, setTicking] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [cronExpression, setCronExpression] = useState("0 8 * * 1");
  const [timeZone, setTimeZone] = useState("Asia/Ho_Chi_Minh");
  const [role, setRole] = useState<ScheduleItem["role"]>("infra");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const loadSchedules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/schedules", { cache: "no-store" });
      if (!res.ok) throw new Error(`Failed to load schedules (${res.status})`);
      const data = (await res.json()) as { schedules: ScheduleItem[] };
      setSchedules(data.schedules);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể tải danh sách lịch.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      loadSchedules();
    }
  }, [open, loadSchedules]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !query.trim()) return;
    setError(null);
    setInfo(null);
    try {
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          query,
          cronExpression,
          timeZone,
          role,
          maxSubAgents: 3,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Không thể tạo lịch.");
      }
      setName("");
      setQuery("");
      setShowAdd(false);
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lỗi tạo lịch.");
    }
  }

  async function handleToggle(item: ScheduleItem) {
    setBusyId(item.id);
    setError(null);
    try {
      const res = await fetch(`/api/schedules/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !item.enabled }),
      });
      if (res.ok) {
        await loadSchedules();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleTriggerNow(item: ScheduleItem) {
    setBusyId(item.id);
    setError(null);
    try {
      const res = await fetch(`/api/schedules/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ triggerNow: true }),
      });
      if (res.ok) {
        const data = (await res.json()) as { runId: string };
        setInfo(`Đã kích hoạt "${item.name}" → run ${data.runId.slice(0, 8)}…`);
        await loadSchedules();
        onRunTriggered?.(data.runId);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleTick() {
    setTicking(true);
    setError(null);
    setInfo(null);
    try {
      const res = await fetch("/api/schedules/tick", { method: "POST" });
      if (res.ok) {
        const data = (await res.json()) as {
          dueCount: number;
          triggered: Array<{ runId: string }>;
        };
        setInfo(
          data.dueCount === 0
            ? "Không có lịch nào tới hạn lúc này."
            : `Đã kích hoạt ${data.triggered.length} lịch tới hạn.`,
        );
        await loadSchedules();
      }
    } finally {
      setTicking(false);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/schedules/${id}`, { method: "DELETE" });
      if (res.ok) {
        setSchedules((prev) => prev.filter((s) => s.id !== id));
      }
    } finally {
      setBusyId(null);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#14171a]/25 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-[#dededa] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#ecece8] px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-[#0f5c53]" />
              <h2 className="text-sm font-semibold text-[#14171a]">
                Lịch chạy định kỳ
              </h2>
            </div>
            <p className="mt-0.5 text-[11px] text-[#666d74]">
              Tự động tạo run theo cron + múi giờ + RBAC role cố định
            </p>
          </div>
          <button
            id="close-schedules-btn"
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#5c636a] hover:bg-[#f0f0ec] hover:text-[#14171a]"
            aria-label="Đóng Lịch chạy"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 border-b border-[#f0f0ec] bg-[#fafaf8] px-5 py-2.5">
          <button
            id="tick-schedules-btn"
            type="button"
            onClick={handleTick}
            disabled={ticking}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#dededa] bg-white px-2.5 py-1 text-xs font-medium text-[#14171a] hover:bg-[#f0f0ec] disabled:opacity-50"
          >
            {ticking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0f5c53]" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-[#5c636a]" />
            )}
            Check Tick
          </button>
          <button
            id="add-schedule-toggle-btn"
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md bg-[#0f5c53] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#0c4a43]"
          >
            <Plus className="h-3.5 w-3.5" />
            Tạo lịch mới
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {error && (
            <div className="rounded-lg border border-[#e7c4c4] bg-[#fdf4f4] p-3 text-xs text-[#8a2b2b]">
              {error}
            </div>
          )}
          {info && (
            <div className="rounded-lg border border-[#cde7e1] bg-[#edf6f4] p-3 text-xs text-[#0f5c53]">
              {info}
            </div>
          )}

          {showAdd && (
            <form
              onSubmit={handleCreate}
              className="space-y-2.5 rounded-xl border border-[#dededa] bg-[#fafaf8] p-3.5"
            >
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Tên lịch (vd: Báo cáo tuần Infra)"
                className="w-full rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 text-xs focus:outline-none"
              />
              <textarea
                rows={2}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Chủ đề nghiên cứu tự động..."
                className="w-full resize-none rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 text-xs focus:outline-none"
              />
              <div className="flex flex-wrap gap-1.5">
                {CRON_PRESETS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => setCronExpression(p.value)}
                    className="rounded border border-[#dededa] bg-white px-2 py-0.5 text-[10px] text-[#4a5056] hover:border-[#0f5c53]/50"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={cronExpression}
                  onChange={(e) => setCronExpression(e.target.value)}
                  placeholder="0 8 * * 1"
                  className="rounded-md border border-[#dededa] bg-white px-2 py-1.5 font-mono text-[11px] focus:outline-none"
                />
                <input
                  value={timeZone}
                  onChange={(e) => setTimeZone(e.target.value)}
                  placeholder="Asia/Ho_Chi_Minh"
                  className="rounded-md border border-[#dededa] bg-white px-2 py-1.5 font-mono text-[11px] focus:outline-none"
                />
                <select
                  value={role}
                  onChange={(e) =>
                    setRole(e.target.value as ScheduleItem["role"])
                  }
                  className="rounded-md border border-[#dededa] bg-white px-2 py-1.5 font-mono text-[11px] focus:outline-none"
                >
                  <option value="viewer">viewer</option>
                  <option value="product">product</option>
                  <option value="infra">infra</option>
                  <option value="admin">admin</option>
                </select>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="rounded-md px-2.5 py-1 text-xs text-[#5c636a] hover:bg-[#eaeae6]"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-[#0f5c53] px-3 py-1 text-xs font-medium text-white hover:bg-[#0c4a43]"
                >
                  Lưu lịch
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-[#666d74]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#0f5c53]" />
              Đang tải…
            </div>
          ) : schedules.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#dededa] p-8 text-center text-xs text-[#666d74]">
              Chưa có lịch chạy tự động nào.
            </div>
          ) : (
            schedules.map((s) => {
              const isBusy = busyId === s.id;
              return (
                <div
                  key={s.id}
                  className={`rounded-xl border p-3.5 ${
                    s.enabled
                      ? "border-[#0f5c53]/30 bg-[#f4faf8]"
                      : "border-[#ecece8] bg-[#fafaf8]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-[#14171a]">
                        {s.name}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        <span className="rounded border border-[#e4e4e0] bg-white px-1.5 py-0.5 text-[#4a5056]">
                          {s.cronExpression}
                        </span>
                        <span className="rounded bg-[#eaeae6] px-1.5 py-0.5 text-[#4a5056]">
                          {s.timeZone}
                        </span>
                        <span className="rounded bg-[#e6f2ef] px-1.5 py-0.5 uppercase text-[#0f5c53]">
                          {s.role}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={s.enabled}
                      disabled={isBusy}
                      onClick={() => handleToggle(s)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
                        s.enabled ? "bg-[#0f5c53]" : "bg-[#cfd3d7]"
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                          s.enabled ? "translate-x-4.5" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>

                  <p className="mt-2 line-clamp-2 text-xs text-[#4a5056]">
                    {s.query}
                  </p>

                  {s.nextRunAt && (
                    <p className="mt-1.5 font-mono text-[10px] text-[#6f767e]">
                      next: {new Date(s.nextRunAt).toLocaleString("vi-VN", { timeZone: s.timeZone })}
                    </p>
                  )}

                  <div className="mt-3 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleTriggerNow(s)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#dededa] bg-white px-2.5 py-1 text-[11px] font-medium text-[#14171a] hover:bg-[#edf6f4] hover:text-[#0f5c53] disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" />
                      Chạy ngay
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDelete(s.id)}
                      className="rounded p-1 text-[#8a9199] hover:bg-[#faeaea] hover:text-[#9c2b2b]"
                      aria-label="Xóa lịch"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
