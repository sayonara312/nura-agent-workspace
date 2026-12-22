"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  LayoutGrid,
  Lock,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Sun,
} from "lucide-react";
import { NavIcon } from "@/components/nav-icon";
import { ThemeStyleGallery } from "@/components/theme-style-gallery";
import { ThemeTokensEditor } from "@/components/theme-tokens-editor";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { useTheme } from "@/theme/context";
import {
  THEME_STYLE_PRESET_MAP,
  type ThemeStylePreset,
} from "@/theme/tokens";
import type { AgentRole } from "@/mastra/auth/scopes";
import {
  DEFAULT_LAYOUT_CONFIG,
  LOCKED_VISIBLE_NAV_ITEMS,
  NAV_REGISTRY_MAP,
  ROLE_KEYS,
  type LayoutConfig,
  type NavDensity,
  type NavGroupId,
  type NavItemId,
  type ShellMode,
  type SidebarWidth,
} from "@/layout/config";
import { useLayoutConfig } from "@/layout/context";

type LayoutApiResponse = {
  version: number;
  updatedAt: string | null;
  config: LayoutConfig;
  error?: string;
};

type Notice = {
  tone: "ok" | "error";
  text: string;
};

function configsEqual(a: LayoutConfig, b: LayoutConfig): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export default function LayoutSettingsPage() {
  const { locale, t } = useI18n();
  const { theme, setTheme } = useTheme();
  const { applyConfig } = useLayoutConfig();

  const [savedConfig, setSavedConfig] = useState<LayoutConfig>(
    DEFAULT_LAYOUT_CONFIG,
  );
  const [draft, setDraft] = useState<LayoutConfig>(DEFAULT_LAYOUT_CONFIG);
  const [version, setVersion] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const [studioTab, setStudioTab] = useState<"styles" | "tokens" | "layout">(
    "styles",
  );
  const [activeRole, setActiveRole] = useState<AgentRole>("viewer");
  const [draggedId, setDraggedId] = useState<NavItemId | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const isDirty = useMemo(
    () => !configsEqual(draft, savedConfig),
    [draft, savedConfig],
  );

  const groupLabels: Record<NavGroupId, string> = useMemo(
    () => ({
      core: t.layout.groupCore,
      operations: t.layout.groupOperations,
      governance: t.layout.groupGovernance,
      system: t.layout.groupSystem,
    }),
    [t],
  );

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/layout", { cache: "no-store" });
      if (!res.ok) {
        setNotice({ tone: "error", text: t.layout.noticeError });
        return;
      }
      const data = (await res.json()) as LayoutApiResponse;
      setSavedConfig(data.config);
      setDraft(data.config);
      setVersion(data.version);
      applyConfig(data.config);
    } catch {
      setNotice({ tone: "error", text: t.layout.noticeError });
    } finally {
      setLoading(false);
    }
  }, [applyConfig, t.layout.noticeError]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/layout", { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) {
          setNotice({ tone: "error", text: t.layout.noticeError });
          return;
        }
        const data = (await res.json()) as LayoutApiResponse;
        if (cancelled) return;
        setSavedConfig(data.config);
        setDraft(data.config);
        setVersion(data.version);
        applyConfig(data.config);
      } catch {
        if (!cancelled) {
          setNotice({ tone: "error", text: t.layout.noticeError });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyConfig, t.layout.noticeError]);

  const updateDraft = (next: LayoutConfig) => {
    setDraft(next);
    applyConfig(next);
  };

  const handleSelectStyle = (preset: ThemeStylePreset) => {
    updateDraft({
      ...draft,
      styleId: preset.id,
      themeTokens: {
        light: { ...preset.tokens.light },
        dark: { ...preset.tokens.dark },
      },
    });
  };

  const activeStylePreset = THEME_STYLE_PRESET_MAP.get(draft.styleId);

  const moveItemByDelta = (id: NavItemId, direction: -1 | 1) => {
    const idx = draft.navItems.findIndex((item) => item.id === id);
    if (idx === -1) return;
    const item = draft.navItems[idx];
    const sameGroupIndices = draft.navItems
      .map((entry, i) => (entry.groupId === item.groupId ? i : -1))
      .filter((i) => i !== -1);
    const posInGroup = sameGroupIndices.indexOf(idx);
    const swapIdx = sameGroupIndices[posInGroup + direction];
    if (swapIdx === undefined) return;
    const nextItems = [...draft.navItems];
    const temp = nextItems[idx];
    nextItems[idx] = nextItems[swapIdx];
    nextItems[swapIdx] = temp;
    updateDraft({ ...draft, navItems: nextItems });
  };

  const handleDropOnItem = (targetId: NavItemId) => {
    if (!draggedId || draggedId === targetId) {
      setDraggedId(null);
      setDropTargetId(null);
      return;
    }
    const sourceIdx = draft.navItems.findIndex((item) => item.id === draggedId);
    const targetItem = draft.navItems.find((item) => item.id === targetId);
    if (sourceIdx === -1 || !targetItem) {
      setDraggedId(null);
      setDropTargetId(null);
      return;
    }
    const moved = { ...draft.navItems[sourceIdx], groupId: targetItem.groupId };
    const without = draft.navItems.filter((item) => item.id !== draggedId);
    const insertIdx = without.findIndex((item) => item.id === targetId);
    without.splice(insertIdx, 0, moved);
    updateDraft({ ...draft, navItems: without });
    setDraggedId(null);
    setDropTargetId(null);
  };

  const handleDropOnGroup = (groupId: NavGroupId) => {
    if (!draggedId) {
      setDropTargetId(null);
      return;
    }
    const source = draft.navItems.find((item) => item.id === draggedId);
    if (!source) {
      setDraggedId(null);
      setDropTargetId(null);
      return;
    }
    const without = draft.navItems.filter((item) => item.id !== draggedId);
    without.push({ ...source, groupId });
    updateDraft({ ...draft, navItems: without });
    setDraggedId(null);
    setDropTargetId(null);
  };

  const toggleItemVisibility = (id: NavItemId) => {
    if (LOCKED_VISIBLE_NAV_ITEMS.has(id)) return;
    updateDraft({
      ...draft,
      navItems: draft.navItems.map((entry) =>
        entry.id === id ? { ...entry, visible: !entry.visible } : entry,
      ),
    });
  };

  const toggleGroupCollapsed = (groupId: NavGroupId) => {
    updateDraft({
      ...draft,
      groups: draft.groups.map((g) =>
        g.id === groupId ? { ...g, collapsed: !g.collapsed } : g,
      ),
    });
  };

  const toggleRoleHidden = (role: AgentRole, id: NavItemId) => {
    if (
      (role === "admin" || role === "infra") &&
      LOCKED_VISIBLE_NAV_ITEMS.has(id)
    ) {
      return;
    }
    const current = draft.roleHiddenItems[role] ?? [];
    const nextList = current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id];
    updateDraft({
      ...draft,
      roleHiddenItems: { ...draft.roleHiddenItems, [role]: nextList },
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/layout", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          config: draft,
          expectedVersion: version,
        }),
      });
      const payload = (await res.json()) as LayoutApiResponse;
      if (res.status === 403) {
        setNotice({ tone: "error", text: t.layout.noticeForbidden });
        return;
      }
      if (res.status === 409) {
        setNotice({ tone: "error", text: t.layout.noticeConflict });
        return;
      }
      if (!res.ok) {
        setNotice({
          tone: "error",
          text: payload.error ?? t.layout.noticeError,
        });
        return;
      }
      setSavedConfig(payload.config);
      setDraft(payload.config);
      setVersion(payload.version);
      applyConfig(payload.config);
      setNotice({ tone: "ok", text: t.layout.noticeSaved });
    } catch {
      setNotice({ tone: "error", text: t.layout.noticeError });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/layout", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset",
          expectedVersion: version,
        }),
      });
      const payload = (await res.json()) as LayoutApiResponse;
      if (res.status === 403) {
        setNotice({ tone: "error", text: t.layout.noticeForbidden });
        return;
      }
      if (res.status === 409) {
        setNotice({ tone: "error", text: t.layout.noticeConflict });
        return;
      }
      if (!res.ok) {
        setNotice({
          tone: "error",
          text: payload.error ?? t.layout.noticeError,
        });
        return;
      }
      setSavedConfig(payload.config);
      setDraft(payload.config);
      setVersion(payload.version);
      applyConfig(payload.config);
      setNotice({ tone: "ok", text: t.layout.noticeReset });
    } catch {
      setNotice({ tone: "error", text: t.layout.noticeError });
    } finally {
      setSaving(false);
    }
  };

  const shellModeOptions: Array<{ value: ShellMode; label: string }> = [
    { value: "sidebar-left", label: t.layout.modeSidebarLeft },
    { value: "sidebar-right", label: t.layout.modeSidebarRight },
    { value: "compact-rail", label: t.layout.modeCompactRail },
  ];

  const widthOptions: Array<{ value: SidebarWidth; label: string }> = [
    { value: "normal", label: t.layout.widthNormal },
    { value: "wide", label: t.layout.widthWide },
  ];

  const densityOptions: Array<{ value: NavDensity; label: string }> = [
    { value: "compact", label: t.layout.densityCompact },
    { value: "comfortable", label: t.layout.densityComfortable },
  ];

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-6xl px-[max(16px,env(safe-area-inset-left,0px))] py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-ink">
                {t.layout.title}
              </h1>
              {isDirty && (
                <span className="rounded bg-warn-soft px-2 py-0.5 font-mono text-[10px] font-medium text-warn-text">
                  {t.layout.unsavedBadge}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-ink-subtle">{t.layout.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Quick theme switcher */}
            <div className="inline-flex items-center rounded-md border border-line bg-surface-subtle p-0.5">
              {(
                [
                  { id: "light", Icon: Sun },
                  { id: "dark", Icon: Moon },
                  { id: "system", Icon: Monitor },
                ] as const
              ).map(({ id, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTheme(id)}
                  title={id}
                  aria-label={id}
                  className={`rounded p-1.5 transition-colors ${
                    theme === id
                      ? "bg-accent-soft text-accent ring-1 ring-inset ring-accent-border"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void reload()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
              title={t.layout.reload}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={() => void handleReset()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t.layout.resetDefault}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || !isDirty}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? t.layout.saving : t.layout.save}
            </button>
          </div>
        </div>

        {notice && (
          <div
            className={`mt-4 flex items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs ${
              notice.tone === "ok"
                ? "border-accent-border bg-accent-soft text-accent"
                : "border-danger-border bg-danger-soft text-danger-text"
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-[11px] underline opacity-80 hover:opacity-100"
            >
              OK
            </button>
          </div>
        )}

        {/* Studio Tab Navigation */}
        <div className="mt-6 flex flex-wrap gap-1.5 border-b border-line pb-3">
          {(
            [
              {
                id: "styles",
                label: t.layout.studioTabStyles,
                Icon: Sparkles,
              },
              {
                id: "tokens",
                label: t.layout.studioTabTokens,
                Icon: Palette,
              },
              {
                id: "layout",
                label: t.layout.studioTabLayout,
                Icon: LayoutGrid,
              },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setStudioTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                studioTab === id
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {studioTab === "styles" && (
          <div className="mt-6 space-y-6">
            {/* Asymmetric Bento Live Preview Stage */}
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Featured Hero Tile */}
              <div className="nura-card flex min-w-0 flex-col justify-between gap-5 p-5 lg:col-span-7">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                      {t.layout.liveStageTitle}
                    </span>
                    <span className="rounded bg-accent-soft px-2 py-0.5 font-mono text-[10px] font-semibold text-accent">
                      {activeStylePreset
                        ? locale === "vi"
                          ? activeStylePreset.labelVi
                          : activeStylePreset.labelEn
                        : draft.styleId}
                    </span>
                    <span className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] uppercase text-ink-muted">
                      {activeStylePreset?.axes.motion ?? "crisp"}
                    </span>
                  </div>
                  <h3 className="mt-3 text-xl font-semibold leading-tight tracking-tight text-ink sm:text-2xl">
                    Nura Agent Studio
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-ink-subtle">
                    {locale === "vi"
                      ? "Khung xem trước phản ánh tức thì màu sắc, font chữ, bo góc, độ nổi, họa tiết nền và hiệu ứng hover của phong cách đang chọn."
                      : "Live stage reflecting palette, typography, radius, elevation, surface texture, and hover motion of the active style."}
                  </p>
                </div>

                {/* Mini assistant bubble + actions */}
                <div className="space-y-3">
                  <div className="nura-card-flat flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
                        Deep Research
                      </div>
                      <div className="truncate text-xs text-ink">
                        &ldquo;Synthesizing 14 verified sources...&rdquo;
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-accent">
                      100%
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="nura-btn-primary px-3.5 py-1.5 text-xs font-semibold"
                    >
                      {t.layout.liveStagePrimaryBtn}
                    </button>
                    <button
                      type="button"
                      className="nura-btn-outline px-3 py-1.5 text-xs font-medium"
                    >
                      {t.layout.liveStageSecondaryBtn}
                    </button>
                  </div>
                </div>
              </div>

              {/* Right Bento KPI & Specs Stack */}
              <div className="grid min-w-0 grid-cols-2 gap-3 lg:col-span-5">
                <div className="nura-card-flat flex flex-col justify-between p-4">
                  <div className="text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                    Agents
                  </div>
                  <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-ink">
                    12
                  </div>
                </div>
                <div className="nura-card-flat flex flex-col justify-between p-4">
                  <div className="text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                    Success
                  </div>
                  <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-accent">
                    99.2%
                  </div>
                </div>
                <div className="nura-card-flat col-span-2 flex flex-wrap items-center justify-between gap-2 p-4">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                      Design Tokens
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-ink-muted">
                      r:{activeStylePreset?.axes.radiusMd ?? "6px"} · b:
                      {activeStylePreset?.axes.borderW ?? "1px"} · f:
                      {activeStylePreset?.axes.font ?? "sans"} · p:
                      {activeStylePreset?.axes.pattern ?? "none"}
                    </div>
                  </div>
                  <span className="rounded bg-warn-soft px-2 py-0.5 font-mono text-[10px] font-semibold text-warn-text">
                    184ms p95
                  </span>
                </div>
              </div>
            </section>

            <ThemeStyleGallery
              activeStyleId={draft.styleId}
              onSelectStyle={handleSelectStyle}
            />
          </div>
        )}

        {studioTab === "tokens" && (
          <div className="mt-6">
            <ThemeTokensEditor
              value={draft.themeTokens}
              onChange={(themeTokens) => updateDraft({ ...draft, themeTokens })}
            />
          </div>
        )}

        {studioTab === "layout" && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-5">
          {/* Left column: Shell options & Role presets */}
          <div className="space-y-5 lg:col-span-2">
            <section className="space-y-4 rounded-lg border border-line bg-surface-subtle p-4">
              <h2 className="text-sm font-semibold text-ink">
                {t.layout.sidebarSettingsTitle}
              </h2>

              <div>
                <div className="mb-1.5 text-xs font-medium text-ink-muted">
                  {t.layout.shellModeLabel}
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                  {shellModeOptions.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        updateDraft({ ...draft, shellMode: opt.value })
                      }
                      className={`rounded-md border px-2 py-1.5 text-xs font-medium transition-colors ${
                        draft.shellMode === opt.value
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-line bg-surface text-ink-muted hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {draft.shellMode !== "compact-rail" && (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-ink-muted">
                    {t.layout.widthLabel}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {widthOptions.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() =>
                          updateDraft({ ...draft, sidebarWidth: opt.value })
                        }
                        className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          draft.sidebarWidth === opt.value
                            ? "border-accent bg-accent-soft text-accent"
                            : "border-line bg-surface text-ink-muted hover:text-ink"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="mb-1.5 text-xs font-medium text-ink-muted">
                  {t.layout.densityLabel}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {densityOptions.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        updateDraft({ ...draft, navDensity: opt.value })
                      }
                      className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        draft.navDensity === opt.value
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-line bg-surface text-ink-muted hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <section className="space-y-3 rounded-lg border border-line bg-surface-subtle p-4">
              <h2 className="text-sm font-semibold text-ink">
                {t.layout.footerTitle}
              </h2>

              {[
                {
                  key: "showBrandTitle" as const,
                  label: t.layout.showBrandTitle,
                },
                {
                  key: "enableCommandPalette" as const,
                  label: t.layout.enableCommandPalette,
                },
                {
                  key: "showThemeToggle" as const,
                  label: t.layout.showThemeToggle,
                },
                {
                  key: "showLanguageToggle" as const,
                  label: t.layout.showLanguageToggle,
                },
                {
                  key: "showWorkspaceStatus" as const,
                  label: t.layout.showWorkspaceStatus,
                },
              ].map((toggle) => (
                <label
                  key={toggle.key}
                  className="flex cursor-pointer items-center justify-between gap-3 text-xs text-ink-body"
                >
                  <span>{toggle.label}</span>
                  <input
                    type="checkbox"
                    checked={draft[toggle.key]}
                    onChange={(e) =>
                      updateDraft({ ...draft, [toggle.key]: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                </label>
              ))}
            </section>

            <section className="space-y-3 rounded-lg border border-line bg-surface-subtle p-4">
              <h2 className="text-sm font-semibold text-ink">
                {t.layout.rolePresetsTitle}
              </h2>
              <p className="text-xs text-ink-subtle">
                {t.layout.rolePresetsHint}
              </p>

              <div className="inline-flex w-full rounded-md border border-line bg-surface p-0.5">
                {ROLE_KEYS.map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => setActiveRole(role)}
                    className={`flex-1 rounded px-2 py-1 font-mono text-[11px] font-medium transition-colors ${
                      activeRole === role
                        ? "bg-accent text-white"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {role}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {draft.navItems.map((item) => {
                  const locked =
                    (activeRole === "admin" || activeRole === "infra") &&
                    LOCKED_VISIBLE_NAV_ITEMS.has(item.id);
                  const hidden = (
                    draft.roleHiddenItems[activeRole] ?? []
                  ).includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded border px-2 py-1.5 text-[11px] ${
                        hidden
                          ? "border-line bg-surface opacity-60"
                          : "border-accent-border bg-surface text-ink"
                      } ${locked ? "cursor-not-allowed" : ""}`}
                    >
                      <span className="truncate">{t.nav[item.id]}</span>
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={!hidden}
                        onChange={() => toggleRoleHidden(activeRole, item.id)}
                        className="accent-[var(--accent)]"
                      />
                    </label>
                  );
                })}
              </div>
            </section>

            <div className="rounded-lg border border-line bg-surface p-3.5 text-xs">
              <Link
                href="/languages"
                className="font-medium text-accent hover:underline"
              >
                {t.layout.manageLanguagesLink} →
              </Link>
            </div>
          </div>

          {/* Right column: Grouped Drag-and-Drop Menu Manager */}
          <section className="rounded-lg border border-line bg-surface p-4 lg:col-span-3">
            <h2 className="text-sm font-semibold text-ink">
              {t.layout.menuOrderTitle}
            </h2>
            <p className="mt-1 text-xs text-ink-subtle">{t.layout.dragHint}</p>

            <div className="mt-4 space-y-4">
              {draft.groups.map((group) => {
                const itemsInGroup = draft.navItems.filter(
                  (item) => item.groupId === group.id,
                );
                const isGroupDropActive = dropTargetId === `group:${group.id}`;

                return (
                  <div
                    key={group.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDropTargetId(`group:${group.id}`);
                    }}
                    onDragLeave={() => {
                      if (dropTargetId === `group:${group.id}`) {
                        setDropTargetId(null);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOnGroup(group.id);
                    }}
                    className={`rounded-md border transition-colors ${
                      isGroupDropActive
                        ? "border-accent bg-accent-tint"
                        : "border-line bg-surface-subtle/50"
                    }`}
                  >
                    <div className="flex items-center justify-between border-b border-line-subtle px-3 py-2">
                      <button
                        type="button"
                        onClick={() => toggleGroupCollapsed(group.id)}
                        className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted hover:text-ink"
                      >
                        <span>{groupLabels[group.id]}</span>
                        <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-faint">
                          {itemsInGroup.length}
                        </span>
                      </button>
                      <span className="font-mono text-[10px] text-ink-faint">
                        {group.collapsed ? "collapsed" : "expanded"}
                      </span>
                    </div>

                    <ul className="divide-y divide-line-subtle">
                      {itemsInGroup.length === 0 ? (
                        <li className="px-3 py-4 text-center text-[11px] text-ink-faint">
                          —
                        </li>
                      ) : (
                        itemsInGroup.map((item, idx) => {
                          const meta = NAV_REGISTRY_MAP.get(item.id);
                          if (!meta) return null;
                          const locked = LOCKED_VISIBLE_NAV_ITEMS.has(item.id);
                          const isDropRow = dropTargetId === `item:${item.id}`;

                          return (
                            <li
                              key={item.id}
                              draggable
                              onDragStart={() => setDraggedId(item.id)}
                              onDragEnd={() => {
                                setDraggedId(null);
                                setDropTargetId(null);
                              }}
                              onDragOver={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setDropTargetId(`item:${item.id}`);
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleDropOnItem(item.id);
                              }}
                              className={`flex items-center justify-between gap-2 px-3 py-2 text-xs transition-colors ${
                                item.visible
                                  ? "bg-surface"
                                  : "bg-surface-subtle opacity-60"
                              } ${
                                isDropRow
                                  ? "ring-2 ring-inset ring-accent"
                                  : ""
                              } ${draggedId === item.id ? "opacity-40" : ""}`}
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2">
                                <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-ink-placeholder active:cursor-grabbing" />
                                <NavIcon
                                  name={meta.icon}
                                  className="h-3.5 w-3.5 shrink-0 text-ink-faint"
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate font-medium text-ink">
                                      {t.nav[item.id]}
                                    </span>
                                    {locked && (
                                      <span className="inline-flex items-center gap-1 rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ink-faint">
                                        <Lock className="h-2.5 w-2.5" />
                                        {t.layout.lockedLabel}
                                      </span>
                                    )}
                                  </div>
                                  <div className="font-mono text-[10px] text-ink-faint">
                                    {meta.href}
                                  </div>
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => moveItemByDelta(item.id, -1)}
                                  title={t.layout.moveUp}
                                  className="rounded border border-line p-1 text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-30"
                                >
                                  <ArrowUp className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === itemsInGroup.length - 1}
                                  onClick={() => moveItemByDelta(item.id, 1)}
                                  title={t.layout.moveDown}
                                  className="rounded border border-line p-1 text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-30"
                                >
                                  <ArrowDown className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={locked}
                                  onClick={() => toggleItemVisibility(item.id)}
                                  title={
                                    item.visible
                                      ? t.layout.hideItem
                                      : t.layout.showItem
                                  }
                                  className={`ml-1 rounded border p-1 transition-colors disabled:opacity-30 ${
                                    item.visible
                                      ? "border-accent-border bg-accent-soft text-accent"
                                      : "border-line bg-surface text-ink-faint hover:text-ink"
                                  }`}
                                >
                                  {item.visible ? (
                                    <Eye className="h-3.5 w-3.5" />
                                  ) : (
                                    <EyeOff className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              </div>
                            </li>
                          );
                        })
                      )}
                    </ul>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
        )}
      </div>
    </WorkspaceShell>
  );
}
