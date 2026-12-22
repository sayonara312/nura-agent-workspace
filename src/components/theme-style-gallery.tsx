"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { Check, Moon, Sparkles, Sun } from "lucide-react";
import { useI18n } from "@/i18n/context";
import { useTheme } from "@/theme/context";
import {
  THEME_STYLE_CATEGORIES,
  THEME_STYLE_PRESETS,
  getEffectiveTokenColor,
  type ThemeStyleCategory,
  type ThemeStyleId,
  type ThemeStylePreset,
  type ThemeTokenMode,
} from "@/theme/tokens";

type ThemeStyleGalleryProps = {
  activeStyleId: ThemeStyleId;
  onSelectStyle: (preset: ThemeStylePreset) => void;
};

function subscribeSystemColorScheme(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", onStoreChange);
  return () => mq.removeEventListener("change", onStoreChange);
}

function getSystemColorSchemeSnapshot(): ThemeTokenMode {
  if (typeof window === "undefined" || !window.matchMedia) {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function ThemeStyleGallery({
  activeStyleId,
  onSelectStyle,
}: ThemeStyleGalleryProps) {
  const { locale, t } = useI18n();
  const { theme } = useTheme();
  const [category, setCategory] = useState<ThemeStyleCategory>("all");
  const [cardModeOverride, setCardModeOverride] =
    useState<ThemeTokenMode | null>(null);
  const systemMode = useSyncExternalStore(
    subscribeSystemColorScheme,
    getSystemColorSchemeSnapshot,
    () => "light" as ThemeTokenMode,
  );

  const previewMode: ThemeTokenMode =
    cardModeOverride ??
    (theme === "dark" || theme === "light" ? theme : systemMode);

  const categoryLabels: Record<ThemeStyleCategory, string> = useMemo(
    () => ({
      all: locale === "vi" ? "Tất cả" : "All",
      iconic: locale === "vi" ? "Dev kinh điển" : "Iconic",
      retro: locale === "vi" ? "Retro & Kỹ thuật" : "Retro & Tech",
      minimal: locale === "vi" ? "Tối giản" : "Minimal",
      expressive: locale === "vi" ? "Cá tính" : "Expressive",
    }),
    [locale],
  );

  const filteredPresets = useMemo(
    () =>
      category === "all"
        ? THEME_STYLE_PRESETS
        : THEME_STYLE_PRESETS.filter((p) => p.category === category),
    [category],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink">
              {t.layout.styleGalleryTitle}
            </h2>
            <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-faint">
              {filteredPresets.length}/{THEME_STYLE_PRESETS.length}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-ink-subtle">
            {t.layout.styleGalleryHint}
          </p>
        </div>

        {/* Gallery Card Preview Mode Toggle */}
        <div className="inline-flex items-center rounded-md border border-line bg-surface-subtle p-0.5">
          <button
            type="button"
            onClick={() => setCardModeOverride("light")}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              previewMode === "light"
                ? "bg-surface text-ink shadow-xs"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <Sun className="h-3 w-3" />
            Light
          </button>
          <button
            type="button"
            onClick={() => setCardModeOverride("dark")}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              previewMode === "dark"
                ? "bg-surface text-ink shadow-xs"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <Moon className="h-3 w-3" />
            Dark
          </button>
        </div>
      </div>

      {/* Category filter pills */}
      <div className="flex flex-wrap gap-1.5">
        {THEME_STYLE_CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategory(cat)}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              category === cat
                ? "border-accent bg-accent-soft text-accent"
                : "border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink"
            }`}
          >
            {categoryLabels[cat]}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {filteredPresets.map((preset) => {
          const isActive = preset.id === activeStyleId;
          const surface = getEffectiveTokenColor(
            preset.tokens,
            previewMode,
            "--surface",
          );
          const subtle = getEffectiveTokenColor(
            preset.tokens,
            previewMode,
            "--surface-subtle",
          );
          const sidebar = getEffectiveTokenColor(
            preset.tokens,
            previewMode,
            "--surface-sidebar",
          );
          const line = getEffectiveTokenColor(
            preset.tokens,
            previewMode,
            "--line",
          );
          const ink = getEffectiveTokenColor(
            preset.tokens,
            previewMode,
            "--ink",
          );
          const accent = getEffectiveTokenColor(
            preset.tokens,
            previewMode,
            "--accent",
          );
          const accentSoft = getEffectiveTokenColor(
            preset.tokens,
            previewMode,
            "--accent-soft",
          );
          const shadow =
            previewMode === "dark"
              ? preset.axes.shadowCardDark
              : preset.axes.shadowCard;
          const bgPattern =
            preset.axes.pattern === "grid"
              ? `linear-gradient(to right, ${line}66 1px, transparent 1px), linear-gradient(to bottom, ${line}66 1px, transparent 1px)`
              : preset.axes.pattern === "dots"
                ? `radial-gradient(${line}88 1px, transparent 1px)`
                : preset.axes.pattern === "stripes"
                  ? `repeating-linear-gradient(-45deg, transparent, transparent 8px, ${line}44 8px, ${line}44 9px)`
                  : undefined;

          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelectStyle(preset)}
              style={{
                borderRadius: "var(--radius-lg)",
                borderWidth: isActive ? "2px" : "var(--border-w)",
              }}
              className={`group flex min-w-0 flex-col overflow-hidden border bg-surface text-left transition-all ${
                isActive
                  ? "border-accent ring-2 ring-accent/20"
                  : "border-line hover:border-line-strong"
              }`}
            >
              {/* Mini live UI preview */}
              <div
                className="relative flex h-[96px] w-full gap-2 p-2.5"
                style={{
                  backgroundColor: surface,
                  backgroundImage: bgPattern,
                  backgroundSize:
                    preset.axes.pattern === "grid"
                      ? "12px 12px"
                      : preset.axes.pattern === "dots"
                        ? "10px 10px"
                        : undefined,
                  borderBottom: `1px solid ${line}`,
                  fontFamily:
                    preset.axes.font === "mono"
                      ? "var(--font-jetbrains-mono), monospace"
                      : preset.axes.font === "serif"
                        ? "var(--font-editorial), Georgia, serif"
                        : "var(--font-inter), sans-serif",
                }}
              >
                {/* Mini sidebar */}
                <div
                  className="flex w-[42px] shrink-0 flex-col gap-1.5 p-1.5"
                  style={{
                    backgroundColor: sidebar,
                    border: `${preset.axes.borderW} ${
                      preset.axes.pattern === "bevel" ? "outset" : "solid"
                    } ${line}`,
                    borderRadius: preset.axes.radiusSm,
                  }}
                >
                  <div
                    className="h-2.5 w-2.5"
                    style={{
                      backgroundColor: accent,
                      borderRadius: preset.axes.radiusSm,
                    }}
                  />
                  <div
                    className="h-1.5 w-full"
                    style={{
                      backgroundColor: accentSoft,
                      borderRadius: preset.axes.radiusSm,
                    }}
                  />
                  <div
                    className="h-1.5 w-4/5 opacity-45"
                    style={{
                      backgroundColor: ink,
                      borderRadius: preset.axes.radiusSm,
                    }}
                  />
                  <div
                    className="h-1.5 w-3/5 opacity-30"
                    style={{
                      backgroundColor: ink,
                      borderRadius: preset.axes.radiusSm,
                    }}
                  />
                </div>

                {/* Mini content card */}
                <div
                  className="flex min-w-0 flex-1 flex-col justify-between p-2"
                  style={{
                    backgroundColor: subtle,
                    border: `${preset.axes.borderW} ${
                      preset.axes.pattern === "bevel" ? "outset" : "solid"
                    } ${line}`,
                    borderRadius: preset.axes.radiusMd,
                    boxShadow: shadow === "none" ? undefined : shadow,
                  }}
                >
                  <div className="space-y-1">
                    <div
                      className="h-2 w-3/4"
                      style={{
                        backgroundColor: ink,
                        borderRadius: preset.axes.radiusSm,
                      }}
                    />
                    <div
                      className="h-1.5 w-1/2 opacity-45"
                      style={{
                        backgroundColor: ink,
                        borderRadius: preset.axes.radiusSm,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className="inline-block px-1.5 py-0.5 text-[9px] font-semibold"
                      style={{
                        backgroundColor: accentSoft,
                        color: previewMode === "dark" ? ink : accent,
                        border: `1px solid ${line}`,
                        borderRadius: preset.axes.radiusSm,
                      }}
                    >
                      {preset.axes.font === "mono"
                        ? "MONO"
                        : preset.axes.font === "serif"
                          ? "SERIF"
                          : "UI"}
                    </span>
                    <span
                      className="inline-block h-3.5 w-9"
                      style={{
                        backgroundColor: accent,
                        borderRadius: preset.axes.radiusSm,
                      }}
                    />
                  </div>
                </div>

                {isActive && (
                  <span
                    className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-white shadow-sm"
                    aria-hidden="true"
                  >
                    <Check className="h-3 w-3" />
                  </span>
                )}
              </div>

              {/* Meta */}
              <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-ink">
                    {locale === "vi" ? preset.labelVi : preset.labelEn}
                  </div>
                  <div className="truncate text-[10px] text-ink-faint">
                    {locale === "vi" ? preset.tagVi : preset.tagEn}
                  </div>
                </div>
                <span
                  className="h-3.5 w-3.5 shrink-0 rounded-full border border-line-strong"
                  style={{ backgroundColor: accent }}
                  aria-hidden="true"
                />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
