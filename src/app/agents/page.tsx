"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Pencil, Plus, Trash2 } from "lucide-react";
import { PlatformLogo } from "@/app/connections/components/platform-logo";
import type { McpServerSummary } from "@/app/connections/types";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { computeEffectiveMcpAccess } from "@/mastra/auth/effective-mcp";
import { selectSkillsForQuery } from "@/mastra/skills/loader";
import {
  AgentDrawer,
  type AgentProfile,
  type SkillSummary,
} from "./components/agent-drawer";
import { LessonsPanel } from "./components/lessons-panel";
import { PromptsPanel } from "./components/prompts-panel";
import { ToolsPanel } from "./components/tools-panel";

const BLOCK_REASON_LABELS: Record<string, string> = {
  unknown_server: "không tồn tại",
  disabled: "đang tắt",
  missing_env: "thiếu env",
  blocked_by_role: "vượt quyền role",
};

export default function AgentsPage() {
  const { t, intlLocale } = useI18n();
  const [tab, setTab] = useState<"agents" | "prompts" | "skills" | "tools" | "memories">("agents");
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [servers, setServers] = useState<McpServerSummary[]>([]);
  const [showAddSkill, setShowAddSkill] = useState(false);
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [skillPreviewQuery, setSkillPreviewQuery] = useState("");
  const [drawer, setDrawer] = useState<{
    mode: "create" | "edit";
    agent?: AgentProfile | null;
  } | null>(null);

  // Skill form
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillTags, setSkillTags] = useState("");
  const [skillBody, setSkillBody] = useState("");

  const loadAll = useCallback(async () => {
    const [aRes, sRes, mRes] = await Promise.all([
      fetch("/api/agents", { cache: "no-store" }),
      fetch("/api/skills", { cache: "no-store" }),
      fetch("/api/mcp/servers", { cache: "no-store" }),
    ]);
    if (aRes.ok) {
      const data = (await aRes.json()) as { agents: AgentProfile[] };
      setAgents(data.agents);
    }
    if (sRes.ok) {
      const data = (await sRes.json()) as { skills: SkillSummary[] };
      setSkills(data.skills);
    }
    if (mRes.ok) {
      const data = (await mRes.json()) as { servers: McpServerSummary[] };
      setServers(data.servers);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [aRes, sRes, mRes] = await Promise.all([
        fetch("/api/agents", { cache: "no-store" }),
        fetch("/api/skills", { cache: "no-store" }),
        fetch("/api/mcp/servers", { cache: "no-store" }),
      ]);
      if (cancelled) return;
      if (aRes.ok) {
        const data = (await aRes.json()) as { agents: AgentProfile[] };
        if (!cancelled) setAgents(data.agents);
      }
      if (sRes.ok) {
        const data = (await sRes.json()) as { skills: SkillSummary[] };
        if (!cancelled) setSkills(data.skills);
      }
      if (mRes.ok) {
        const data = (await mRes.json()) as { servers: McpServerSummary[] };
        if (!cancelled) setServers(data.servers);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreateSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!skillName.trim() || !skillBody.trim()) return;
    const tags = skillTags
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);
    const url = editingSkillId ? `/api/skills/${editingSkillId}` : "/api/skills";
    const method = editingSkillId ? "PATCH" : "POST";
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: skillName,
        description: skillDesc.trim() || skillName,
        instructions: skillBody,
        tags,
      }),
    });
    if (res.ok) {
      setSkillName("");
      setSkillDesc("");
      setSkillTags("");
      setSkillBody("");
      setEditingSkillId(null);
      setShowAddSkill(false);
      await loadAll();
    }
  }

  function startEditSkill(s: SkillSummary) {
    setEditingSkillId(s.id);
    setSkillName(s.name);
    setSkillDesc(s.description);
    setSkillTags(s.tags.join(", "));
    setSkillBody(s.instructions);
    setShowAddSkill(true);
  }

  async function toggleAgent(a: AgentProfile) {
    await fetch(`/api/agents/${a.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !a.enabled }),
    });
    await loadAll();
  }

  async function toggleSkill(s: SkillSummary) {
    await fetch(`/api/skills/${s.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !s.enabled }),
    });
    await loadAll();
  }

  async function removeAgent(id: string) {
    await fetch(`/api/agents/${id}`, { method: "DELETE" });
    await loadAll();
  }

  async function removeSkill(id: string) {
    await fetch(`/api/skills/${id}`, { method: "DELETE" });
    await loadAll();
  }

  const serverById = new Map(servers.map((s) => [s.id, s]));

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl px-[max(16px,env(safe-area-inset-left,0px))] py-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-ink">
              {tab === "agents"
                ? t.agents.titleAgents
                : tab === "prompts"
                  ? "Prompts (versioning & gate)"
                  : tab === "tools"
                    ? "Tools Registry (Built-in & MCP)"
                    : t.agents.titleSkills}
            </h1>
            <p className="mt-0.5 text-xs text-ink-faint">
              Trung tâm quản lý thống nhất Agents · Prompts · Skills · Tools từ DB/registry thật.
            </p>
          </div>
          {(tab === "agents" || tab === "skills") && (
            <button
              type="button"
              onClick={() => {
                if (tab === "agents") setDrawer({ mode: "create", agent: null });
                else {
                  setEditingSkillId(null);
                  setSkillName("");
                  setSkillDesc("");
                  setSkillTags("");
                  setSkillBody("");
                  setShowAddSkill((v) => !v);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              {tab === "agents" ? t.agents.newAgent : t.agents.newSkill}
            </button>
          )}
        </div>

        <div className="mt-5 inline-flex flex-wrap rounded-md border border-line bg-surface p-0.5">
          {(["agents", "prompts", "skills", "tools", "memories"] as const).map((tabKey) => (
            <button
              key={tabKey}
              type="button"
              onClick={() => {
                setTab(tabKey);
                setShowAddSkill(false);
                setEditingSkillId(null);
              }}
              className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                tab === tabKey
                  ? "bg-surface-sidebar text-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {tabKey === "agents"
                ? t.agents.tabAgents
                : tabKey === "prompts"
                  ? "Prompts"
                  : tabKey === "skills"
                    ? t.agents.tabSkills
                    : tabKey === "tools"
                      ? "Tools"
                      : "Ký ức"}
            </button>
          ))}
        </div>

        {tab === "prompts" && (
          <PromptsPanel agents={agents} onChanged={loadAll} />
        )}

        {tab === "tools" && <ToolsPanel />}

        {tab === "memories" && <LessonsPanel />}

        {showAddSkill && tab === "skills" && (
          <form
            onSubmit={handleCreateSkill}
            className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface-subtle p-4 sm:grid-cols-2"
          >
            <input
              value={skillName}
              onChange={(e) => setSkillName(e.target.value)}
              placeholder={t.agents.skillNamePlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none"
            />
            <input
              value={skillTags}
              onChange={(e) => setSkillTags(e.target.value)}
              placeholder={t.agents.skillTagsPlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs focus:outline-none"
            />
            <input
              value={skillDesc}
              onChange={(e) => setSkillDesc(e.target.value)}
              placeholder={t.agents.skillDescPlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <textarea
              rows={3}
              value={skillBody}
              onChange={(e) => setSkillBody(e.target.value)}
              placeholder={t.agents.skillBodyPlaceholder}
              className="resize-none rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <div className="flex items-center justify-between gap-2 sm:col-span-2">
              <span className="font-mono text-[11px] tabular-nums text-ink-faint">
                Ước tính: ~{Math.ceil(skillBody.trim().length / 4)} tokens / 1250 max (5000 chars)
              </span>
              <div className="flex items-center gap-2">
                {editingSkillId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSkillId(null);
                      setShowAddSkill(false);
                    }}
                    className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink-muted hover:text-ink"
                  >
                    Hủy
                  </button>
                )}
                <button
                  type="submit"
                  className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
                >
                  {editingSkillId ? "Lưu skill" : t.agents.createSkill}
                </button>
              </div>
            </div>
          </form>
        )}

        {tab === "skills" && (
          <div className="mt-4 rounded-lg border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-ink">
                Preview context inject:
              </span>
              <input
                value={skillPreviewQuery}
                onChange={(e) => setSkillPreviewQuery(e.target.value)}
                placeholder="Nhập câu hỏi test (vd: review gitlab mr)..."
                className="min-w-0 flex-1 rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-ink focus:outline-none"
              />
            </div>
            {skillPreviewQuery.trim() && (() => {
              const matched = selectSkillsForQuery(
                skillPreviewQuery,
                skills.map((s) => ({
                  ...s,
                  createdAt: "",
                  updatedAt: "",
                })),
                skills.map((s) => s.id),
              );
              return matched.promptBlock ? (
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded border border-line bg-surface-subtle p-2.5 font-mono text-[11px] text-ink">
                  {matched.promptBlock}
                </pre>
              ) : (
                <p className="mt-2 text-xs text-ink-faint">
                  Không có skill nào khớp từ khóa (0 token inject).
                </p>
              );
            })()}
          </div>
        )}

        {(tab === "agents" || tab === "skills") && (
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface">
          {tab === "agents" ? (
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  <th className="px-5 py-3">{t.agents.colAgent}</th>
                  <th className="px-4 py-3">{t.agents.colRole}</th>
                  <th className="px-4 py-3">Kết nối MCP hiệu lực (admin)</th>
                  <th className="px-4 py-3">{t.agents.colBudget}</th>
                  <th className="px-4 py-3">{t.agents.colPrompt}</th>
                  <th className="px-5 py-3 text-right">{t.common.enabled}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {agents.map((a) => {
                  const access = computeEffectiveMcpAccess({
                    requestedServers: a.allowedMcpServers,
                    registeredServers: servers,
                    role: "admin",
                  });

                  return (
                    <tr key={a.id} className="hover:bg-surface-subtle">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-ink">{a.name}</div>
                        <div className="font-mono text-[11px] text-ink-faint">
                          {a.id}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-ink-muted">
                        {a.modelRole}
                      </td>
                      <td className="px-4 py-3.5">
                        {a.allowedMcpServers.length === 0 ? (
                          <span className="text-xs text-ink-faint">Chỉ Web search</span>
                        ) : (
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {access.effectiveServerIds.map((sid) => {
                                const srv = serverById.get(sid);
                                return (
                                  <span
                                    key={sid}
                                    className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface-subtle px-2 py-0.5 text-[11px] text-ink"
                                  >
                                    {srv && (
                                      <PlatformLogo
                                        platform={srv.platform}
                                        size="sm"
                                      />
                                    )}
                                    <span className="font-mono">{sid}</span>
                                  </span>
                                );
                              })}
                              {access.effectiveServerIds.length === 0 &&
                                access.blocked.length === 0 && (
                                  <span className="text-xs text-ink-faint">
                                    0 kết nối sẵn sàng
                                  </span>
                                )}
                            </div>
                            {access.blocked.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {access.blocked.map((b) => (
                                  <span
                                    key={`${b.id}-${b.reason}`}
                                    className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 dark:text-amber-300"
                                  >
                                    <AlertTriangle className="h-2.5 w-2.5" />
                                    {b.id}: {BLOCK_REASON_LABELS[b.reason] ?? b.reason}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs tabular-nums text-ink-muted">
                        {a.tokenBudget.toLocaleString(intlLocale)} tok
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs tabular-nums text-ink-faint">
                        v{a.promptVersion}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setDrawer({ mode: "edit", agent: a })}
                            aria-label={`Sửa ${a.name}`}
                            className="rounded p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={a.enabled}
                            onClick={() => toggleAgent(a)}
                            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                              a.enabled ? "bg-accent" : "bg-switch-off"
                            }`}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                a.enabled ? "translate-x-4.5" : "translate-x-1"
                              }`}
                            />
                          </button>
                          {!a.isSystem && (
                            <button
                              type="button"
                              onClick={() => removeAgent(a.id)}
                              className="rounded p-1 text-ink-placeholder hover:text-danger-hover"
                              title={t.agents.deleteAgent}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  <th className="px-5 py-3">{t.agents.colSkill}</th>
                  <th className="px-5 py-3">{t.agents.colTags}</th>
                  <th className="px-5 py-3">{t.agents.colVersion}</th>
                  <th className="px-5 py-3 text-right">{t.common.enabled}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {skills.map((s) => (
                  <tr key={s.id} className="hover:bg-surface-subtle">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-ink">{s.name}</div>
                      <div className="max-w-md truncate text-xs text-ink-faint">
                        {s.description}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex flex-wrap gap-1">
                        {s.tags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ink-muted"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs tabular-nums text-ink-faint">
                      v{s.version}
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center justify-end gap-2">
                        <span className="font-mono text-[10px] tabular-nums text-ink-faint">
                          ~{Math.ceil(s.instructions.length / 4)} tok
                        </span>
                        <button
                          type="button"
                          onClick={() => startEditSkill(s)}
                          aria-label={`Sửa ${s.name}`}
                          className="rounded p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={s.enabled}
                          onClick={() => toggleSkill(s)}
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
                          onClick={() => removeSkill(s.id)}
                          className="rounded p-1 text-ink-placeholder hover:text-danger-hover"
                          title={t.agents.deleteSkill}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        )}
      </div>

      {drawer && (
        <AgentDrawer
          mode={drawer.mode}
          initialAgent={drawer.agent}
          servers={servers}
          skills={skills}
          onClose={() => setDrawer(null)}
          onSaved={async () => {
            setDrawer(null);
            await loadAll();
          }}
        />
      )}
    </WorkspaceShell>
  );
}
