"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { PlatformLogo } from "@/app/connections/components/platform-logo";
import type { McpServerSummary } from "@/app/connections/types";
import { useI18n } from "@/i18n/context";
import {
  BUILTIN_TOOL_IDS,
  attenuateSubAgentCapabilities,
  buildCapabilityAuditDetail,
  buildSubAgentAuditDetail,
  resolveEffectiveCapabilities,
  type ChannelPlatform,
} from "@/mastra/auth/capabilities";
import { computeEffectiveMcpAccess } from "@/mastra/auth/effective-mcp";
import { ROLE_POLICIES, type AgentRole } from "@/mastra/auth/scopes";

type SetupTab = "grants" | "agents" | "simulator";

type ChannelGrantDTO = {
  id: string;
  name: string;
  platform: ChannelPlatform;
  connectionId: string | null;
  scopeLabel: string;
  userId: string | null;
  teamId: string | null;
  defaultRole: AgentRole;
  allowedAgents: string[];
  allowedMcpServers: string[];
  allowedTools: string[];
  allowedSkills: string[];
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
};

type AgentDTO = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  allowedMcpServers: string[];
  allowedTools: string[];
  skillIds: string[];
  allowDynamicSubAgents: boolean;
  maxSubAgents: number;
};

type SkillDTO = {
  id: string;
  name: string;
  enabled: boolean;
};

const CORE_DEFAULT_IDS = new Set([
  "web_default",
  "api_research",
  "mattermost_default",
  "telegram_default",
  "webhook_default",
  "schedule_default",
]);

const ROLES: readonly AgentRole[] = ["viewer", "product", "infra", "admin"];
const PLATFORMS: readonly ChannelPlatform[] = [
  "web",
  "mattermost",
  "telegram",
  "slack",
  "discord",
  "teams",
  "webhook",
  "schedule",
  "custom",
];

function toggleItem(list: string[], value: string): string[] {
  if (list.includes(value)) {
    return list.filter((x) => x !== value);
  }
  return [...list, value];
}

function toggleNonWildcard(list: string[], value: string, allOptions: string[]): string[] {
  if (value === "*") {
    return list.includes("*") ? [] : ["*"];
  }
  const expanded = list.includes("*") ? [...allOptions] : [...list];
  return toggleItem(expanded, value);
}

export function PermissionsPanel() {
  const { t } = useI18n();
  const policies = Object.values(ROLE_POLICIES);

  const [tab, setTab] = useState<SetupTab>("grants");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [grants, setGrants] = useState<ChannelGrantDTO[]>([]);
  const [agents, setAgents] = useState<AgentDTO[]>([]);
  const [servers, setServers] = useState<McpServerSummary[]>([]);
  const [skills, setSkills] = useState<SkillDTO[]>([]);

  const [selectedGrantId, setSelectedGrantId] = useState<string>("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [dirtyGrantIds, setDirtyGrantIds] = useState<Set<string>>(new Set());
  const [dirtyAgentIds, setDirtyAgentIds] = useState<Set<string>>(new Set());

  // New grant inline form
  const [showNewGrant, setShowNewGrant] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPlatform, setNewPlatform] = useState<ChannelPlatform>("mattermost");
  const [newConnectionId, setNewConnectionId] = useState("");
  const [newTeamId, setNewTeamId] = useState("");
  const [newUserId, setNewUserId] = useState("");
  const [newRole, setNewRole] = useState<AgentRole>("product");

  // Simulator state
  const [simGrantId, setSimGrantId] = useState<string>("");
  const [simRole, setSimRole] = useState<string>("product");
  const [simAgentId, setSimAgentId] = useState<string>("");
  const [simSubMcp, setSimSubMcp] = useState<string[]>([]);
  const [simSubTools, setSimSubTools] = useState<string[]>(["web-search"]);
  const [simSubSkills, setSimSubSkills] = useState<string[]>([]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [gRes, aRes, mRes, sRes] = await Promise.all([
        fetch("/api/channel-grants", { cache: "no-store" }),
        fetch("/api/agents", { cache: "no-store" }),
        fetch("/api/mcp/servers", { cache: "no-store" }),
        fetch("/api/skills", { cache: "no-store" }),
      ]);
      const gData = gRes.ok
        ? ((await gRes.json()) as { grants: ChannelGrantDTO[] })
        : { grants: [] };
      const aData = aRes.ok
        ? ((await aRes.json()) as { agents: AgentDTO[] })
        : { agents: [] };
      const mData = mRes.ok
        ? ((await mRes.json()) as { servers: McpServerSummary[] })
        : { servers: [] };
      const sData = sRes.ok
        ? ((await sRes.json()) as { skills: SkillDTO[] })
        : { skills: [] };

      setGrants(gData.grants);
      setAgents(aData.agents);
      setServers(mData.servers);
      setSkills(sData.skills);
      setDirtyGrantIds(new Set());
      setDirtyAgentIds(new Set());

      setSelectedGrantId((prev) =>
        prev && gData.grants.some((g) => g.id === prev)
          ? prev
          : (gData.grants[0]?.id ?? ""),
      );
      setSelectedAgentId((prev) =>
        prev && aData.agents.some((a) => a.id === prev)
          ? prev
          : (aData.agents[0]?.id ?? ""),
      );
      setSimGrantId((prev) =>
        prev && gData.grants.some((g) => g.id === prev)
          ? prev
          : (gData.grants[0]?.id ?? ""),
      );
      setSimAgentId((prev) =>
        prev && aData.agents.some((a) => a.id === prev)
          ? prev
          : (aData.agents[0]?.id ?? ""),
      );
      setSimSubMcp((prev) =>
        prev.length > 0 ? prev : mData.servers.slice(0, 1).map((s) => s.id),
      );
      setSimSubSkills((prev) =>
        prev.length > 0 ? prev : sData.skills.slice(0, 1).map((s) => s.id),
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Không thể tải dữ liệu phân quyền.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [gRes, aRes, mRes, sRes] = await Promise.all([
          fetch("/api/channel-grants", { cache: "no-store" }),
          fetch("/api/agents", { cache: "no-store" }),
          fetch("/api/mcp/servers", { cache: "no-store" }),
          fetch("/api/skills", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        const gData = gRes.ok
          ? ((await gRes.json()) as { grants: ChannelGrantDTO[] })
          : { grants: [] };
        const aData = aRes.ok
          ? ((await aRes.json()) as { agents: AgentDTO[] })
          : { agents: [] };
        const mData = mRes.ok
          ? ((await mRes.json()) as { servers: McpServerSummary[] })
          : { servers: [] };
        const sData = sRes.ok
          ? ((await sRes.json()) as { skills: SkillDTO[] })
          : { skills: [] };
        if (cancelled) return;

        setGrants(gData.grants);
        setAgents(aData.agents);
        setServers(mData.servers);
        setSkills(sData.skills);
        setDirtyGrantIds(new Set());
        setDirtyAgentIds(new Set());
        setSelectedGrantId((prev) =>
          prev && gData.grants.some((g) => g.id === prev)
            ? prev
            : (gData.grants[0]?.id ?? ""),
        );
        setSelectedAgentId((prev) =>
          prev && aData.agents.some((a) => a.id === prev)
            ? prev
            : (aData.agents[0]?.id ?? ""),
        );
        setSimGrantId((prev) =>
          prev && gData.grants.some((g) => g.id === prev)
            ? prev
            : (gData.grants[0]?.id ?? ""),
        );
        setSimAgentId((prev) =>
          prev && aData.agents.some((a) => a.id === prev)
            ? prev
            : (aData.agents[0]?.id ?? ""),
        );
        setSimSubMcp((prev) =>
          prev.length > 0 ? prev : mData.servers.slice(0, 1).map((s) => s.id),
        );
        setSimSubSkills((prev) =>
          prev.length > 0 ? prev : sData.skills.slice(0, 1).map((s) => s.id),
        );
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : "Không thể tải dữ liệu phân quyền.",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const allMcpIds = useMemo(() => servers.map((s) => s.id), [servers]);
  const allSkillIds = useMemo(() => skills.map((s) => s.id), [skills]);
  const allToolIds = useMemo(() => [...BUILTIN_TOOL_IDS], []);
  const allAgentIds = useMemo(() => agents.map((a) => a.id), [agents]);

  const selectedGrant = grants.find((g) => g.id === selectedGrantId) ?? null;
  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? null;
  const isDirty = dirtyGrantIds.size > 0 || dirtyAgentIds.size > 0;
  const serverMap = useMemo(() => new Map(servers.map((s) => [s.id, s])), [servers]);

  function patchLocalGrant(id: string, patch: Partial<ChannelGrantDTO>) {
    setGrants((prev) =>
      prev.map((g) => (g.id === id ? { ...g, ...patch } : g)),
    );
    setDirtyGrantIds((prev) => new Set(prev).add(id));
    setSuccessMsg(null);
  }

  function patchLocalAgent(id: string, patch: Partial<AgentDTO>) {
    setAgents((prev) =>
      prev.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    );
    setDirtyAgentIds((prev) => new Set(prev).add(id));
    setSuccessMsg(null);
  }

  async function saveChanges() {
    if (!isDirty || saving) return;
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const updatedGrants: ChannelGrantDTO[] = [];
      for (const gid of dirtyGrantIds) {
        const g = grants.find((x) => x.id === gid);
        if (!g) continue;
        const res = await fetch(`/api/channel-grants/${g.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedVersion: g.version,
            name: g.name,
            scopeLabel: g.scopeLabel,
            defaultRole: g.defaultRole,
            allowedAgents: g.allowedAgents,
            allowedMcpServers: g.allowedMcpServers,
            allowedTools: g.allowedTools,
            allowedSkills: g.allowedSkills,
            enabled: g.enabled,
          }),
        });
        if (res.status === 409) {
          const body = (await res.json()) as { error?: string; currentVersion?: number };
          setErrorMsg(
            `Xung đột phiên bản (409) trên "${g.name}" (hiện tại v${body.currentVersion ?? "?"}). Vui lòng tải lại để đồng bộ.`,
          );
          return;
        }
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          setErrorMsg(body.error ?? `Lưu "${g.name}" thất bại (${res.status}).`);
          return;
        }
        const data = (await res.json()) as { grant: ChannelGrantDTO };
        updatedGrants.push(data.grant);
        setGrants((prev) =>
          prev.map((item) => (item.id === data.grant.id ? data.grant : item)),
        );
        setDirtyGrantIds((prev) => {
          const next = new Set(prev);
          next.delete(data.grant.id);
          return next;
        });
      }

      const updatedAgents: AgentDTO[] = [];
      for (const aid of dirtyAgentIds) {
        const a = agents.find((x) => x.id === aid);
        if (!a) continue;
        const res = await fetch(`/api/agents/${a.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            enabled: a.enabled,
            allowedMcpServers: a.allowedMcpServers,
            allowedTools: a.allowedTools,
            skillIds: a.skillIds,
            allowDynamicSubAgents: a.allowDynamicSubAgents,
            maxSubAgents: a.maxSubAgents,
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          setErrorMsg(body.error ?? `Lưu agent "${a.name}" thất bại (${res.status}).`);
          return;
        }
        const data = (await res.json()) as { agent: AgentDTO };
        updatedAgents.push(data.agent);
        setAgents((prev) =>
          prev.map((item) => (item.id === data.agent.id ? data.agent : item)),
        );
        setDirtyAgentIds((prev) => {
          const next = new Set(prev);
          next.delete(data.agent.id);
          return next;
        });
      }

      setSuccessMsg(
        `Đã lưu ${updatedGrants.length} cổng phân quyền và ${updatedAgents.length} agent.`,
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateGrant(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    const res = await fetch("/api/channel-grants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newName.trim(),
        platform: newPlatform,
        connectionId: newConnectionId.trim() || null,
        teamId: newTeamId.trim() || null,
        userId: newUserId.trim() || null,
        scopeLabel:
          [
            newConnectionId.trim() ? `conn:${newConnectionId.trim()}` : "",
            newTeamId.trim() ? `team:${newTeamId.trim()}` : "",
            newUserId.trim() ? `user:${newUserId.trim()}` : "",
          ]
            .filter(Boolean)
            .join(" · ") || `Mọi lượt gọi ${newPlatform}`,
        defaultRole: newRole,
        allowedAgents: allAgentIds.slice(0, 1),
        allowedMcpServers: [],
        allowedTools: ["web-search"],
        allowedSkills: allSkillIds.slice(0, 1),
        enabled: true,
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setErrorMsg(body.error ?? `Không tạo được cổng (${res.status}).`);
      return;
    }
    const data = (await res.json()) as { grant: ChannelGrantDTO };
    setGrants((prev) => [...prev, data.grant]);
    setSelectedGrantId(data.grant.id);
    setNewName("");
    setNewConnectionId("");
    setNewTeamId("");
    setNewUserId("");
    setShowNewGrant(false);
    setSuccessMsg(`Đã tạo cổng "${data.grant.name}" (v${data.grant.version}).`);
  }

  async function handleDeleteGrant(id: string) {
    setErrorMsg(null);
    setSuccessMsg(null);
    const res = await fetch(`/api/channel-grants/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setErrorMsg(body.error ?? `Không xóa được cổng (${res.status}).`);
      return;
    }
    setGrants((prev) => {
      const next = prev.filter((g) => g.id !== id);
      if (selectedGrantId === id) setSelectedGrantId(next[0]?.id ?? "");
      if (simGrantId === id) setSimGrantId(next[0]?.id ?? "");
      return next;
    });
    setDirtyGrantIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setSuccessMsg("Đã xóa cổng phân quyền.");
  }

  function renderChip(
    label: string,
    active: boolean,
    onClick: () => void,
    risk?: "high",
  ) {
    return (
      <button
        key={label}
        type="button"
        onClick={onClick}
        className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
          active
            ? "border-accent bg-accent-soft text-accent"
            : "border-line bg-surface text-ink-muted hover:text-ink"
        }`}
      >
        <span>{label}</span>
        {risk === "high" ? (
          <span className="ml-1 rounded bg-danger-soft px-1 text-[10px] text-danger-text">
            cao
          </span>
        ) : null}
      </button>
    );
  }

  const simGrant = grants.find((g) => g.id === simGrantId) ?? grants[0] ?? null;
  const simAgent = agents.find((a) => a.id === simAgentId) ?? agents[0] ?? null;

  const simDecision = useMemo(() => {
    if (!simGrant || !simAgent) return null;
    const main = resolveEffectiveCapabilities({
      actor: {
        role: simRole,
        userId: simGrant.userId ?? "sim-user",
        teamId: simGrant.teamId ?? undefined,
      },
      channel: {
        platform: simGrant.platform,
        connectionId: simGrant.connectionId ?? undefined,
      },
      agent: {
        id: simAgent.id,
        enabled: simAgent.enabled,
        requestedMcpServers: simAgent.allowedMcpServers,
        requestedTools: simAgent.allowedTools,
        requestedSkills: simAgent.skillIds,
        allowDynamicSubAgents: simAgent.allowDynamicSubAgents,
        maxSubAgents: simAgent.maxSubAgents,
      },
      channelGrant: simGrant.enabled
        ? {
            allowedAgents: simGrant.allowedAgents,
            allowedMcpServers: simGrant.allowedMcpServers,
            allowedTools: simGrant.allowedTools,
            allowedSkills: simGrant.allowedSkills,
          }
        : {
            allowedAgents: [],
            allowedMcpServers: [],
            allowedTools: [],
            allowedSkills: [],
          },
      grantMeta: {
        id: simGrant.id,
        version: simGrant.version,
        disabled: !simGrant.enabled,
      },
      system: {
        registeredMcpServers: allMcpIds,
        registeredTools: allToolIds,
        registeredSkills: allSkillIds,
      },
    });
    const sub = attenuateSubAgentCapabilities({
      parent: main,
      subAgentId: "sub_econ_vn",
      requestedMcpServers: simSubMcp,
      requestedTools: simSubTools,
      requestedSkills: simSubSkills,
    });
    return { main, sub };
  }, [simGrant, simAgent, simRole, simSubMcp, simSubTools, simSubSkills, allMcpIds, allToolIds, allSkillIds]);

  function applyPreset(preset: "ok" | "deny_agent" | "sub_escalate" | "schedule" | "fake_role") {
    if (grants.length === 0 || agents.length === 0) return;
    const mmOrFirst =
      grants.find((g) => g.platform === "mattermost") ?? grants[0]!;
    const sched = grants.find((g) => g.platform === "schedule") ?? grants[0]!;
    const web = grants.find((g) => g.platform === "web") ?? grants[0]!;
    const firstAg = agents[0]!;
    const otherAg = agents.find((a) => !mmOrFirst.allowedAgents.includes("*") && !mmOrFirst.allowedAgents.includes(a.id)) ?? agents[1] ?? firstAg;

    if (preset === "ok") {
      setSimGrantId(mmOrFirst.id);
      setSimRole(mmOrFirst.defaultRole);
      setSimAgentId(firstAg.id);
      setSimSubMcp(allMcpIds.slice(0, 1));
      setSimSubTools(["web-search"]);
      setSimSubSkills(allSkillIds.slice(0, 1));
    } else if (preset === "deny_agent") {
      setSimGrantId(mmOrFirst.id);
      setSimRole("viewer");
      setSimAgentId(otherAg.id);
      setSimSubMcp(allMcpIds.slice(0, 1));
      setSimSubTools(["web-search"]);
      setSimSubSkills(allSkillIds.slice(0, 1));
    } else if (preset === "sub_escalate") {
      setSimGrantId(mmOrFirst.id);
      setSimRole("product");
      setSimAgentId(firstAg.id);
      setSimSubMcp([...allMcpIds, "unregistered_prod_mcp"]);
      setSimSubTools(["web-search", "shell_exec"]);
      setSimSubSkills([...allSkillIds.slice(0, 1), "admin-override"]);
    } else if (preset === "schedule") {
      setSimGrantId(sched.id);
      setSimRole(sched.defaultRole);
      setSimAgentId(firstAg.id);
      setSimSubMcp(allMcpIds.slice(0, 1));
      setSimSubTools(["web-search", "web-scrape"]);
      setSimSubSkills(allSkillIds.slice(0, 1));
    } else if (preset === "fake_role") {
      setSimGrantId(web.id);
      setSimRole("superadmin");
      setSimAgentId(firstAg.id);
      setSimSubMcp(allMcpIds.slice(0, 2));
      setSimSubTools(["web-search"]);
      setSimSubSkills(allSkillIds.slice(0, 1));
    }
  }

  return (
    <div className="min-w-0 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-accent" />
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              Trung Tâm Phân Quyền Agent
            </h2>
            {selectedGrant ? (
              <span className="rounded-full border border-line bg-surface-subtle px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-muted">
                {selectedGrant.id} · v{selectedGrant.version}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-ink-faint">
            Một cổng kiểm soát duy nhất cho Web, API, Mattermost, Telegram, Webhook và Schedules — không thể đi vòng.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isDirty ? (
            <span className="rounded-md border border-line bg-warn-soft px-2.5 py-1 text-xs font-medium text-warn-text">
              Chưa lưu
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:text-ink"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Tải lại
          </button>
          <button
            type="button"
            disabled={!isDirty || saving}
            onClick={() => void saveChanges()}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-opacity ${
              isDirty && !saving
                ? "bg-accent text-white hover:bg-accent-hover"
                : "cursor-not-allowed border border-line bg-surface-subtle text-ink-faint"
            }`}
          >
            {saving
              ? "Đang lưu…"
              : selectedGrant && dirtyGrantIds.has(selectedGrant.id)
                ? `Lưu cấu hình (v${selectedGrant.version} → v${selectedGrant.version + 1})`
                : isDirty
                  ? "Lưu thay đổi"
                  : "Đã đồng bộ"}
          </button>
        </div>
      </div>

      {errorMsg ? (
        <div className="rounded-md border border-danger-border bg-danger-soft px-4 py-2.5 text-xs text-danger-text">
          {errorMsg}
        </div>
      ) : null}
      {successMsg ? (
        <div className="rounded-md border border-accent-border bg-accent-soft px-4 py-2.5 text-xs text-accent">
          {successMsg}
        </div>
      ) : null}

      {/* Choke-Point Pipeline Banner */}
      <div className="space-y-2.5 rounded-lg border border-line bg-surface-subtle p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-ink">
            Kiến trúc Choke-Point (cưỡng chế bằng code · deny-by-default)
          </span>
          <span className="font-mono text-ink-faint">
            sub ⊆ main ∩ user/team ∩ kênh ∩ role
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6">
          {grants.map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => {
                setSelectedGrantId(g.id);
                setTab("grants");
              }}
              className="flex min-w-0 items-center justify-between gap-1.5 rounded border border-line bg-surface p-2 text-left hover:border-accent-border"
            >
              <span className="truncate font-medium text-ink">
                {g.name.split(" · ")[0]}
              </span>
              <span
                className={`shrink-0 font-semibold ${
                  g.enabled ? "text-accent" : "text-danger-text"
                }`}
              >
                {g.enabled ? "Qua cổng" : "Tắt"}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* 3 Navigation Tabs */}
      <nav
        className="flex items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-line"
        role="tablist"
      >
        {(
          [
            { key: "grants", label: "1. Kênh & User/Team" },
            { key: "agents", label: "2. Main Agent & Sub-Agent" },
            { key: "simulator", label: "3. Mô phỏng Choke-Point" },
          ] as const
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={`border-b-2 px-3.5 py-2 text-sm font-medium transition-colors ${
              tab === item.key
                ? "border-accent text-ink"
                : "border-transparent text-ink-faint hover:text-ink"
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {loading ? (
        <div className="rounded-lg border border-line bg-surface p-6 text-xs text-ink-faint">
          Đang tải cấu hình phân quyền từ cơ sở dữ liệu…
        </div>
      ) : null}

      {/* TAB 1: CHANNEL & USER/TEAM GRANTS */}
      {!loading && tab === "grants" && (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <div className="min-w-0 space-y-3 rounded-lg border border-line bg-surface-subtle p-4 lg:w-80 lg:shrink-0">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">
                Cổng vào &amp; Phân quyền
              </h3>
              <span className="text-xs tabular-nums text-ink-faint">
                {grants.length} cổng
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowNewGrant((v) => !v)}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted hover:border-accent hover:text-accent"
            >
              <Plus className="h-3.5 w-3.5" />
              Thêm cổng / User-Team
            </button>

            {showNewGrant ? (
              <form
                onSubmit={(e) => void handleCreateGrant(e)}
                className="space-y-2 rounded-md border border-line bg-surface p-3 text-xs"
              >
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Tên cổng (vd: Mattermost · #sales)"
                  className="w-full rounded border border-line bg-surface-subtle px-2 py-1.5 text-ink focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={newPlatform}
                    onChange={(e) =>
                      setNewPlatform(e.target.value as ChannelPlatform)
                    }
                    className="rounded border border-line bg-surface-subtle px-2 py-1.5 text-ink"
                  >
                    {PLATFORMS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as AgentRole)}
                    className="rounded border border-line bg-surface-subtle px-2 py-1.5 text-ink"
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <input
                  value={newConnectionId}
                  onChange={(e) => setNewConnectionId(e.target.value)}
                  placeholder="connectionId (tùy chọn)"
                  className="w-full rounded border border-line bg-surface-subtle px-2 py-1.5 font-mono text-ink focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={newTeamId}
                    onChange={(e) => setNewTeamId(e.target.value)}
                    placeholder="teamId"
                    className="rounded border border-line bg-surface-subtle px-2 py-1.5 font-mono text-ink focus:outline-none"
                  />
                  <input
                    value={newUserId}
                    onChange={(e) => setNewUserId(e.target.value)}
                    placeholder="userId"
                    className="rounded border border-line bg-surface-subtle px-2 py-1.5 font-mono text-ink focus:outline-none"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewGrant(false)}
                    className="rounded border border-line px-2 py-1 text-ink-muted"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    className="rounded bg-accent px-2.5 py-1 font-medium text-white hover:bg-accent-hover"
                  >
                    Tạo
                  </button>
                </div>
              </form>
            ) : null}

            <div className="space-y-2">
              {grants.map((g) => {
                const active = g.id === selectedGrantId;
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setSelectedGrantId(g.id)}
                    className={`w-full rounded-md border p-2.5 text-left transition-colors ${
                      active
                        ? "border-accent bg-accent-soft"
                        : "border-line bg-surface hover:bg-surface-hover"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-ink">
                        {g.name}
                      </span>
                      <span className="shrink-0 rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                        {g.defaultRole} · v{g.version}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-xs text-ink-faint">
                      {g.scopeLabel || g.platform}
                    </div>
                    <div className="mt-1 text-[11px] tabular-nums text-ink-faint">
                      {g.enabled ? "Bật" : "Tắt"} · agent:{" "}
                      {g.allowedAgents.includes("*")
                        ? "*"
                        : g.allowedAgents.length}{" "}
                      · tool:{" "}
                      {g.allowedTools.includes("*")
                        ? "*"
                        : g.allowedTools.length}{" "}
                      · MCP:{" "}
                      {g.allowedMcpServers.includes("*")
                        ? "*"
                        : g.allowedMcpServers.length}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-4 rounded-lg border border-line bg-surface p-4">
            {selectedGrant ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold text-ink">
                      {selectedGrant.name}
                    </h3>
                    <p className="text-xs text-ink-faint">
                      {selectedGrant.scopeLabel} · nền tảng{" "}
                      <code className="font-mono">{selectedGrant.platform}</code>
                      {selectedGrant.connectionId
                        ? ` · conn:${selectedGrant.connectionId}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        patchLocalGrant(selectedGrant.id, {
                          enabled: !selectedGrant.enabled,
                        })
                      }
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                        selectedGrant.enabled
                          ? "border-accent-border bg-accent-soft text-accent"
                          : "border-danger-border bg-danger-soft text-danger-text"
                      }`}
                    >
                      {selectedGrant.enabled ? "Đang bật" : "Đang tắt"}
                    </button>
                    <label
                      className="flex items-center gap-1.5 text-xs"
                      title="Role mặc định dùng cho mô phỏng và fallback khi kênh không gửi role xác thực; không ghi đè role đã xác thực ở entrypoint."
                    >
                      <span className="text-ink-faint">Role mặc định (mô phỏng / fallback)</span>
                      <select
                        value={selectedGrant.defaultRole}
                        onChange={(e) =>
                          patchLocalGrant(selectedGrant.id, {
                            defaultRole: e.target.value as AgentRole,
                          })
                        }
                        className="rounded border border-line bg-surface-subtle px-2 py-1 text-xs text-ink"
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!CORE_DEFAULT_IDS.has(selectedGrant.id) ? (
                      <button
                        type="button"
                        onClick={() => void handleDeleteGrant(selectedGrant.id)}
                        aria-label="Xóa cổng phân quyền"
                        className="rounded border border-line p-1.5 text-ink-faint hover:border-danger-border hover:text-danger-text"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-ink">
                      Agent được phép chạy từ cổng này (mặc định: chặn)
                    </span>
                    {renderChip(
                      "* (Mọi agent bật)",
                      selectedGrant.allowedAgents.includes("*"),
                      () =>
                        patchLocalGrant(selectedGrant.id, {
                          allowedAgents: toggleNonWildcard(
                            selectedGrant.allowedAgents,
                            "*",
                            allAgentIds,
                          ),
                        }),
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {agents.map((a) => {
                      const ok =
                        selectedGrant.allowedAgents.includes("*") ||
                        selectedGrant.allowedAgents.includes(a.id);
                      return (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() =>
                            patchLocalGrant(selectedGrant.id, {
                              allowedAgents: toggleNonWildcard(
                                selectedGrant.allowedAgents,
                                a.id,
                                allAgentIds,
                              ),
                            })
                          }
                          className={`rounded-md border p-2.5 text-left transition-colors ${
                            ok
                              ? "border-accent-border bg-accent-soft"
                              : "border-line bg-surface-subtle opacity-75"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate text-xs font-semibold text-ink">
                              {a.name}
                            </span>
                            <span
                              className={`shrink-0 text-xs ${
                                ok ? "text-accent" : "text-ink-faint"
                              }`}
                            >
                              {ok ? "Cho phép" : "Chặn"}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-ink-faint">
                            {a.id}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 border-t border-line pt-3 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-ink">
                      Trần MCP Servers
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {renderChip(
                        "*",
                        selectedGrant.allowedMcpServers.includes("*"),
                        () =>
                          patchLocalGrant(selectedGrant.id, {
                            allowedMcpServers: toggleNonWildcard(
                              selectedGrant.allowedMcpServers,
                              "*",
                              allMcpIds,
                            ),
                          }),
                      )}
                      {allMcpIds.map((m) =>
                        renderChip(
                          m,
                          selectedGrant.allowedMcpServers.includes("*") ||
                            selectedGrant.allowedMcpServers.includes(m),
                          () =>
                            patchLocalGrant(selectedGrant.id, {
                              allowedMcpServers: toggleNonWildcard(
                                selectedGrant.allowedMcpServers,
                                m,
                                allMcpIds,
                              ),
                            }),
                        ),
                      )}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-ink">
                      Trần Built-in Tools
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {renderChip(
                        "*",
                        selectedGrant.allowedTools.includes("*"),
                        () =>
                          patchLocalGrant(selectedGrant.id, {
                            allowedTools: toggleNonWildcard(
                              selectedGrant.allowedTools,
                              "*",
                              allToolIds,
                            ),
                          }),
                      )}
                      {allToolIds.map((toolId) =>
                        renderChip(
                          toolId,
                          selectedGrant.allowedTools.includes("*") ||
                            selectedGrant.allowedTools.includes(toolId),
                          () =>
                            patchLocalGrant(selectedGrant.id, {
                              allowedTools: toggleNonWildcard(
                                selectedGrant.allowedTools,
                                toolId,
                                allToolIds,
                              ),
                            }),
                        ),
                      )}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-ink">
                      Trần Skills
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {renderChip(
                        "*",
                        selectedGrant.allowedSkills.includes("*"),
                        () =>
                          patchLocalGrant(selectedGrant.id, {
                            allowedSkills: toggleNonWildcard(
                              selectedGrant.allowedSkills,
                              "*",
                              allSkillIds,
                            ),
                          }),
                      )}
                      {allSkillIds.map((sid) =>
                        renderChip(
                          sid,
                          selectedGrant.allowedSkills.includes("*") ||
                            selectedGrant.allowedSkills.includes(sid),
                          () =>
                            patchLocalGrant(selectedGrant.id, {
                              allowedSkills: toggleNonWildcard(
                                selectedGrant.allowedSkills,
                                sid,
                                allSkillIds,
                              ),
                            }),
                        ),
                      )}
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-xs text-ink-faint">Chưa có cổng nào.</p>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MAIN AGENT & SUB-AGENT POLICY */}
      {!loading && tab === "agents" && (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <div className="min-w-0 space-y-3 rounded-lg border border-line bg-surface-subtle p-4 lg:w-80 lg:shrink-0">
            <h3 className="text-sm font-semibold text-ink">
              Danh sách Main Agent
            </h3>
            <div className="space-y-2">
              {agents.map((a) => {
                const active = a.id === selectedAgentId;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelectedAgentId(a.id)}
                    className={`w-full rounded-md border p-2.5 text-left transition-colors ${
                      active
                        ? "border-accent bg-accent-soft"
                        : "border-line bg-surface hover:bg-surface-hover"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-ink">
                        {a.name}
                      </span>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${
                          a.enabled
                            ? "border-accent-border text-accent"
                            : "border-danger-border text-danger-text"
                        }`}
                      >
                        {a.enabled ? "Bật" : "Tắt"}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-xs text-ink-faint">
                      {a.description}
                    </div>
                    <div className="mt-1 text-[11px] tabular-nums text-ink-faint">
                      Sub-agent:{" "}
                      {a.allowDynamicSubAgents
                        ? `tối đa ${a.maxSubAgents}`
                        : "tắt"}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-5 rounded-lg border border-line bg-surface p-4">
            {selectedAgent ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold text-ink">
                      {selectedAgent.name}
                    </h3>
                    <p className="text-xs text-ink-faint">
                      {selectedAgent.description} ·{" "}
                      <code className="font-mono">{selectedAgent.id}</code>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      patchLocalAgent(selectedAgent.id, {
                        enabled: !selectedAgent.enabled,
                      })
                    }
                    className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
                      selectedAgent.enabled
                        ? "border-accent-border bg-accent-soft text-accent"
                        : "border-danger-border bg-danger-soft text-danger-text"
                    }`}
                  >
                    {selectedAgent.enabled
                      ? "Đang bật"
                      : "Đang tắt (chặn mọi lượt gọi)"}
                  </button>
                </div>

                <div className="space-y-2.5 rounded-md border border-line bg-surface-subtle p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-ink">
                        Chính sách sinh Sub-Agent động
                      </div>
                      <div className="text-xs text-ink-faint">
                        Bất biến code: sub-agent chỉ nhận tập con của Main Agent ∩ User ∩ Kênh.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        patchLocalAgent(selectedAgent.id, {
                          allowDynamicSubAgents:
                            !selectedAgent.allowDynamicSubAgents,
                        })
                      }
                      className={`rounded border px-2.5 py-1 text-xs font-medium ${
                        selectedAgent.allowDynamicSubAgents
                          ? "border-accent-border bg-accent-soft text-accent"
                          : "border-line bg-surface text-ink-muted"
                      }`}
                    >
                      {selectedAgent.allowDynamicSubAgents
                        ? "Cho phép sinh Sub-Agent"
                        : "Cấm sinh Sub-Agent"}
                    </button>
                  </div>
                  {selectedAgent.allowDynamicSubAgents ? (
                    <label className="flex items-center justify-between gap-3 pt-1 text-xs">
                      <span className="text-ink-faint">
                        Số Sub-Agent song song tối đa
                      </span>
                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          min={1}
                          max={5}
                          value={selectedAgent.maxSubAgents}
                          onChange={(e) =>
                            patchLocalAgent(selectedAgent.id, {
                              maxSubAgents: Number(e.target.value),
                            })
                          }
                          className="accent-accent"
                        />
                        <span className="w-6 text-right font-mono tabular-nums text-ink">
                          {selectedAgent.maxSubAgents}
                        </span>
                      </div>
                    </label>
                  ) : null}
                </div>

                <div className="space-y-3.5">
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-ink">
                      MCP Servers xin dùng
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {renderChip(
                        "*",
                        selectedAgent.allowedMcpServers.includes("*"),
                        () =>
                          patchLocalAgent(selectedAgent.id, {
                            allowedMcpServers: toggleNonWildcard(
                              selectedAgent.allowedMcpServers,
                              "*",
                              allMcpIds,
                            ),
                          }),
                      )}
                      {allMcpIds.map((m) =>
                        renderChip(
                          m,
                          selectedAgent.allowedMcpServers.includes("*") ||
                            selectedAgent.allowedMcpServers.includes(m),
                          () =>
                            patchLocalAgent(selectedAgent.id, {
                              allowedMcpServers: toggleNonWildcard(
                                selectedAgent.allowedMcpServers,
                                m,
                                allMcpIds,
                              ),
                            }),
                        ),
                      )}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-ink">
                      Built-in Tools xin dùng
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {renderChip(
                        "*",
                        selectedAgent.allowedTools.includes("*"),
                        () =>
                          patchLocalAgent(selectedAgent.id, {
                            allowedTools: toggleNonWildcard(
                              selectedAgent.allowedTools,
                              "*",
                              allToolIds,
                            ),
                          }),
                      )}
                      {allToolIds.map((tid) =>
                        renderChip(
                          tid,
                          selectedAgent.allowedTools.includes("*") ||
                            selectedAgent.allowedTools.includes(tid),
                          () =>
                            patchLocalAgent(selectedAgent.id, {
                              allowedTools: toggleNonWildcard(
                                selectedAgent.allowedTools,
                                tid,
                                allToolIds,
                              ),
                            }),
                        ),
                      )}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-ink">
                      Skills xin dùng
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {allSkillIds.map((sid) =>
                        renderChip(
                          sid,
                          selectedAgent.skillIds.includes(sid),
                          () =>
                            patchLocalAgent(selectedAgent.id, {
                              skillIds: toggleItem(selectedAgent.skillIds, sid),
                            }),
                        ),
                      )}
                    </div>
                  </div>
                </div>

                <div className="space-y-2 border-t border-line pt-3">
                  <div className="text-xs font-semibold text-ink">
                    Quyền thực tế trên cả {grants.length} cổng vào
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
                    {grants.map((g) => {
                      const eff = resolveEffectiveCapabilities({
                        actor: { role: g.defaultRole },
                        channel: {
                          platform: g.platform,
                          connectionId: g.connectionId ?? undefined,
                        },
                        agent: {
                          id: selectedAgent.id,
                          enabled: selectedAgent.enabled,
                          requestedMcpServers: selectedAgent.allowedMcpServers,
                          requestedTools: selectedAgent.allowedTools,
                          requestedSkills: selectedAgent.skillIds,
                          allowDynamicSubAgents:
                            selectedAgent.allowDynamicSubAgents,
                          maxSubAgents: selectedAgent.maxSubAgents,
                        },
                        channelGrant: g.enabled
                          ? {
                              allowedAgents: g.allowedAgents,
                              allowedMcpServers: g.allowedMcpServers,
                              allowedTools: g.allowedTools,
                              allowedSkills: g.allowedSkills,
                            }
                          : {
                              allowedAgents: [],
                              allowedMcpServers: [],
                              allowedTools: [],
                              allowedSkills: [],
                            },
                        grantMeta: {
                          id: g.id,
                          version: g.version,
                          disabled: !g.enabled,
                        },
                        system: {
                          registeredMcpServers: allMcpIds,
                          registeredTools: allToolIds,
                          registeredSkills: allSkillIds,
                        },
                      });
                      return (
                        <div
                          key={g.id}
                          className="space-y-0.5 rounded border border-line bg-surface-subtle p-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate font-medium text-ink">
                              {g.name}
                            </span>
                            <span
                              className={`shrink-0 font-semibold ${
                                eff.allowed ? "text-accent" : "text-danger-text"
                              }`}
                            >
                              {eff.allowed ? "OK" : "403"}
                            </span>
                          </div>
                          <div className="truncate tabular-nums text-ink-faint">
                            {eff.allowed
                              ? `MCP ${eff.allowedMcpServers.length} · Tool ${eff.allowedTools.length} · Skill ${eff.allowedSkills.length}`
                              : eff.deniedReasons.join(", ")}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : (
              <p className="text-xs text-ink-faint">Chưa có agent nào.</p>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: LIVE CHOKE-POINT SIMULATOR */}
      {!loading && tab === "simulator" && simDecision && simGrant && simAgent && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-ink-faint">
              Thử nhanh kịch bản:
            </span>
            <button
              type="button"
              onClick={() => applyPreset("ok")}
              className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink hover:border-accent"
            >
              Hợp lệ
            </button>
            <button
              type="button"
              onClick={() => applyPreset("deny_agent")}
              className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink hover:border-accent"
            >
              Gọi Agent bị chặn (403)
            </button>
            <button
              type="button"
              onClick={() => applyPreset("sub_escalate")}
              className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink hover:border-accent"
            >
              Sub-Agent xin vượt trần
            </button>
            <button
              type="button"
              onClick={() => applyPreset("schedule")}
              className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink hover:border-accent"
            >
              Lịch tự động (Schedule)
            </button>
            <button
              type="button"
              onClick={() => applyPreset("fake_role")}
              className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink hover:border-accent"
            >
              Giả mạo role superadmin
            </button>
          </div>

          {(() => {
            const totalClamped =
              simDecision.sub.clampedItems.mcpServers.length +
              simDecision.sub.clampedItems.tools.length +
              simDecision.sub.clampedItems.skills.length;
            const roleDowngraded = simRole !== simDecision.main.effectiveRole;
            const stages = [
              {
                num: "1",
                title: "Entrypoint",
                status: roleDowngraded ? "warn" : "ok",
                detail: `${simGrant.platform} · role → ${simDecision.main.effectiveRole}`,
              },
              {
                num: "2",
                title: "Choke-Point",
                status: simDecision.main.allowed ? "ok" : "bad",
                detail: simDecision.main.allowed
                  ? `Cho phép ${simAgent.id}`
                  : simDecision.main.deniedReasons.join(", "),
              },
              {
                num: "3",
                title: "Main Agent",
                status: simDecision.main.allowed ? "ok" : "bad",
                detail: simDecision.main.allowed
                  ? `MCP ${simDecision.main.allowedMcpServers.length} · Tool ${simDecision.main.allowedTools.length} · Skill ${simDecision.main.allowedSkills.length}`
                  : "Không nạp LLM",
              },
              {
                num: "4",
                title: "Sub-Agent động",
                status: !simDecision.sub.allowed
                  ? "bad"
                  : totalClamped > 0
                    ? "warn"
                    : "ok",
                detail: !simDecision.sub.allowed
                  ? (simDecision.sub.deniedReason ?? "denied")
                  : totalClamped > 0
                    ? `Cắt ${totalClamped} mục vượt trần`
                    : "Trong trần cho phép",
              },
            ] as const;

            const auditPayload = {
              policyVersion: simGrant.version,
              main: buildCapabilityAuditDetail(simDecision.main),
              subAgent: buildSubAgentAuditDetail(simDecision.sub),
            };

            return (
              <>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                  {stages.map((st) => (
                    <div
                      key={st.num}
                      className={`min-w-0 space-y-1 rounded-lg border p-3 text-xs ${
                        st.status === "ok"
                          ? "border-accent-border bg-accent-soft"
                          : st.status === "warn"
                            ? "border-line bg-warn-soft"
                            : "border-danger-border bg-danger-soft"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-ink">
                          {st.num}. {st.title}
                        </span>
                        <span
                          className={`shrink-0 font-semibold ${
                            st.status === "ok"
                              ? "text-accent"
                              : st.status === "warn"
                                ? "text-warn-text"
                                : "text-danger-text"
                          }`}
                        >
                          {st.status === "ok"
                            ? "PASS"
                            : st.status === "warn"
                              ? "CẮT QUYỀN"
                              : "CHẶN"}
                        </span>
                      </div>
                      <div className="truncate text-ink-muted">{st.detail}</div>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="min-w-0 space-y-4 rounded-lg border border-line bg-surface p-4">
                    <h3 className="text-sm font-semibold text-ink">
                      Đầu vào giả lập
                    </h3>
                    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                      <label className="min-w-0 space-y-1">
                        <span className="font-medium text-ink-faint">
                          Cổng / Quyền kênh
                        </span>
                        <select
                          value={simGrantId}
                          onChange={(e) => setSimGrantId(e.target.value)}
                          className="w-full rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-ink"
                        >
                          {grants.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="min-w-0 space-y-1">
                        <span className="font-medium text-ink-faint">
                          Role gửi lên
                        </span>
                        <select
                          value={simRole}
                          onChange={(e) => setSimRole(e.target.value)}
                          className="w-full rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-ink"
                        >
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                          <option value="superadmin">
                            superadmin (unknown)
                          </option>
                        </select>
                      </label>
                    </div>
                    <label className="block min-w-0 space-y-1 text-xs">
                      <span className="font-medium text-ink-faint">
                        Main Agent được gọi
                      </span>
                      <select
                        value={simAgentId}
                        onChange={(e) => setSimAgentId(e.target.value)}
                        className="w-full rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-ink"
                      >
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.id})
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="space-y-2.5 border-t border-line pt-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ink">
                          Sub-Agent động đề xuất bởi Main Agent
                        </span>
                        <span className="font-mono text-ink-faint">
                          sub_econ_vn
                        </span>
                      </div>
                      <div>
                        <div className="mb-1 text-ink-faint">
                          MCP servers xin cấp
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {[...allMcpIds, "unregistered_prod_mcp"].map((m) =>
                            renderChip(
                              m,
                              simSubMcp.includes(m),
                              () => setSimSubMcp((prev) => toggleItem(prev, m)),
                            ),
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="mb-1 text-ink-faint">
                          Built-in Tools xin cấp
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {[...allToolIds, "shell_exec"].map((tid) =>
                            renderChip(
                              tid,
                              simSubTools.includes(tid),
                              () =>
                                setSimSubTools((prev) => toggleItem(prev, tid)),
                              tid === "shell_exec" ? "high" : undefined,
                            ),
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="mb-1 text-ink-faint">
                          Skills xin cấp
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {[...allSkillIds, "admin-override"].map((sid) =>
                            renderChip(
                              sid,
                              simSubSkills.includes(sid),
                              () =>
                                setSimSubSkills((prev) =>
                                  toggleItem(prev, sid),
                                ),
                            ),
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="min-w-0 space-y-4 rounded-lg border border-line bg-surface p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                      <h3 className="text-sm font-semibold text-ink">
                        Quyết định cuối cùng của hệ thống
                      </h3>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                          simDecision.main.allowed
                            ? "border-accent-border bg-accent-soft text-accent"
                            : "border-danger-border bg-danger-soft text-danger-text"
                        }`}
                      >
                        {simDecision.main.allowed
                          ? "CHO PHÉP CHẠY"
                          : "TỪ CHỐI (403)"}
                      </span>
                    </div>

                    <div className="space-y-3 text-xs">
                      <div>
                        <div className="mb-1 font-medium text-ink-faint">
                          Sub-Agent thực sự được nạp vào LLM
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            ...simDecision.sub.allowedMcpServers,
                            ...simDecision.sub.allowedTools,
                            ...simDecision.sub.allowedSkills,
                          ].length === 0 ? (
                            <span className="italic text-ink-faint">
                              Không có
                            </span>
                          ) : (
                            [
                              ...simDecision.sub.allowedMcpServers,
                              ...simDecision.sub.allowedTools,
                              ...simDecision.sub.allowedSkills,
                            ].map((x) => (
                              <span
                                key={x}
                                className="rounded border border-accent-border bg-accent-soft px-2 py-0.5 font-mono text-ink"
                              >
                                {x}
                              </span>
                            ))
                          )}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1 font-medium text-ink-faint">
                          Bị code cắt bỏ trước khi nạp LLM (clampedItems)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            ...simDecision.sub.clampedItems.mcpServers,
                            ...simDecision.sub.clampedItems.tools,
                            ...simDecision.sub.clampedItems.skills,
                          ].length === 0 ? (
                            <span className="italic text-ink-faint">
                              Không có
                            </span>
                          ) : (
                            [
                              ...simDecision.sub.clampedItems.mcpServers,
                              ...simDecision.sub.clampedItems.tools,
                              ...simDecision.sub.clampedItems.skills,
                            ].map((x) => (
                              <span
                                key={x}
                                className="rounded border border-danger-border bg-danger-soft px-2 py-0.5 font-mono text-danger-text line-through"
                              >
                                {x}
                              </span>
                            ))
                          )}
                        </div>
                      </div>

                      <div className="border-t border-line pt-2">
                        <div className="mb-1.5 font-medium text-ink-faint">
                          Audit Log ghi xuống DB
                        </div>
                        <pre className="overflow-x-auto rounded-md border border-line bg-surface-subtle p-3 font-mono text-xs leading-relaxed text-ink">
                          {JSON.stringify(auditPayload, null, 2)}
                        </pre>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* Collapsible Static Role Ceiling Reference */}
      <details className="rounded-lg border border-line bg-surface">
        <summary className="cursor-pointer px-4 py-3 text-xs font-semibold text-ink-muted hover:text-ink">
          Tham chiếu trần quyền tĩnh theo Role (ROLE_POLICIES)
        </summary>
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3">{t.permissions.colRole}</th>
                <th className="px-4 py-3">{t.permissions.colAllowedMcp}</th>
                <th className="px-4 py-3">{t.permissions.colManageMcp}</th>
                <th className="px-4 py-3">{t.permissions.colApproveLessons}</th>
                <th className="px-4 py-3">{t.permissions.colManageModels}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {policies.map((p) => {
                const isWildcard = p.allowedMcpServers.includes("*");
                const effectiveForRole = computeEffectiveMcpAccess({
                  requestedServers: isWildcard ? ["*"] : p.allowedMcpServers,
                  registeredServers: servers,
                  role: p.role,
                }).effectiveServerIds;

                return (
                  <tr key={p.role} className="hover:bg-surface-subtle">
                    <td className="px-5 py-3 font-medium capitalize text-ink">
                      {p.role}
                    </td>
                    <td className="px-4 py-3">
                      {effectiveForRole.length === 0 ? (
                        <span className="text-xs text-ink-faint">
                          {isWildcard
                            ? "* (chưa có kết nối bật)"
                            : p.allowedMcpServers.length === 0
                              ? t.permissions.webOnly
                              : "Chưa kết nối MCP server hợp lệ"}
                        </span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {effectiveForRole.map((id) => {
                            const srv = serverMap.get(id);
                            return (
                              <span
                                key={id}
                                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-ink"
                              >
                                {srv && (
                                  <PlatformLogo
                                    platform={srv.platform}
                                    size="sm"
                                  />
                                )}
                                {id}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-muted">
                      {p.canManageMcp ? t.common.yes : t.common.no}
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-muted">
                      {p.canApproveLessons ? t.common.yes : t.common.no}
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-muted">
                      {p.canManageModels ? t.common.yes : t.common.no}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
