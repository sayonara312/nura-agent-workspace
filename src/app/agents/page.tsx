"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";

type AgentProfile = {
  id: string;
  name: string;
  description: string;
  rolePrompt: string;
  modelRole: "orchestrator" | "researcher" | "critic" | "synthesizer";
  tokenBudget: number;
  allowedMcpServers: string[];
  skillIds: string[];
  promptVersion: number;
  enabled: boolean;
  isSystem: boolean;
};

type Skill = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  tags: string[];
  version: number;
  enabled: boolean;
};

export default function AgentsPage() {
  const { t, intlLocale } = useI18n();
  const [tab, setTab] = useState<"agents" | "skills">("agents");
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [showAdd, setShowAdd] = useState(false);

  // Agent form
  const [agentName, setAgentName] = useState("");
  const [agentDesc, setAgentDesc] = useState("");
  const [agentPrompt, setAgentPrompt] = useState("");
  const [agentModelRole, setAgentModelRole] =
    useState<AgentProfile["modelRole"]>("researcher");
  const [agentBudget, setAgentBudget] = useState(6000);
  const [agentServers, setAgentServers] = useState("");

  // Skill form
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillTags, setSkillTags] = useState("");
  const [skillBody, setSkillBody] = useState("");

  const loadAll = useCallback(async () => {
    const [aRes, sRes] = await Promise.all([
      fetch("/api/agents", { cache: "no-store" }),
      fetch("/api/skills", { cache: "no-store" }),
    ]);
    if (aRes.ok) {
      const data = (await aRes.json()) as { agents: AgentProfile[] };
      setAgents(data.agents);
    }
    if (sRes.ok) {
      const data = (await sRes.json()) as { skills: Skill[] };
      setSkills(data.skills);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [aRes, sRes] = await Promise.all([
        fetch("/api/agents", { cache: "no-store" }),
        fetch("/api/skills", { cache: "no-store" }),
      ]);
      if (cancelled) return;
      if (aRes.ok) {
        const data = (await aRes.json()) as { agents: AgentProfile[] };
        if (!cancelled) setAgents(data.agents);
      }
      if (sRes.ok) {
        const data = (await sRes.json()) as { skills: Skill[] };
        if (!cancelled) setSkills(data.skills);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault();
    if (!agentName.trim() || !agentPrompt.trim()) return;
    const servers = agentServers
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await fetch("/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: agentName,
        description: agentDesc.trim() || agentName,
        rolePrompt: agentPrompt,
        modelRole: agentModelRole,
        tokenBudget: agentBudget,
        allowedMcpServers: servers,
      }),
    });
    if (res.ok) {
      setAgentName("");
      setAgentDesc("");
      setAgentPrompt("");
      setAgentServers("");
      setShowAdd(false);
      await loadAll();
    }
  }

  async function handleCreateSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!skillName.trim() || !skillBody.trim()) return;
    const tags = skillTags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const res = await fetch("/api/skills", {
      method: "POST",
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
      setShowAdd(false);
      await loadAll();
    }
  }

  async function toggleAgent(a: AgentProfile) {
    await fetch(`/api/agents/${a.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !a.enabled }),
    });
    await loadAll();
  }

  async function toggleSkill(s: Skill) {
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

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-8 py-8">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {tab === "agents" ? t.agents.titleAgents : t.agents.titleSkills}
          </h1>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            {tab === "agents" ? t.agents.newAgent : t.agents.newSkill}
          </button>
        </div>

        <div className="mt-5 inline-flex rounded-md border border-line bg-surface p-0.5">
          {(["agents", "skills"] as const).map((tabKey) => (
            <button
              key={tabKey}
              type="button"
              onClick={() => {
                setTab(tabKey);
                setShowAdd(false);
              }}
              className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                tab === tabKey
                  ? "bg-surface-sidebar text-ink"
                  : "text-ink-faint hover:text-ink"
              }`}
            >
              {tabKey === "agents" ? t.agents.tabAgents : t.agents.tabSkills}
            </button>
          ))}
        </div>

        {showAdd && tab === "agents" && (
          <form
            onSubmit={handleCreateAgent}
            className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface-subtle p-4 sm:grid-cols-3"
          >
            <input
              value={agentName}
              onChange={(e) => setAgentName(e.target.value)}
              placeholder={t.agents.agentNamePlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none"
            />
            <select
              value={agentModelRole}
              onChange={(e) =>
                setAgentModelRole(e.target.value as AgentProfile["modelRole"])
              }
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none"
            >
              <option value="orchestrator">orchestrator</option>
              <option value="researcher">researcher</option>
              <option value="critic">critic</option>
              <option value="synthesizer">synthesizer</option>
            </select>
            <input
              type="number"
              value={agentBudget}
              onChange={(e) => setAgentBudget(Number(e.target.value))}
              placeholder={t.agents.tokenBudgetPlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs focus:outline-none"
            />
            <input
              value={agentDesc}
              onChange={(e) => setAgentDesc(e.target.value)}
              placeholder={t.agents.agentDescPlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none sm:col-span-2"
            />
            <input
              value={agentServers}
              onChange={(e) => setAgentServers(e.target.value)}
              placeholder={t.agents.mcpServersPlaceholder}
              className="rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs focus:outline-none"
            />
            <textarea
              rows={2}
              value={agentPrompt}
              onChange={(e) => setAgentPrompt(e.target.value)}
              placeholder={t.agents.rolePromptPlaceholder}
              className="resize-none rounded-md border border-line bg-surface px-3 py-2 text-xs focus:outline-none sm:col-span-3"
            />
            <div className="sm:col-span-3 flex justify-end">
              <button
                type="submit"
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
              >
                {t.agents.createAgent}
              </button>
            </div>
          </form>
        )}

        {showAdd && tab === "skills" && (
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
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover"
              >
                {t.agents.createSkill}
              </button>
            </div>
          </form>
        )}

        <div className="mt-4 overflow-hidden rounded-lg border border-line bg-surface">
          {tab === "agents" ? (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                  <th className="px-5 py-3">{t.agents.colAgent}</th>
                  <th className="px-5 py-3">{t.agents.colRole}</th>
                  <th className="px-5 py-3">{t.agents.colBudget}</th>
                  <th className="px-5 py-3">{t.agents.colPrompt}</th>
                  <th className="px-5 py-3 text-right">{t.common.enabled}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {agents.map((a) => (
                  <tr key={a.id} className="hover:bg-surface-subtle">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-ink">{a.name}</div>
                      <div className="font-mono text-[11px] text-ink-faint">
                        {a.id}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-ink-muted">
                      {a.modelRole}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-ink-muted">
                      {a.tokenBudget.toLocaleString(intlLocale)} tok
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-ink-faint">
                      v{a.promptVersion}
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center justify-end gap-2">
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
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left text-sm">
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
                    <td className="px-5 py-3.5 font-mono text-xs text-ink-faint">
                      v{s.version}
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center justify-end gap-2">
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
      </div>
    </WorkspaceShell>
  );
}
