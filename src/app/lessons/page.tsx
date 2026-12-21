"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Plus, Trash2, X } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";

type Lesson = {
  id: string;
  domain: string;
  kind: "lesson" | "skill_draft";
  title: string;
  failurePattern: string;
  lessonRule: string;
  status: "draft" | "approved" | "rejected";
};

type Tab = "all" | "draft" | "approved" | "rejected";

export default function LessonsPage() {
  const [items, setItems] = useState<Lesson[]>([]);
  const [tab, setTab] = useState<Tab>("all");
  const [showAdd, setShowAdd] = useState(false);
  const [domain, setDomain] = useState("general");
  const [title, setTitle] = useState("");
  const [failurePattern, setFailurePattern] = useState("");
  const [lessonRule, setLessonRule] = useState("");

  const load = useCallback(async (activeTab: Tab) => {
    const qs = activeTab === "all" ? "" : `?status=${activeTab}`;
    const res = await fetch(`/api/lessons${qs}`, { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { lessons: Lesson[] };
      setItems(data.lessons);
    }
  }, []);

  useEffect(() => {
    load(tab);
  }, [tab, load]);

  async function handleStatus(id: string, status: "approved" | "rejected") {
    await fetch(`/api/lessons/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    await load(tab);
  }

  async function handleDelete(id: string) {
    await fetch(`/api/lessons/${id}`, { method: "DELETE" });
    setItems((prev) => prev.filter((x) => x.id !== id));
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !lessonRule.trim()) return;
    const res = await fetch("/api/lessons", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        domain,
        title,
        failurePattern: failurePattern.trim() || "Manual note",
        lessonRule,
      }),
    });
    if (res.ok) {
      setTitle("");
      setFailurePattern("");
      setLessonRule("");
      setShowAdd(false);
      await load(tab);
    }
  }

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-[#14171a]">
            Lessons
          </h1>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#0f5c53] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0c4a43]"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Lesson
          </button>
        </div>

        <div className="mt-5 inline-flex rounded-md border border-[#e6e8ec] bg-white p-0.5">
          {(["all", "draft", "approved", "rejected"] as const).map((t) => (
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
              {t}
            </button>
          ))}
        </div>

        {showAdd && (
          <form
            onSubmit={handleCreate}
            className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-[#e6e8ec] bg-[#fafbfc] p-4 sm:grid-cols-3"
          >
            <input
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="domain"
              className="rounded-md border border-[#e6e8ec] bg-white px-3 py-2 text-xs focus:outline-none"
            />
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Short title"
              className="rounded-md border border-[#e6e8ec] bg-white px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <input
              value={failurePattern}
              onChange={(e) => setFailurePattern(e.target.value)}
              placeholder="Failure pattern (optional)"
              className="rounded-md border border-[#e6e8ec] bg-white px-3 py-2 text-xs focus:outline-none"
            />
            <input
              value={lessonRule}
              onChange={(e) => setLessonRule(e.target.value)}
              placeholder="Rule to follow on future runs"
              className="rounded-md border border-[#e6e8ec] bg-white px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <div className="sm:col-span-3 flex justify-end">
              <button
                type="submit"
                className="rounded-md bg-[#0f5c53] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0c4a43]"
              >
                Save Draft
              </button>
            </div>
          </form>
        )}

        <div className="mt-4 overflow-hidden rounded-lg border border-[#e6e8ec] bg-white">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#e6e8ec] text-[11px] font-medium uppercase tracking-wider text-[#6b7280]">
                <th className="px-5 py-3">Lesson</th>
                <th className="px-5 py-3">Domain</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eef0f3]">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-5 py-10 text-center text-xs text-[#6b7280]">
                    No lessons found.
                  </td>
                </tr>
              ) : (
                items.map((l) => (
                  <tr key={l.id} className="hover:bg-[#fafbfc]">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-[#14171a]">{l.title}</div>
                      <div className="max-w-md truncate text-xs text-[#6b7280]">
                        {l.lessonRule}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-[#4a5056]">
                      {l.domain}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium uppercase ${
                          l.status === "approved"
                            ? "bg-[#e6f2ef] text-[#0f5c53]"
                            : l.status === "rejected"
                              ? "bg-[#fdf4f4] text-[#8a2b2b]"
                              : "bg-[#fbf4e4] text-[#7a5c1d]"
                        }`}
                      >
                        {l.status}
                      </span>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center justify-end gap-1.5">
                        {l.status !== "approved" && (
                          <button
                            type="button"
                            onClick={() => handleStatus(l.id, "approved")}
                            className="rounded p-1 text-[#0f5c53] hover:bg-[#e6f2ef]"
                            title="Approve"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {l.status !== "rejected" && (
                          <button
                            type="button"
                            onClick={() => handleStatus(l.id, "rejected")}
                            className="rounded p-1 text-[#8a2b2b] hover:bg-[#fdf4f4]"
                            title="Reject"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDelete(l.id)}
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
