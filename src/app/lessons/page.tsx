"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Plus, Trash2, X } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";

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
  const { t } = useI18n();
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
    let cancelled = false;
    const qs = tab === "all" ? "" : `?status=${tab}`;
    void (async () => {
      const res = await fetch(`/api/lessons${qs}`, { cache: "no-store" });
      if (res.ok && !cancelled) {
        const data = (await res.json()) as { lessons: Lesson[] };
        if (!cancelled) setItems(data.lessons);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab]);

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
        failurePattern: failurePattern.trim() || t.lessons.manualNote,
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
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {t.lessons.title}
          </h1>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            {t.lessons.addLesson}
          </button>
        </div>

        <div className="mt-5 inline-flex rounded-md border border-line bg-surface p-0.5">
          {(["all", "draft", "approved", "rejected"] as const).map((tabKey) => (
            <button
              key={tabKey}
              type="button"
              onClick={() => setTab(tabKey)}
              className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                tab === tabKey
                  ? "bg-surface-sidebar text-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {tabKey === "all"
                ? t.lessons.tabAll
                : tabKey === "draft"
                  ? t.lessons.tabDraft
                  : tabKey === "approved"
                    ? t.lessons.tabApproved
                    : t.lessons.tabRejected}
            </button>
          ))}
        </div>

        {showAdd && (
          <form
            onSubmit={handleCreate}
            className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface-subtle p-4 sm:grid-cols-3"
          >
            <input
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder={t.lessons.domainPlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none"
            />
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t.lessons.titlePlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <input
              value={failurePattern}
              onChange={(e) => setFailurePattern(e.target.value)}
              placeholder={t.lessons.failurePatternPlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none"
            />
            <input
              value={lessonRule}
              onChange={(e) => setLessonRule(e.target.value)}
              placeholder={t.lessons.lessonRulePlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <div className="sm:col-span-3 flex justify-end">
              <button
                type="submit"
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
              >
                {t.lessons.saveDraft}
              </button>
            </div>
          </form>
        )}

        <div className="mt-4 overflow-hidden rounded-lg border border-line bg-surface">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3">{t.lessons.colLesson}</th>
                <th className="px-5 py-3">{t.lessons.colDomain}</th>
                <th className="px-5 py-3">{t.common.status}</th>
                <th className="px-5 py-3 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-5 py-10 text-center text-xs text-ink-faint">
                    {t.lessons.empty}
                  </td>
                </tr>
              ) : (
                items.map((l) => (
                  <tr key={l.id} className="hover:bg-surface-subtle">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-ink">{l.title}</div>
                      <div className="max-w-md truncate text-xs text-ink-faint">
                        {l.lessonRule}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-ink-muted">
                      {l.domain}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium uppercase ${
                          l.status === "approved"
                            ? "bg-accent-soft text-accent"
                            : l.status === "rejected"
                              ? "bg-danger-soft text-danger-text"
                              : "bg-warn-soft text-warn-text"
                        }`}
                      >
                        {l.status === "approved"
                          ? t.lessons.statusApproved
                          : l.status === "rejected"
                            ? t.lessons.statusRejected
                            : t.lessons.statusDraft}
                      </span>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center justify-end gap-1.5">
                        {l.status !== "approved" && (
                          <button
                            type="button"
                            onClick={() => handleStatus(l.id, "approved")}
                            className="rounded p-1 text-accent hover:bg-accent-soft"
                            title={t.common.approve}
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {l.status !== "rejected" && (
                          <button
                            type="button"
                            onClick={() => handleStatus(l.id, "rejected")}
                            className="rounded p-1 text-danger-text hover:bg-danger-soft"
                            title={t.common.reject}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDelete(l.id)}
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
