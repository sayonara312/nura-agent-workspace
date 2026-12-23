"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, ExternalLink, Loader2, X } from "lucide-react";
import { PlatformLogo } from "@/app/connections/components/platform-logo";
import type { McpServerSummary } from "@/app/connections/types";

export type AgentProfile = {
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

export type SkillSummary = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  tags: string[];
  version: number;
  enabled: boolean;
};

interface AgentDrawerProps {
  mode: "create" | "edit";
  initialAgent?: AgentProfile | null;
  servers: McpServerSummary[];
  skills: SkillSummary[];
  onClose: () => void;
  onSaved: (agent: AgentProfile) => void;
}

export function AgentDrawer({
  mode,
  initialAgent,
  servers,
  skills,
  onClose,
  onSaved,
}: AgentDrawerProps) {
  const [name, setName] = useState(initialAgent?.name ?? "");
  const [description, setDescription] = useState(initialAgent?.description ?? "");
  const [rolePrompt, setRolePrompt] = useState(initialAgent?.rolePrompt ?? "");
  const [modelRole, setModelRole] = useState<AgentProfile["modelRole"]>(
    initialAgent?.modelRole ?? "researcher",
  );
  const [tokenBudget, setTokenBudget] = useState(initialAgent?.tokenBudget ?? 6000);
  const [enabled, setEnabled] = useState(initialAgent?.enabled ?? true);
  const [selectedServers, setSelectedServers] = useState<string[]>(
    initialAgent?.allowedMcpServers ?? [],
  );
  const [selectedSkills, setSelectedSkills] = useState<string[]>(
    initialAgent?.skillIds ?? [],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const serverIdSet = new Set(servers.map((s) => s.id));
  const orphanIds = selectedServers.filter(
    (id) => id !== "*" && !serverIdSet.has(id),
  );
  const hasWildcard = selectedServers.includes("*");

  function toggleServer(id: string) {
    setSelectedServers((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function toggleSkill(id: string) {
    setSelectedSkills((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleSave() {
    setError(null);
    if (name.trim().length < 2) {
      setError("Tên agent tối thiểu 2 ký tự.");
      return;
    }
    if (rolePrompt.trim().length < 5) {
      setError("System prompt tối thiểu 5 ký tự.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim() || name.trim(),
        rolePrompt: rolePrompt.trim(),
        modelRole,
        tokenBudget,
        allowedMcpServers: selectedServers,
        skillIds: selectedSkills,
        ...(mode === "edit" ? { enabled } : {}),
      };

      const res =
        mode === "create"
          ? await fetch("/api/agents", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            })
          : await fetch(`/api/agents/${encodeURIComponent(initialAgent!.id)}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });

      const data = (await res.json()) as {
        agent?: AgentProfile;
        error?: string;
      };
      if (!res.ok || !data.agent) {
        setError(data.error ?? "Không thể lưu agent.");
        return;
      }
      onSaved(data.agent);
    } catch {
      setError("Lỗi mạng khi lưu agent.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-xl flex-col border-l border-line bg-surface shadow-xl">
        <div className="flex items-start justify-between border-b border-line px-6 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-ink">
              {mode === "create"
                ? "Tạo Agent mới"
                : `Chỉnh sửa: ${initialAgent?.name}`}
            </h2>
            <p className="mt-0.5 text-xs text-ink-faint">
              Chọn trực tiếp kết nối MCP và kỹ năng từ hệ thống — không cần gõ ID thủ công.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-md p-1.5 text-ink-faint hover:bg-surface-sidebar hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Tên Agent
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Trợ lý tổng hợp Mattermost"
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Model Role
              </label>
              <select
                value={modelRole}
                onChange={(e) =>
                  setModelRole(e.target.value as AgentProfile["modelRole"])
                }
                className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              >
                <option value="orchestrator">orchestrator</option>
                <option value="researcher">researcher</option>
                <option value="critic">critic</option>
                <option value="synthesizer">synthesizer</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-muted">
                Token Budget
              </label>
              <input
                type="number"
                min={500}
                max={32000}
                value={tokenBudget}
                onChange={(e) => setTokenBudget(Number(e.target.value))}
                className="w-full rounded-md border border-line bg-surface px-3 py-2 font-mono text-xs tabular-nums text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">
              Mô tả ngắn
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Tóm tắt thread sự cố và đề xuất hành động"
              className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-ink-muted">
              System / Role Prompt
            </label>
            <textarea
              rows={4}
              value={rolePrompt}
              onChange={(e) => setRolePrompt(e.target.value)}
              placeholder="Bạn là chuyên gia phân tích..."
              className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
            />
          </div>

          {/* Real MCP Server Picker */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-xs font-semibold text-ink">
                Kết nối MCP được phép dùng ({selectedServers.length})
              </label>
              <Link
                href="/connections"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
              >
                Quản lý kết nối
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>

            {hasWildcard && (
              <div className="mb-2 flex items-center justify-between rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                <span>Agent này đang có quyền wildcard <code>*</code> (chỉ admin lưu được).</span>
                <button
                  type="button"
                  onClick={() => toggleServer("*")}
                  className="underline"
                >
                  Gỡ *
                </button>
              </div>
            )}

            {orphanIds.length > 0 && (
              <div className="mb-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] text-red-700 dark:text-red-300">
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Server không còn tồn tại trong /connections:
                </div>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {orphanIds.map((oid) => (
                    <button
                      key={oid}
                      type="button"
                      onClick={() => toggleServer(oid)}
                      className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-surface/60 px-1.5 py-0.5 font-mono text-[10px]"
                    >
                      {oid} <X className="h-2.5 w-2.5" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {servers.length === 0 ? (
              <div className="rounded-lg border border-dashed border-line px-4 py-5 text-center text-xs text-ink-faint">
                Chưa có kết nối nào trong <code className="font-mono">/connections</code>. Agent sẽ chỉ dùng web search cho đến khi bạn thêm kết nối MCP.
              </div>
            ) : (
              <div className="space-y-2">
                {servers.map((srv) => {
                  const checked = selectedServers.includes(srv.id);
                  const disabledPolicies = Object.values(srv.toolPolicies ?? {}).filter(
                    (p) => p.enabled === false,
                  ).length;
                  const missingCount = srv.missingEnvVars.length;

                  return (
                    <label
                      key={srv.id}
                      className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 transition-colors ${
                        checked
                          ? "border-accent bg-accent/5"
                          : "border-line bg-surface hover:bg-surface-subtle"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleServer(srv.id)}
                          className="rounded border-line accent-accent"
                        />
                        <PlatformLogo platform={srv.platform} size="sm" />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-ink">
                            {srv.label}
                          </div>
                          <div className="truncate font-mono text-[10px] text-ink-faint">
                            {srv.id} · {srv.transport.toUpperCase()}
                            {disabledPolicies > 0
                              ? ` · ${disabledPolicies} tool đang tắt`
                              : ""}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                          !srv.enabled
                            ? "border-line bg-surface-subtle text-ink-faint"
                            : missingCount > 0
                              ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                        }`}
                      >
                        {!srv.enabled
                          ? "Đang tắt"
                          : missingCount > 0
                            ? `Thiếu ${missingCount} env`
                            : "Sẵn sàng"}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </section>

          {/* Skills Picker */}
          {skills.length > 0 && (
            <section>
              <label className="mb-2 block text-xs font-semibold text-ink">
                Kỹ năng (Skills) gán cho Agent ({selectedSkills.length})
              </label>
              <div className="flex flex-wrap gap-2">
                {skills.map((sk) => {
                  const active = selectedSkills.includes(sk.id);
                  return (
                    <button
                      key={sk.id}
                      type="button"
                      onClick={() => toggleSkill(sk.id)}
                      className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                        active
                          ? "border-accent bg-accent/10 font-medium text-accent"
                          : "border-line bg-surface text-ink-muted hover:bg-surface-subtle"
                      }`}
                    >
                      {sk.name}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {mode === "edit" && (
            <label className="flex items-center gap-2 text-xs text-ink-muted">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded border-line accent-accent"
              />
              Kích hoạt Agent này
            </label>
          )}

          {error && (
            <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-muted hover:bg-surface-sidebar"
          >
            Hủy
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-4 py-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Lưu Agent
          </button>
        </div>
      </div>
    </div>
  );
}
