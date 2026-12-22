"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  BookOpen,
  Bot,
  CalendarClock,
  Cpu,
  FileCheck2,
  Languages,
  Layers,
  MessageSquare,
  Monitor,
  Moon,
  Palette,
  Plug,
  Shield,
  Sun,
} from "lucide-react";
import { useI18n } from "@/i18n/context";
import { LOCALES, LOCALE_LABELS, type Messages } from "@/i18n/messages";
import { THEMES, useTheme, type Theme } from "@/theme/context";

const NAV_ITEMS: Array<{
  href: string;
  key: keyof Pick<
    Messages["nav"],
    | "chat"
    | "agents"
    | "connections"
    | "schedules"
    | "models"
    | "permissions"
    | "governance"
    | "readiness"
    | "lessons"
  >;
  icon: typeof MessageSquare;
}> = [
  { href: "/", key: "chat", icon: MessageSquare },
  { href: "/agents", key: "agents", icon: Bot },
  { href: "/connections", key: "connections", icon: Plug },
  { href: "/schedules", key: "schedules", icon: CalendarClock },
  { href: "/models", key: "models", icon: Cpu },
  { href: "/permissions", key: "permissions", icon: Shield },
  { href: "/governance", key: "governance", icon: FileCheck2 },
  { href: "/readiness", key: "readiness", icon: Activity },
  { href: "/lessons", key: "lessons", icon: BookOpen },
];

const THEME_ICONS: Record<Theme, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Monitor,
};

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { locale, setLocale, t } = useI18n();
  const { theme, setTheme } = useTheme();

  const themeLabels: Record<Theme, string> = {
    light: t.nav.themeLight,
    dark: t.nav.themeDark,
    system: t.nav.themeSystem,
  };

  return (
    <div className="flex min-h-screen bg-surface text-ink">
      <aside className="sticky top-0 flex h-screen w-52 shrink-0 flex-col border-r border-line bg-surface-sidebar px-3 py-4">
        <Link href="/" className="mb-6 flex items-center gap-2.5 px-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-accent text-white">
            <Layers className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-ink">
            Nura
          </span>
        </Link>

        <nav className="flex-1 space-y-0.5" aria-label={t.nav.ariaLabel}>
          {NAV_ITEMS.map(({ href, key, icon: Icon }) => {
            const active =
              href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors ${
                  active
                    ? "bg-surface text-accent shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-line"
                    : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? "text-accent" : "text-ink-faint"
                  }`}
                />
                {t.nav[key]}
              </Link>
            );
          })}
        </nav>

        <div className="space-y-2.5 border-t border-line px-2 pt-3">
          <div
            className="flex items-center justify-between gap-2"
            aria-label={t.nav.themeLabel}
          >
            <div className="flex items-center gap-1.5 text-xs text-ink-subtle">
              <Palette className="h-3.5 w-3.5 shrink-0" />
              <span>{t.nav.themeLabel}</span>
            </div>
            <div className="inline-flex rounded border border-line bg-surface p-0.5">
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

          <div
            className="flex items-center justify-between gap-2"
            aria-label={t.nav.languageLabel}
          >
            <div className="flex items-center gap-1.5 text-xs text-ink-subtle">
              <Languages className="h-3.5 w-3.5 shrink-0" />
              <span>{t.nav.languageLabel}</span>
            </div>
            <div className="inline-flex rounded border border-line bg-surface p-0.5">
              {LOCALES.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => setLocale(code)}
                  aria-pressed={locale === code}
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                    locale === code
                      ? "bg-accent text-white"
                      : "text-ink-subtle hover:text-ink"
                  }`}
                >
                  {LOCALE_LABELS[code]}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-ink-subtle">
            <span className="h-2 w-2 rounded-full bg-[#10b981]" />
            <span className="truncate">{t.nav.localWorkspace}</span>
          </div>
        </div>
      </aside>

      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
