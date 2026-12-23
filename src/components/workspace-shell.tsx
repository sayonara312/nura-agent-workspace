"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  Languages,
  Layers,
  Menu,
  Monitor,
  Moon,
  Palette,
  Search,
  Sun,
  X,
} from "lucide-react";
import { useI18n } from "@/i18n/context";
import { NAV_REGISTRY_MAP, type NavGroupId } from "@/layout/config";
import { useLayoutConfig } from "@/layout/context";
import { THEMES, useTheme, type Theme } from "@/theme/context";
import { CommandPalette } from "./command-palette";
import { NavIcon } from "./nav-icon";

const THEME_ICONS: Record<Theme, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Monitor,
};

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { locale, setLocale, availableLocales, t } = useI18n();
  const { theme, setTheme } = useTheme();
  const { config, applyConfig } = useLayoutConfig();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const themeLabels: Record<Theme, string> = {
    light: t.nav.themeLight,
    dark: t.nav.themeDark,
    system: t.nav.themeSystem,
  };

  const groupLabels: Record<NavGroupId, string> = useMemo(
    () => ({
      core: t.layout.groupCore,
      operations: t.layout.groupOperations,
      governance: t.layout.groupGovernance,
      system: t.layout.groupSystem,
    }),
    [t],
  );

  // Global Ctrl+K / Cmd+K shortcut for Command Palette
  useEffect(() => {
    if (!config.enableCommandPalette) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [config.enableCommandPalette]);

  const isCompactRail = config.shellMode === "compact-rail";
  const isRightSidebar = config.shellMode === "sidebar-right";
  const sidebarWidthClass = isCompactRail
    ? "w-16 px-2"
    : config.sidebarWidth === "wide"
      ? "w-64 px-3.5"
      : "w-52 px-3";
  const borderClass = isRightSidebar ? "border-l" : "border-r";
  const containerDirClass = isRightSidebar ? "md:flex-row-reverse" : "md:flex-row";
  const navPaddingClass =
    config.navDensity === "compact"
      ? "py-1.5 text-[12px]"
      : "py-2 text-[13px]";

  const visibleItems = useMemo(
    () => config.navItems.filter((item) => item.visible),
    [config.navItems],
  );

  const groupedSections = useMemo(() => {
    return config.groups
      .map((group) => ({
        ...group,
        items: visibleItems.filter((item) => item.groupId === group.id),
      }))
      .filter((group) => group.items.length > 0);
  }, [config.groups, visibleItems]);

  const toggleGroupCollapsed = (groupId: NavGroupId) => {
    applyConfig({
      ...config,
      groups: config.groups.map((g) =>
        g.id === groupId ? { ...g, collapsed: !g.collapsed } : g,
      ),
    });
  };

  const showAnyFooter =
    config.showThemeToggle ||
    config.showLanguageToggle ||
    config.showWorkspaceStatus;

  const renderSidebarContent = (compact: boolean, closeDrawer?: () => void) => (
    <>
      <div
        className={`mb-4 flex items-center ${
          compact ? "justify-center px-0" : "justify-between px-2"
        }`}
      >
        <Link
          href="/"
          title="Nura"
          onClick={closeDrawer}
          className="flex min-w-0 items-center gap-2.5"
        >
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent text-white">
            <Layers className="h-4 w-4" />
          </div>
          {!compact && config.showBrandTitle && (
            <span className="truncate text-sm font-semibold tracking-tight text-ink">
              Nura
            </span>
          )}
        </Link>
        {closeDrawer && (
          <button
            type="button"
            onClick={closeDrawer}
            aria-label={t.layout.closeMenuLabel}
            className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink md:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {config.enableCommandPalette && (
        <button
          type="button"
          onClick={() => {
            closeDrawer?.();
            setPaletteOpen(true);
          }}
          title={`${t.layout.commandPaletteTrigger} (Ctrl+K)`}
          className={`mb-3 flex items-center gap-2 rounded-md border border-line bg-surface text-xs text-ink-faint transition-colors hover:bg-surface-hover hover:text-ink ${
            compact
              ? "mx-auto h-8 w-8 justify-center p-0"
              : "w-full justify-between px-2.5 py-1.5"
          }`}
        >
          <span className="flex items-center gap-1.5">
            <Search className="h-3.5 w-3.5 shrink-0" />
            {!compact && (
              <span className="truncate">{t.layout.commandPaletteTrigger}</span>
            )}
          </span>
          {!compact && (
            <kbd className="rounded border border-line px-1 font-mono text-[9px]">
              ⌘K
            </kbd>
          )}
        </button>
      )}

      <nav
        className="flex-1 space-y-3 overflow-y-auto"
        aria-label={t.nav.ariaLabel}
      >
        {groupedSections.map((group) => (
          <div key={group.id} className="space-y-0.5">
            {!compact && (
              <button
                type="button"
                onClick={() => toggleGroupCollapsed(group.id)}
                title={t.layout.groupCollapseHint}
                className="flex w-full items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-faint hover:text-ink"
              >
                <span className="truncate">{groupLabels[group.id]}</span>
                {group.collapsed ? (
                  <ChevronRight className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                )}
              </button>
            )}

            {(!group.collapsed || compact) &&
              group.items.map(({ id }) => {
                const meta = NAV_REGISTRY_MAP.get(id);
                if (!meta) return null;
                const label = t.nav[id];
                const active =
                  meta.href === "/"
                    ? pathname === "/"
                    : pathname.startsWith(meta.href);
                return (
                  <Link
                    key={id}
                    href={meta.href}
                    title={label}
                    aria-label={label}
                    onClick={closeDrawer}
                    className={`flex items-center gap-2.5 rounded-md font-medium transition-colors ${navPaddingClass} ${
                      compact ? "justify-center px-0" : "px-2.5"
                    } ${
                      active
                        ? "bg-surface text-accent shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-line"
                        : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                    }`}
                  >
                    <NavIcon
                      name={meta.icon}
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-accent" : "text-ink-faint"
                      }`}
                    />
                    {!compact && <span className="truncate">{label}</span>}
                  </Link>
                );
              })}
          </div>
        ))}
      </nav>

      {showAnyFooter && (
        <div
          className={`space-y-2.5 border-t border-line pt-3 ${
            compact ? "flex flex-col items-center px-0" : "px-2"
          }`}
        >
          {config.showThemeToggle && (
            <div
              className={`flex items-center ${
                compact ? "justify-center" : "justify-between gap-2"
              }`}
              aria-label={t.nav.themeLabel}
            >
              {!compact && (
                <div className="flex items-center gap-1.5 text-xs text-ink-subtle">
                  <Palette className="h-3.5 w-3.5 shrink-0" />
                  <span>{t.nav.themeLabel}</span>
                </div>
              )}
              <div
                className={`inline-flex rounded border border-line bg-surface p-0.5 ${
                  compact ? "flex-col gap-0.5" : ""
                }`}
              >
                {THEMES.map((mode) => {
                  const Icon = THEME_ICONS[mode];
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setTheme(mode)}
                      aria-pressed={theme === mode}
                      aria-label={themeLabels[mode]}
                      title={themeLabels[mode]}
                      className={`rounded p-1 transition-colors ${
                        theme === mode
                          ? "bg-accent text-white"
                          : "text-ink-subtle hover:text-ink"
                      }`}
                    >
                      <Icon className="h-3 w-3" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {config.showLanguageToggle && (
            <div
              className={`flex items-center ${
                compact ? "justify-center" : "justify-between gap-2"
              }`}
              aria-label={t.nav.languageLabel}
            >
              {!compact && (
                <div className="flex items-center gap-1.5 text-xs text-ink-subtle">
                  <Languages className="h-3.5 w-3.5 shrink-0" />
                  <span>{t.nav.languageLabel}</span>
                </div>
              )}
              <div
                className={`inline-flex flex-wrap rounded border border-line bg-surface p-0.5 ${
                  compact ? "flex-col gap-0.5" : ""
                }`}
              >
                {availableLocales.map((item) => (
                  <button
                    key={item.code}
                    type="button"
                    onClick={() => setLocale(item.code)}
                    title={item.nativeName}
                    aria-pressed={locale === item.code}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                      locale === item.code
                        ? "bg-accent text-white"
                        : "text-ink-subtle hover:text-ink"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {config.showWorkspaceStatus && (
            <div
              className="flex items-center gap-2 text-xs text-ink-subtle"
              title={t.nav.localWorkspace}
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-[#10b981]" />
              {!compact && (
                <span className="truncate">{t.nav.localWorkspace}</span>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );

  return (
    <div
      className={`flex min-h-screen flex-col bg-surface text-ink ${containerDirClass}`}
    >
      {/* Mobile Header */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface-sidebar px-[max(16px,env(safe-area-inset-left,0px))] py-2.5 md:hidden">
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-label={t.layout.openMenuLabel}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface text-ink"
        >
          <Menu className="h-4 w-4" />
        </button>
        <Link href="/" className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded bg-accent text-white">
            <Layers className="h-3.5 w-3.5" />
          </div>
          <span className="text-sm font-semibold text-ink">Nura</span>
        </Link>
        {config.enableCommandPalette ? (
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label={t.layout.commandPaletteTrigger}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface text-ink-muted"
          >
            <Search className="h-3.5 w-3.5" />
          </button>
        ) : (
          <span className="w-8" />
        )}
      </header>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/40 md:hidden"
          onClick={() => setMobileOpen(false)}
        >
          <aside
            className="flex h-full w-64 max-w-[82vw] flex-col border-r border-line bg-surface-sidebar px-3 py-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {renderSidebarContent(false, () => setMobileOpen(false))}
          </aside>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 flex-col border-line bg-surface-sidebar py-4 transition-[width] duration-150 md:flex ${sidebarWidthClass} ${borderClass}`}
      >
        {renderSidebarContent(isCompactRail)}
      </aside>

      <div className="min-w-0 flex-1">{children}</div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={visibleItems}
      />
    </div>
  );
}
