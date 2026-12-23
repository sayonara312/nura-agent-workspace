"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/i18n/context";
import { useTheme } from "@/theme/context";
import {
  THEME_STYLE_PRESETS,
  type ThemeStyleCategory,
  type ThemeStyleId,
  type ThemeStylePreset,
  type ThemeTokenMode,
} from "@/theme/tokens";
import { StyleFilterBar } from "./style-gallery/style-filter-bar";
import { StyleShowcaseCard } from "./style-gallery/style-showcase-card";
import { StyleSpotlightHero } from "./style-gallery/style-spotlight-hero";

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

  const categoryCounts = useMemo(() => {
    const counts: Record<ThemeStyleCategory, number> = {
      all: THEME_STYLE_PRESETS.length,
      iconic: 0,
      retro: 0,
      minimal: 0,
      expressive: 0,
    };
    for (const preset of THEME_STYLE_PRESETS) {
      counts[preset.category] += 1;
    }
    return counts;
  }, []);

  const filteredPresets = useMemo(
    () =>
      category === "all"
        ? THEME_STYLE_PRESETS
        : THEME_STYLE_PRESETS.filter((p) => p.category === category),
    [category],
  );

  const activePreset = useMemo(
    () =>
      THEME_STYLE_PRESETS.find((p) => p.id === activeStyleId) ??
      THEME_STYLE_PRESETS[0],
    [activeStyleId],
  );

  return (
    <div className="space-y-6">
      <StyleSpotlightHero
        preset={activePreset}
        previewMode={previewMode}
        locale={locale}
        categoryLabel={categoryLabels[activePreset.category]}
        liveStageTitle={t.layout.liveStageTitle}
        primaryBtnLabel={t.layout.liveStagePrimaryBtn}
        secondaryBtnLabel={t.layout.liveStageSecondaryBtn}
      />

      <div className="space-y-4">
        <StyleFilterBar
          title={t.layout.styleGalleryTitle}
          hint={t.layout.styleGalleryHint}
          locale={locale}
          category={category}
          onCategoryChange={setCategory}
          categoryLabels={categoryLabels}
          categoryCounts={categoryCounts}
          filteredCount={filteredPresets.length}
          totalCount={THEME_STYLE_PRESETS.length}
          previewMode={previewMode}
          onPreviewModeChange={setCardModeOverride}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredPresets.map((preset) => (
            <StyleShowcaseCard
              key={preset.id}
              preset={preset}
              isActive={preset.id === activeStyleId}
              previewMode={previewMode}
              locale={locale}
              onSelect={onSelectStyle}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
