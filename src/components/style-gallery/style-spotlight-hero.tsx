"use client";

import { Award, CheckCircle2, Layers, Sparkles } from "lucide-react";
import type { ThemeStylePreset, ThemeTokenMode } from "@/theme/tokens";
import { computeStyleScores, getPresetSurfaceTokens } from "./style-metrics";

type StyleSpotlightHeroProps = {
  preset: ThemeStylePreset;
  previewMode: ThemeTokenMode;
  locale: string;
  categoryLabel: string;
  liveStageTitle: string;
  primaryBtnLabel: string;
  secondaryBtnLabel: string;
};

export function StyleSpotlightHero({
  preset,
  previewMode,
  locale,
  categoryLabel,
  liveStageTitle,
  primaryBtnLabel,
  secondaryBtnLabel,
}: StyleSpotlightHeroProps) {
  const tokens = getPresetSurfaceTokens(preset, previewMode);
  const scores = computeStyleScores(preset, previewMode);
  const label = locale === "vi" ? preset.labelVi : preset.labelEn;
  const tagline = locale === "vi" ? preset.tagVi : preset.tagEn;

  return (
    <section
      aria-label={liveStageTitle}
      className="overflow-hidden border border-line bg-surface transition-colors"
      style={{ borderRadius: "var(--radius-lg)" }}
    >
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* Left: Live Editorial Showcase Stage */}
        <div
          data-morph={preset.axes.morph ?? "default"}
          className="relative flex min-w-0 flex-col justify-between gap-5 p-5 sm:p-6 lg:col-span-7"
          style={
            {
              backgroundColor: tokens.surface,
              backgroundImage: tokens.backgroundImage,
              backgroundSize: tokens.backgroundSize,
              fontFamily: tokens.fontFamily,
              borderBottom: `1px solid ${tokens.line}`,
              "--surface": tokens.surface,
              "--surface-subtle": tokens.subtle,
              "--surface-sidebar": tokens.sidebar,
              "--line": tokens.line,
              "--line-strong": tokens.ink,
              "--ink": tokens.ink,
              "--ink-muted": tokens.inkMuted,
              "--accent": tokens.accent,
              "--accent-soft": tokens.accentSoft,
              "--radius-sm": preset.axes.radiusSm,
              "--radius-md": preset.axes.radiusMd,
              "--radius-lg": preset.axes.radiusLg,
              "--border-w": preset.axes.borderW,
              "--shadow-card": tokens.shadow,
            } as React.CSSProperties
          }
        >
          {/* Stage Top Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider"
                style={{
                  backgroundColor: tokens.accentSoft,
                  color: previewMode === "dark" ? tokens.ink : tokens.accent,
                  border: `1px solid ${tokens.line}`,
                  borderRadius: preset.axes.radiusSm,
                }}
              >
                <Award className="h-3 w-3" aria-hidden="true" />
                {locale === "vi" ? "Đang chọn" : "Spotlight"}
              </span>
              <span
                className="px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider"
                style={{
                  backgroundColor: tokens.subtle,
                  color: tokens.inkMuted,
                  border: `1px solid ${tokens.line}`,
                  borderRadius: preset.axes.radiusSm,
                }}
              >
                {categoryLabel}
              </span>
            </div>

            <div className="flex items-center gap-1.5" aria-hidden="true">
              <span
                className="h-2 w-2 rounded-full opacity-40"
                style={{ backgroundColor: tokens.ink }}
              />
              <span
                className="h-2 w-2 rounded-full opacity-40"
                style={{ backgroundColor: tokens.ink }}
              />
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: tokens.accent }}
              />
            </div>
          </div>

          {/* Stage Hero Content */}
          <div
            className={
              preset.axes.morph && preset.axes.morph !== "default"
                ? "nura-card min-w-0 space-y-4 p-4 sm:p-5"
                : "min-w-0 space-y-4 p-4 sm:p-5"
            }
            style={
              preset.axes.morph && preset.axes.morph !== "default"
                ? undefined
                : {
                    backgroundColor: tokens.subtle,
                    border: `${preset.axes.borderW} ${tokens.borderStyle} ${tokens.line}`,
                    borderRadius: preset.axes.radiusMd,
                    boxShadow: tokens.shadow === "none" ? undefined : tokens.shadow,
                  }
            }
          >
            <div className="space-y-1.5">
              <div
                className="text-[10px] font-semibold uppercase tracking-widest opacity-70"
                style={{ color: tokens.inkMuted }}
              >
                {liveStageTitle}
              </div>
              <h3
                className="text-xl font-bold leading-tight tracking-tight sm:text-2xl"
                style={{ color: tokens.ink }}
              >
                Nura Agent Studio
              </h3>
              <p
                className="max-w-xl text-xs leading-relaxed"
                style={{ color: tokens.inkMuted }}
              >
                {locale === "vi"
                  ? "Khung trưng bày phản ánh trực tiếp màu sắc, font chữ, bo góc, độ nổi và họa tiết nền của phong cách đang chọn."
                  : "Editorial stage reflecting live palette, typography, radius, elevation, and surface texture of the active style."}
              </p>
            </div>

            {/* Live mini research bar */}
            <div
              className="flex items-center justify-between gap-3 px-3 py-2"
              style={{
                backgroundColor: tokens.surface,
                border: `1px solid ${tokens.line}`,
                borderRadius: preset.axes.radiusSm,
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <CheckCircle2
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: tokens.accent }}
                  aria-hidden="true"
                />
                <span
                  className="truncate text-xs"
                  style={{ color: tokens.ink }}
                >
                  &ldquo;Synthesizing 14 verified sources...&rdquo;
                </span>
              </div>
              <span
                className="shrink-0 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums"
                style={{
                  backgroundColor: tokens.accentSoft,
                  color: previewMode === "dark" ? tokens.ink : tokens.accent,
                  borderRadius: preset.axes.radiusSm,
                }}
              >
                100%
              </span>
            </div>

            {/* Preview buttons */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span
                className={
                  preset.axes.morph && preset.axes.morph !== "default"
                    ? "nura-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold"
                    : "inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white"
                }
                style={
                  preset.axes.morph && preset.axes.morph !== "default"
                    ? undefined
                    : {
                        backgroundColor: tokens.accent,
                        borderRadius: preset.axes.radiusSm,
                      }
                }
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {primaryBtnLabel}
              </span>
              <span
                className={
                  preset.axes.morph && preset.axes.morph !== "default"
                    ? "nura-btn-outline inline-flex items-center px-3 py-1.5 text-xs font-medium"
                    : "inline-flex items-center px-3 py-1.5 text-xs font-medium"
                }
                style={
                  preset.axes.morph && preset.axes.morph !== "default"
                    ? undefined
                    : {
                        backgroundColor: tokens.surface,
                        color: tokens.ink,
                        border: `1px solid ${tokens.line}`,
                        borderRadius: preset.axes.radiusSm,
                      }
                }
              >
                {secondaryBtnLabel}
              </span>
            </div>
          </div>
        </div>

        {/* Right: CSSDA-inspired Token Scorecard */}
        <div className="flex min-w-0 flex-col justify-between gap-5 bg-surface p-5 sm:p-6 lg:col-span-5 lg:border-l lg:border-line">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className="h-3 w-3 shrink-0 rounded-full border border-line-strong"
                  style={{ backgroundColor: tokens.accent }}
                  aria-hidden="true"
                />
                <h3 className="truncate text-base font-semibold tracking-tight text-ink">
                  {label}
                </h3>
              </div>
              <p className="mt-0.5 truncate text-xs text-ink-subtle">
                {tagline}
              </p>
            </div>

            {/* Overall Index Score */}
            <div className="shrink-0 rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 text-right">
              <div className="text-[9px] font-semibold uppercase tracking-widest text-ink-faint">
                {locale === "vi" ? "Chỉ số" : "Index"}
              </div>
              <div className="font-mono text-lg font-bold leading-none tabular-nums text-accent">
                {scores.overall.toFixed(1)}
              </div>
            </div>
          </div>

          {/* 4-Axis Meter Breakdown */}
          <div className="space-y-2.5">
            {scores.axes.map((axis) => (
              <div key={axis.key} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-ink">
                    {locale === "vi" ? axis.labelVi : axis.labelEn}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] uppercase text-ink-faint">
                      {axis.detail}
                    </span>
                    <span className="w-6 text-right font-mono font-semibold tabular-nums text-ink">
                      {axis.score.toFixed(1)}
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sidebar">
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-300"
                    style={{ width: `${(axis.score / 10) * 100}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Compact Token Spec Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] text-ink-muted">
              <Layers className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden="true" />
              <span className="truncate">
                r:{preset.axes.radiusMd} · b:{preset.axes.borderW} · f:
                {preset.axes.font} · p:{preset.axes.pattern}
              </span>
            </div>
            <span className="shrink-0 rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-accent">
              AA {scores.contrastLabel}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
