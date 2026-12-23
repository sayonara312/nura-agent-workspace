"use client";

import { useI18n } from "@/i18n/context";
import { ALL_MCP_PLATFORMS, type McpPlatform } from "../types";

export type PlatformFilter = "all" | McpPlatform;

interface PlatformFilterTabsProps {
  filter: PlatformFilter;
  onChange: (filter: PlatformFilter) => void;
}

export function PlatformFilterTabs({ filter, onChange }: PlatformFilterTabsProps) {
  const { t } = useI18n();

  return (
    <div className="mt-5 flex flex-wrap gap-1 rounded-md border border-line bg-surface p-1">
      {(["all", ...ALL_MCP_PLATFORMS] as const).map((tab) => (
        <button
          key={tab}
          type="button"
          onClick={() => onChange(tab)}
          className={`rounded px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
            filter === tab
              ? "bg-surface-sidebar text-ink"
              : "text-ink-faint hover:text-ink"
          }`}
        >
          {tab === "all" ? t.connections.tabAll : tab}
        </button>
      ))}
    </div>
  );
}
