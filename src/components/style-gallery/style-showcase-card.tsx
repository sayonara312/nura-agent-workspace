"use client";

import { ArrowUpRight, Check } from "lucide-react";
import type { ThemeStylePreset, ThemeTokenMode } from "@/theme/tokens";
import { computeStyleScores, getPresetSurfaceTokens } from "./style-metrics";

type StyleShowcaseCardProps = {
  preset: ThemeStylePreset;
  isActive: boolean;
  previewMode: ThemeTokenMode;
  locale: string;
  onSelect: (preset: ThemeStylePreset) => void;
};

export function StyleShowcaseCard({
  preset,
  isActive,
  previewMode,
  locale,
  onSelect,
}: StyleShowcaseCardProps) {
  const tokens = getPresetSurfaceTokens(preset, previewMode);
  const scores = computeStyleScores(preset, previewMode);
  const label = locale === "vi" ? preset.labelVi : preset.labelEn;
  const tagline = locale === "vi" ? preset.tagVi : preset.tagEn;

  const fontBadge =
    preset.axes.font === "mono"
      ? "MONO"
      : preset.axes.font === "serif"
        ? "SERIF"
        : "UI";
  const morphId = preset.axes.morph ?? "default";
  const hasMorph = morphId !== "default";

  return (
    <button
      type="button"
      aria-pressed={isActive}
      onClick={() => onSelect(preset)}
      style={{
        borderRadius: "var(--radius-lg)",
        borderWidth: isActive ? "2px" : "var(--border-w)",
      }}
      className={`group flex min-w-0 flex-col overflow-hidden border bg-surface text-left transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
        isActive
          ? "border-accent ring-2 ring-accent/20"
          : "border-line hover:border-line-strong hover:shadow-md"
      }`}
    >
      {/* Live Mini Showcase Stage */}
      <div
        data-morph={morphId}
        className="relative flex h-[132px] w-full flex-col gap-2 overflow-hidden p-2.5"
        style={
          {
            backgroundColor: tokens.surface,
            backgroundImage: tokens.backgroundImage,
            backgroundSize: tokens.backgroundSize,
            borderBottom: `1px solid ${tokens.line}`,
            fontFamily: tokens.fontFamily,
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
        {/* Top mini browser chrome bar */}
        <div
          className="flex items-center justify-between px-2 py-1 transition-transform duration-200 group-hover:scale-[1.01]"
          style={{
            backgroundColor: tokens.sidebar,
            border: `1px solid ${tokens.line}`,
            borderRadius: preset.axes.radiusSm,
          }}
        >
          <div className="flex items-center gap-1" aria-hidden="true">
            <span
              className="h-1.5 w-1.5 rounded-full opacity-40"
              style={{ backgroundColor: tokens.ink }}
            />
            <span
              className="h-1.5 w-1.5 rounded-full opacity-40"
              style={{ backgroundColor: tokens.ink }}
            />
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: tokens.accent }}
            />
          </div>
          <span
            className="text-[8px] font-semibold uppercase tracking-widest opacity-60"
            style={{ color: tokens.inkMuted }}
          >
            {hasMorph
              ? "MORPH"
              : preset.axes.pattern === "none"
                ? preset.axes.motion
                : preset.axes.pattern}
          </span>
        </div>

        {/* Inner composition: Mini sidebar + Hero panel */}
        <div className="flex min-h-0 flex-1 gap-2 transition-transform duration-200 group-hover:scale-[1.02]">
          {/* Mini Sidebar */}
          <div
            className="flex w-[40px] shrink-0 flex-col gap-1.5 p-1.5"
            style={{
              backgroundColor: tokens.sidebar,
              border: `${preset.axes.borderW} ${tokens.borderStyle} ${tokens.line}`,
              borderRadius: preset.axes.radiusSm,
            }}
            aria-hidden="true"
          >
            <div
              className="h-2.5 w-2.5"
              style={{
                backgroundColor: tokens.accent,
                borderRadius: preset.axes.radiusSm,
              }}
            />
            <div
              className="h-1.5 w-full"
              style={{
                backgroundColor: tokens.accentSoft,
                borderRadius: preset.axes.radiusSm,
              }}
            />
            <div
              className="h-1.5 w-4/5 opacity-45"
              style={{
                backgroundColor: tokens.ink,
                borderRadius: preset.axes.radiusSm,
              }}
            />
            <div
              className="h-1.5 w-3/5 opacity-30"
              style={{
                backgroundColor: tokens.ink,
                borderRadius: preset.axes.radiusSm,
              }}
            />
          </div>

          {/* Mini Content Panel */}
          <div
            className="nura-card-flat flex min-w-0 flex-1 flex-col justify-between p-2"
            style={
              hasMorph
                ? undefined
                : {
                    backgroundColor: tokens.subtle,
                    border: `${preset.axes.borderW} ${tokens.borderStyle} ${tokens.line}`,
                    borderRadius: preset.axes.radiusMd,
                    boxShadow: tokens.shadow === "none" ? undefined : tokens.shadow,
                  }
            }
          >
            <div className="space-y-1">
              <div
                className="truncate text-[11px] font-bold leading-tight"
                style={{ color: tokens.ink }}
              >
                {label}
              </div>
              <div
                className="h-1.5 w-2/3 opacity-35"
                style={{
                  backgroundColor: tokens.ink,
                  borderRadius: preset.axes.radiusSm,
                }}
                aria-hidden="true"
              />
            </div>

            <div className="flex items-center justify-between gap-1">
              <span
                className="inline-block px-1.5 py-0.5 text-[9px] font-semibold tracking-wide"
                style={{
                  backgroundColor: tokens.accentSoft,
                  color: previewMode === "dark" ? tokens.ink : tokens.accent,
                  border: `1px solid ${tokens.line}`,
                  borderRadius: preset.axes.radiusSm,
                }}
              >
                {fontBadge}
              </span>
              <span
                className={
                  hasMorph
                    ? "nura-btn-primary inline-flex h-4 items-center px-2 text-[9px] font-semibold"
                    : "inline-flex h-4 items-center px-2 text-[9px] font-semibold text-white"
                }
                style={
                  hasMorph
                    ? undefined
                    : {
                        backgroundColor: tokens.accent,
                        borderRadius: preset.axes.radiusSm,
                      }
                }
                aria-hidden="true"
              >
                {locale === "vi" ? "Mẫu" : "UI"}
              </span>
            </div>
          </div>
        </div>

        {/* Floating Active Badge OR Hover Apply Action Pill */}
        {isActive ? (
          <span
            className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[9px] font-semibold text-white shadow-sm"
            aria-hidden="true"
          >
            <Check className="h-2.5 w-2.5" />
            {locale === "vi" ? "Đang dùng" : "Active"}
          </span>
        ) : (
          <span
            className="pointer-events-none absolute right-2 top-2 inline-flex translate-y-1 items-center gap-0.5 rounded-full border border-line bg-surface/95 px-2 py-0.5 text-[9px] font-semibold text-ink opacity-0 shadow-sm backdrop-blur-xs transition-all duration-200 group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100"
            aria-hidden="true"
          >
            {locale === "vi" ? "Áp dụng" : "Apply"}
            <ArrowUpRight className="h-2.5 w-2.5" />
          </span>
        )}
      </div>

      {/* Editorial Metadata Footer */}
      <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-ink">
            {label}
          </div>
          <div className="truncate text-[10px] text-ink-faint">{tagline}</div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            className="rounded border border-line bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-ink-muted"
            title={
              locale === "vi"
                ? `Chỉ số tương phản & hệ thống token (${scores.contrastLabel})`
                : `Token & contrast index (${scores.contrastLabel})`
            }
          >
            {scores.overall.toFixed(1)}
          </span>
          <span
            className="h-3.5 w-3.5 shrink-0 rounded-full border border-line-strong"
            style={{ backgroundColor: tokens.accent }}
            aria-hidden="true"
          />
        </div>
      </div>
    </button>
  );
}
