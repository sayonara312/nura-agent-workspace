"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Palette, RotateCcw } from "lucide-react";
import { useI18n } from "@/i18n/context";
import {
  DEFAULT_THEME_TOKENS,
  HEX_COLOR_RE,
  THEME_TOKEN_GROUPS,
  THEME_TOKEN_META,
  contrastRatio,
  countThemeTokenOverrides,
  getEffectiveTokenColor,
  wcagLevel,
  type ThemeTokenGroup,
  type ThemeTokenKey,
  type ThemeTokenMode,
  type ThemeTokensConfig,
} from "@/theme/tokens";

type ThemeTokensEditorProps = {
  value: ThemeTokensConfig;
  onChange: (next: ThemeTokensConfig) => void;
};

export function ThemeTokensEditor({ value, onChange }: ThemeTokensEditorProps) {
  const { locale, t } = useI18n();
  const [editMode, setEditMode] = useState<ThemeTokenMode>("light");
  const [expandedGroups, setExpandedGroups] = useState<
    Record<ThemeTokenGroup, boolean>
  >({
    accent: true,
    surface: false,
    ink: false,
    line: false,
    status: false,
  });
  const [hexDrafts, setHexDrafts] = useState<Record<string, string>>({});

  const overrideCount = useMemo(
    () => countThemeTokenOverrides(value),
    [value],
  );

  const groupLabels: Record<ThemeTokenGroup, string> = useMemo(
    () => ({
      accent: t.layout.themeGroupAccent,
      surface: t.layout.themeGroupSurface,
      ink: t.layout.themeGroupInk,
      line: t.layout.themeGroupLine,
      status: t.layout.themeGroupStatus,
    }),
    [t],
  );

  const contrastChecks = useMemo(() => {
    const surface = getEffectiveTokenColor(value, editMode, "--surface");
    const ink = getEffectiveTokenColor(value, editMode, "--ink");
    const inkMuted = getEffectiveTokenColor(value, editMode, "--ink-muted");
    const accent = getEffectiveTokenColor(value, editMode, "--accent");
    return [
      {
        label: t.layout.wcagInkSurface,
        ratio: contrastRatio(ink, surface),
      },
      {
        label: t.layout.wcagMutedSurface,
        ratio: contrastRatio(inkMuted, surface),
      },
      {
        label: t.layout.wcagAccentSurface,
        ratio: contrastRatio(accent, surface),
      },
    ];
  }, [editMode, t, value]);

  const resetAllTokens = () => {
    setHexDrafts({});
    onChange({
      light: { ...DEFAULT_THEME_TOKENS.light },
      dark: { ...DEFAULT_THEME_TOKENS.dark },
    });
  };

  const setToken = (key: ThemeTokenKey, hex: string) => {
    const normalized = hex.trim().toLowerCase();
    if (!HEX_COLOR_RE.test(normalized)) return;
    const meta = THEME_TOKEN_META.find((m) => m.key === key);
    const defaultVal =
      editMode === "light" ? meta?.defaultLight : meta?.defaultDark;
    const nextModeMap = { ...value[editMode] };
    if (defaultVal && normalized === defaultVal.toLowerCase()) {
      delete nextModeMap[key];
    } else {
      nextModeMap[key] = normalized;
    }
    onChange({
      ...value,
      [editMode]: nextModeMap,
    });
  };

  const clearToken = (key: ThemeTokenKey) => {
    const draftKey = `${editMode}:${key}`;
    setHexDrafts((prev) => {
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
    const nextModeMap = { ...value[editMode] };
    delete nextModeMap[key];
    onChange({
      ...value,
      [editMode]: nextModeMap,
    });
  };

  const toggleGroup = (group: ThemeTokenGroup) => {
    setExpandedGroups((prev) => ({ ...prev, [group]: !prev[group] }));
  };

  return (
    <section className="nura-card-flat p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Palette className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink">
              {t.layout.themeTokensTitle}
            </h2>
            {overrideCount > 0 && (
              <span className="rounded bg-accent-soft px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-accent">
                {overrideCount} {t.layout.themeOverridesBadge}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-ink-subtle">
            {t.layout.themeTokensHint}
          </p>
        </div>

        <button
          type="button"
          onClick={resetAllTokens}
          disabled={overrideCount === 0}
          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t.layout.themeResetTokens}
        </button>
      </div>

      {/* Live WCAG Contrast Monitor */}
      <div className="mt-4">
        <div className="mb-1.5 text-xs font-medium text-ink-muted">
          {t.layout.wcagMonitorLabel} ({editMode === "light" ? "Light" : "Dark"})
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {contrastChecks.map((item) => {
            const level = wcagLevel(item.ratio);
            const badgeClass =
              level === "FAIL"
                ? "bg-danger-soft text-danger-text border-danger-border"
                : level === "AA+"
                  ? "bg-warn-soft text-warn-text border-line"
                  : "bg-accent-soft text-accent border-accent-border";
            return (
              <div
                key={item.label}
                className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-line bg-surface-subtle px-3 py-2 text-xs"
              >
                <span className="truncate text-ink-muted">{item.label}</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="font-mono text-[11px] font-medium tabular-nums text-ink">
                    {item.ratio.toFixed(2)}:1
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${badgeClass}`}
                  >
                    {level}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line-subtle pt-4">
        <div className="inline-flex rounded-md border border-line bg-surface-subtle p-0.5">
          {(["light", "dark"] as const).map((mode) => {
            const modeCount = Object.keys(value[mode]).length;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => setEditMode(mode)}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors ${
                  editMode === mode
                    ? "bg-accent text-white"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <span>
                  {mode === "light"
                    ? t.layout.themeModeLight
                    : t.layout.themeModeDark}
                </span>
                {modeCount > 0 && (
                  <span
                    className={`rounded px-1 font-mono text-[10px] tabular-nums ${
                      editMode === mode
                        ? "bg-white/20 text-white"
                        : "bg-surface text-ink-faint"
                    }`}
                  >
                    {modeCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-ink-faint">
          {t.layout.themeModeNote}
        </span>
      </div>

      {/* Token Groups */}
      <div className="mt-3 space-y-2.5">
        {THEME_TOKEN_GROUPS.map((group) => {
          const tokensInGroup = THEME_TOKEN_META.filter(
            (meta) => meta.group === group,
          );
          const groupOverrides = tokensInGroup.filter(
            (meta) => value[editMode][meta.key] !== undefined,
          ).length;
          const isOpen = expandedGroups[group];

          return (
            <div
              key={group}
              className="rounded-md border border-line bg-surface-subtle/50"
            >
              <button
                type="button"
                onClick={() => toggleGroup(group)}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-ink-muted hover:text-ink"
              >
                <span className="flex items-center gap-1.5">
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-ink-faint" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-ink-faint" />
                  )}
                  {groupLabels[group]}
                </span>
                <span className="flex items-center gap-2 font-mono text-[10px] tabular-nums text-ink-faint">
                  {groupOverrides > 0 && (
                    <span className="rounded bg-accent-soft px-1.5 py-0.5 text-accent">
                      {groupOverrides}
                    </span>
                  )}
                  <span>{tokensInGroup.length}</span>
                </span>
              </button>

              {isOpen && (
                <div className="grid grid-cols-1 gap-2 border-t border-line-subtle p-3 md:grid-cols-2">
                  {tokensInGroup.map((meta) => {
                    const defaultVal =
                      editMode === "light"
                        ? meta.defaultLight
                        : meta.defaultDark;
                    const overrideVal = value[editMode][meta.key];
                    const effectiveVal = overrideVal ?? defaultVal;
                    const draftKey = `${editMode}:${meta.key}`;
                    const displayText = hexDrafts[draftKey] ?? effectiveVal;
                    const isInvalid =
                      hexDrafts[draftKey] !== undefined &&
                      !HEX_COLOR_RE.test(hexDrafts[draftKey].trim());

                    return (
                      <div
                        key={meta.key}
                        className={`flex min-w-0 items-center justify-between gap-2 rounded-md border px-2.5 py-2 transition-colors ${
                          overrideVal
                            ? "border-accent-border bg-surface"
                            : "border-line bg-surface"
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <label className="relative flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded border border-line-strong">
                            <input
                              type="color"
                              value={effectiveVal}
                              onChange={(e) => {
                                setHexDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[draftKey];
                                  return next;
                                });
                                setToken(meta.key, e.target.value);
                              }}
                              aria-label={meta.key}
                              className="h-10 w-10 cursor-pointer border-0 bg-transparent p-0"
                            />
                          </label>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-ink">
                              {locale === "vi" ? meta.labelVi : meta.labelEn}
                            </div>
                            <div className="truncate font-mono text-[10px] text-ink-faint">
                              {meta.key}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <input
                            type="text"
                            value={displayText}
                            spellCheck={false}
                            maxLength={7}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setHexDrafts((prev) => ({
                                ...prev,
                                [draftKey]: raw,
                              }));
                              if (HEX_COLOR_RE.test(raw.trim())) {
                                setToken(meta.key, raw);
                              }
                            }}
                            onBlur={() => {
                              setHexDrafts((prev) => {
                                const next = { ...prev };
                                delete next[draftKey];
                                return next;
                              });
                            }}
                            className={`w-[74px] rounded border px-1.5 py-1 font-mono text-[11px] uppercase tabular-nums outline-none ${
                              isInvalid
                                ? "border-danger-text bg-danger-soft text-danger-text"
                                : "border-line bg-surface-subtle text-ink focus:border-accent"
                            }`}
                          />
                          {overrideVal && (
                            <button
                              type="button"
                              onClick={() => clearToken(meta.key)}
                              title={t.layout.themeResetToken}
                              className="rounded border border-line p-1 text-ink-faint hover:bg-surface-hover hover:text-ink"
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
