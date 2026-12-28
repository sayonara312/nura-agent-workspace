"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Languages,
  Layers,
  Menu,
  Monitor,
  Moon,
  Search,
  Sun,
  X,
} from "lucide-react";
import { useI18n } from "@/i18n/context";
import { THEMES, useTheme, type Theme } from "@/theme/context";
import { CommandPalette, type StaticNavItem } from "./command-palette";
import { NavIcon } from "./nav-icon";
import {
  NotificationBellButton,
  NotificationPanel,
  useNotifications,
} from "./notification-center";

const THEME_ICONS: Record<Theme, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Monitor,
};

export const CORE_NAV_ITEMS: readonly StaticNavItem[] = [
  { id: "chat", href: "/", icon: "message-square", group: "core" },
  { id: "autopilot", href: "/autopilot", icon: "sparkles", group: "core" },
  { id: "agents", href: "/agents", icon: "bot", group: "core" },
  { id: "schedules", href: "/schedules", icon: "calendar-clock", group: "operations" },
  { id: "connections", href: "/connections", icon: "plug", group: "operations" },
  { id: "governance", href: "/governance", icon: "file-check", group: "governance" },
];

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { locale, setLocale, availableLocales, t } = useI18n();
  const { theme, setTheme } = useTheme();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const notifications = useNotifications();

  const toggleNotifications = () => {
    setNotifOpen((prev) => {
      const next = !prev;
      if (next) void notifications.refresh();
      return next;
    });
  };

  const themeLabels: Record<Theme, string> = {
    light: t.nav.themeLight,
    dark: t.nav.themeDark,
    system: t.nav.themeSystem,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const renderSidebarContent = (onNavigate?: () => void) => (
    <>
      <div className="mb-4 flex items-center justify-between px-2">
        <Link href="/" onClick={onNavigate} className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-accent text-white">
            <Layers className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-ink">
            Nura
          </span>
        </Link>
        <div className="flex items-center gap-1">
          <NotificationBellButton
            compact
            unreadCount={notifications.unreadCount}
            urgentCount={notifications.urgentCount}
            open={notifOpen}
            onClick={toggleNotifications}
          />
          {onNavigate && (
            <button
              type="button"
              onClick={onNavigate}
              aria-label="Close menu"
              className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink md:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        className="mb-3 flex w-full items-center justify-between gap-2 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink-faint transition-colors hover:border-accent-border hover:text-ink"
      >
        <span className="flex items-center gap-2">
          <Search className="h-3.5 w-3.5" />
          <span>{t.layout.commandPaletteTrigger}</span>
        </span>
        <kbd className="rounded border border-line bg-surface-subtle px-1 py-0.5 font-mono text-[9px]">
          Ctrl K
        </kbd>
      </button>

      <nav className="flex-1 space-y-1 overflow-y-auto">
        {CORE_NAV_ITEMS.map((item) => {
          const isActive =
            item.href === "/"
              ? pathname === "/"
              : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.id}
              href={item.href}
              onClick={onNavigate}
              className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors ${
                isActive
                  ? "bg-accent-soft text-accent"
                  : "text-ink-muted hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <NavIcon name={item.icon} className="h-4 w-4 shrink-0" />
              <span className="truncate">{t.nav[item.id]}</span>
            </Link>
          );
        })}
      </nav>

      <div className="mt-auto space-y-3 border-t border-line pt-3 px-1">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] text-ink-faint">
            <Languages className="h-3.5 w-3.5" />
            <span>{t.nav.languages}</span>
          </span>
          <div className="inline-flex rounded border border-line bg-surface p-0.5">
            {availableLocales.map((loc) => (
              <button
                key={loc.code}
                type="button"
                onClick={() => setLocale(loc.code)}
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase transition-colors ${
                  locale === loc.code
                    ? "bg-surface-sidebar text-ink"
                    : "text-ink-faint hover:text-ink"
                }`}
              >
                {loc.code}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-1 rounded-md border border-line bg-surface p-0.5">
          {THEMES.map((mode) => {
            const Icon = THEME_ICONS[mode];
            const active = theme === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => setTheme(mode)}
                title={themeLabels[mode]}
                aria-label={themeLabels[mode]}
                className={`flex flex-1 items-center justify-center rounded py-1 transition-colors ${
                  active
                    ? "bg-surface-sidebar text-ink"
                    : "text-ink-faint hover:text-ink"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            );
          })}
        </div>
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink md:flex-row">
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
        <div className="flex items-center gap-1.5">
          <NotificationBellButton
            compact
            unreadCount={notifications.unreadCount}
            urgentCount={notifications.urgentCount}
            open={notifOpen}
            onClick={toggleNotifications}
          />
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label={t.layout.commandPaletteTrigger}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface text-ink-muted"
          >
            <Search className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/40 md:hidden"
          onClick={() => setMobileOpen(false)}
        >
          <aside
            className="flex h-full w-64 max-w-[82vw] flex-col border-r border-line bg-surface-sidebar px-3 py-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {renderSidebarContent(() => setMobileOpen(false))}
          </aside>
        </div>
      )}

      <aside className="sticky top-0 hidden h-screen w-52 shrink-0 flex-col border-r border-line bg-surface-sidebar px-3 py-4 md:flex">
        {renderSidebarContent()}
      </aside>

      <div className="min-w-0 flex-1">{children}</div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={CORE_NAV_ITEMS}
      />

      <NotificationPanel
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        shellMode="sidebar-left"
        sidebarWidth="normal"
        notifications={notifications}
      />
    </div>
  );
}
