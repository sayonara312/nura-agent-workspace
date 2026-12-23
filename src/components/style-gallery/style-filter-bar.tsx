"use client";

import { Moon, Sparkles, Sun } from "lucide-react";
import {
  THEME_STYLE_CATEGORIES,
  type ThemeStyleCategory,
  type ThemeTokenMode,
} from "@/theme/tokens";

type StyleFilterBarProps = {
  title: string;
  hint: string;
  locale: string;
  category: ThemeStyleCategory;
  onCategoryChange: (category: ThemeStyleCategory) => void;
  categoryLabels: Record<ThemeStyleCategory, string>;
  categoryCounts: Record<ThemeStyleCategory, number>;
  filteredCount: number;
  totalCount: number;
  previewMode: ThemeTokenMode;
  onPreviewModeChange: (mode: ThemeTokenMode) => void;
};

export function StyleFilterBar({
  title,
  hint,
  locale,
  category,
  onCategoryChange,
  categoryLabels,
  categoryCounts,
  filteredCount,
  totalCount,
  previewMode,
  onPreviewModeChange,
}: StyleFilterBarProps) {
  return (
    <div className="space-y-3 border-b border-line pb-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <h2 className="text-sm font-semibold tracking-tight text-ink">
              {title}
            </h2>
            <span className="rounded bg-surface-sidebar px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-ink-faint">
              {filteredCount}/{totalCount}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-ink-subtle">{hint}</p>
        </div>

        {/* Light / Dark Gallery Preview Switch */}
        <div
          className="inline-flex shrink-0 items-center rounded-md border border-line bg-surface-subtle p-0.5"
          role="group"
          aria-label={locale === "vi" ? "Chế độ xem trước thẻ" : "Card preview mode"}
        >
          <button
            type="button"
            aria-pressed={previewMode === "light"}
            onClick={() => onPreviewModeChange("light")}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              previewMode === "light"
                ? "bg-surface text-ink shadow-xs"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <Sun className="h-3 w-3" aria-hidden="true" />
            Light
          </button>
          <button
            type="button"
            aria-pressed={previewMode === "dark"}
            onClick={() => onPreviewModeChange("dark")}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              previewMode === "dark"
                ? "bg-surface text-ink shadow-xs"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <Moon className="h-3 w-3" aria-hidden="true" />
            Dark
          </button>
        </div>
      </div>

      {/* Category Filter Pills */}
      <div
        className="flex flex-wrap gap-1.5"
        role="tablist"
        aria-label={locale === "vi" ? "Lọc theo nhóm phong cách" : "Filter styles by category"}
      >
        {THEME_STYLE_CATEGORIES.map((cat) => {
          const isSelected = category === cat;
          return (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => onCategoryChange(cat)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                isSelected
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-line bg-surface text-ink-muted hover:border-line-strong hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <span>{categoryLabels[cat]}</span>
              <span
                className={`font-mono text-[10px] tabular-nums ${
                  isSelected ? "text-accent/80" : "text-ink-faint"
                }`}
              >
                {categoryCounts[cat]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
