"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  Check,
  Loader2,
  Plus,
  Trash2,
  X,
  XCircle,
} from "lucide-react";

type Lesson = {
  id: string;
  domain: string;
  kind: "lesson" | "skill_draft";
  title: string;
  failurePattern: string;
  lessonRule: string;
  status: "draft" | "approved" | "rejected";
  sourceRunId: string | null;
  createdAt: string;
};

type FilterTab = "all" | "draft" | "approved" | "rejected";

export function LessonsDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [filter, setFilter] = useState<FilterTab>("all");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [domain, setDomain] = useState("general");
  const [kind, setKind] = useState<"lesson" | "skill_draft">("lesson");
  const [title, setTitle] = useState("");
  const [failurePattern, setFailurePattern] = useState("");
  const [lessonRule, setLessonRule] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const loadLessons = useCallback(async (tab: FilterTab) => {
    setLoading(true);
    try {
      const qs = tab === "all" ? "" : `?status=${tab}`;
      const res = await fetch(`/api/lessons${qs}`, { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { lessons: Lesson[] };
        setLessons(data.lessons);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      loadLessons(filter);
    }
  }, [open, filter, loadLessons]);

  async function handleStatus(
    id: string,
    status: "draft" | "approved" | "rejected",
  ) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/lessons/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        await loadLessons(filter);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/lessons/${id}`, { method: "DELETE" });
      if (res.ok) {
        setLessons((prev) => prev.filter((l) => l.id !== id));
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !failurePattern.trim() || !lessonRule.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/lessons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain,
          kind,
          title,
          failurePattern,
          lessonRule,
        }),
      });
      if (res.ok) {
        setTitle("");
        setFailurePattern("");
        setLessonRule("");
        setShowAdd(false);
        await loadLessons(filter);
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#14171a]/25 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-[#dededa] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#ecece8] px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-[#0f5c53]" />
              <h2 className="text-sm font-semibold text-[#14171a]">
                Agent Lessons & Skill Drafts
              </h2>
            </div>
            <p className="mt-0.5 text-[11px] text-[#666d74]">
              Chỉ các mục <span className="font-mono font-medium">approved</span> mới được nạp vào context agent
            </p>
          </div>
          <button
            id="close-lessons-btn"
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#5c636a] hover:bg-[#f0f0ec] hover:text-[#14171a]"
            aria-label="Đóng Lessons"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 border-b border-[#f0f0ec] bg-[#fafaf8] px-5 py-2.5">
          <div className="flex gap-1">
            {(["all", "draft", "approved", "rejected"] as FilterTab[]).map(
              (tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={`rounded-md px-2 py-1 font-mono text-[10px] uppercase transition-colors ${
                    filter === tab
                      ? "bg-[#0f5c53] text-white"
                      : "text-[#5c636a] hover:bg-[#eaeae6]"
                  }`}
                >
                  {tab}
                </button>
              ),
            )}
          </div>
          <button
            id="add-lesson-toggle-btn"
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-[#dededa] bg-white px-2.5 py-1 text-xs font-medium text-[#14171a] hover:bg-[#f0f0ec]"
          >
            <Plus className="h-3.5 w-3.5" />
            Thêm bài học
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {showAdd && (
            <form
              onSubmit={handleCreate}
              className="space-y-2.5 rounded-xl border border-[#dededa] bg-[#fafaf8] p-3.5"
            >
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  placeholder="domain (vd: gitlab-local-2)"
                  className="rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 text-xs focus:outline-none"
                />
                <select
                  value={kind}
                  onChange={(e) =>
                    setKind(e.target.value as "lesson" | "skill_draft")
                  }
                  className="rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 text-xs focus:outline-none"
                >
                  <option value="lesson">lesson</option>
                  <option value="skill_draft">skill_draft</option>
                </select>
              </div>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Tiêu đề ngắn gọn..."
                className="w-full rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 text-xs focus:outline-none"
              />
              <input
                value={failurePattern}
                onChange={(e) => setFailurePattern(e.target.value)}
                placeholder="Lỗi đã gặp (failure pattern)..."
                className="w-full rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 text-xs focus:outline-none"
              />
              <textarea
                rows={2}
                value={lessonRule}
                onChange={(e) => setLessonRule(e.target.value)}
                placeholder="Quy tắc cần áp dụng cho các lần chạy sau..."
                className="w-full resize-none rounded-md border border-[#dededa] bg-white px-2.5 py-1.5 text-xs focus:outline-none"
              />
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
                  disabled={submitting}
                  className="rounded-md bg-[#0f5c53] px-3 py-1 text-xs font-medium text-white hover:bg-[#0c4a43] disabled:opacity-50"
                >
                  Lưu Draft
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-[#666d74]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#0f5c53]" />
              Đang tải…
            </div>
          ) : lessons.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#dededa] p-8 text-center text-xs text-[#666d74]">
              Chưa có bài học nào trong mục này.
            </div>
          ) : (
            lessons.map((l) => {
              const isBusy = busyId === l.id;
              return (
                <div
                  key={l.id}
                  className="rounded-xl border border-[#ecece8] bg-[#fafaf8] p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        <span
                          className={`rounded px-1.5 py-0.5 uppercase font-medium ${
                            l.status === "approved"
                              ? "bg-[#e6f2ef] text-[#0f5c53]"
                              : l.status === "rejected"
                                ? "bg-[#fdf4f4] text-[#8a2b2b]"
                                : "bg-[#fbf4e4] text-[#7a5c1d]"
                          }`}
                        >
                          {l.status}
                        </span>
                        <span className="rounded bg-white border border-[#e4e4e0] px-1.5 py-0.5 text-[#4a5056]">
                          {l.domain}
                        </span>
                        <span className="rounded bg-[#eaeae6] px-1.5 py-0.5 text-[#4a5056]">
                          {l.kind}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs font-semibold text-[#14171a]">
                        {l.title}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDelete(l.id)}
                      className="shrink-0 rounded p-1 text-[#8a9199] hover:bg-[#faeaea] hover:text-[#9c2b2b]"
                      aria-label="Xóa bài học"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <p className="mt-1.5 text-[11px] text-[#6f767e]">
                    <span className="font-medium text-[#4a5056]">Lỗi:</span>{" "}
                    {l.failurePattern}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[#2b3035]">
                    <span className="font-medium text-[#0f5c53]">Quy tắc:</span>{" "}
                    {l.lessonRule}
                  </p>

                  <div className="mt-3 flex items-center gap-2">
                    {l.status !== "approved" && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleStatus(l.id, "approved")}
                        className="inline-flex items-center gap-1 rounded-md bg-[#0f5c53] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#0c4a43] disabled:opacity-50"
                      >
                        <Check className="h-3 w-3" />
                        Approve
                      </button>
                    )}
                    {l.status !== "rejected" && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleStatus(l.id, "rejected")}
                        className="inline-flex items-center gap-1 rounded-md border border-[#dededa] bg-white px-2.5 py-1 text-[11px] font-medium text-[#5c636a] hover:bg-[#fdf4f4] hover:text-[#8a2b2b] disabled:opacity-50"
                      >
                        <XCircle className="h-3 w-3" />
                        Reject
                      </button>
                    )}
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
