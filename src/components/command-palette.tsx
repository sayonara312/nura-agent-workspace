"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { useI18n } from "@/i18n/context";
import {
  NAV_REGISTRY_MAP,
  type NavGroupId,
  type NavItemConfig,
} from "@/layout/config";
import { NavIcon } from "./nav-icon";

export function CommandPalette({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: NavItemConfig[];
}) {
  const router = useRouter();
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const groupLabels: Record<NavGroupId, string> = useMemo(
    () => ({
      core: t.layout.groupCore,
      operations: t.layout.groupOperations,
      governance: t.layout.groupGovernance,
      system: t.layout.groupSystem,
    }),
    [t],
  );

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .map((item) => {
        const meta = NAV_REGISTRY_MAP.get(item.id);
        if (!meta) return null;
        const label = t.nav[item.id];
        return {
          id: item.id,
          href: meta.href,
          icon: meta.icon,
          label,
          groupLabel: groupLabels[item.groupId],
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => {
        if (!entry) return false;
        if (!q) return true;
        return (
          entry.label.toLowerCase().includes(q) ||
          entry.href.toLowerCase().includes(q) ||
          entry.groupLabel.toLowerCase().includes(q)
        );
      });
  }, [items, query, t, groupLabels]);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  if (!open) return null;

  const safeIndex = Math.min(activeIndex, Math.max(0, matches.length - 1));

  const navigate = (href: string) => {
    setQuery("");
    setActiveIndex(0);
    onClose();
    router.push(href);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[12vh]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t.layout.commandPaletteTrigger}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-lg border border-line bg-surface shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-ink-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((prev) =>
                  matches.length === 0 ? 0 : (prev + 1) % matches.length,
                );
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((prev) =>
                  matches.length === 0
                    ? 0
                    : (prev - 1 + matches.length) % matches.length,
                );
              } else if (e.key === "Enter" && matches[safeIndex]) {
                e.preventDefault();
                navigate(matches[safeIndex].href);
              }
            }}
            placeholder={t.layout.commandPalettePlaceholder}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-placeholder focus:outline-none"
          />
          <kbd className="rounded border border-line bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-faint">
            ESC
          </kbd>
        </div>

        <ul className="max-h-72 overflow-y-auto p-1.5">
          {matches.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-ink-faint">
              {t.layout.commandPaletteEmpty}
            </li>
          ) : (
            matches.map((entry, idx) => (
              <li key={entry.id}>
                <button
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => navigate(entry.href)}
                  className={`flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                    idx === safeIndex
                      ? "bg-accent-soft text-accent"
                      : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <NavIcon name={entry.icon} className="h-4 w-4 shrink-0" />
                    <span className="truncate font-medium">{entry.label}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-ink-faint">
                    {entry.groupLabel}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
