"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  DEFAULT_LAYOUT_CONFIG,
  LAYOUT_STORAGE_KEY,
  normalizeLayoutConfig,
  type LayoutConfig,
} from "./config";
import {
  THEME_STYLE_PRESET_MAP,
  applyThemeTokensToDocument,
  buildThemeTokensCss,
} from "@/theme/tokens";

type LayoutContextValue = {
  config: LayoutConfig;
  applyConfig: (next: LayoutConfig) => void;
  refreshConfig: () => Promise<void>;
};

const LayoutContext = createContext<LayoutContextValue | null>(null);

function syncShellSnapshot(config: LayoutConfig) {
  if (typeof window === "undefined") return;
  try {
    const themeTokensCss = buildThemeTokensCss(
      config.themeTokens,
      config.styleId,
    );
    const styleMeta = THEME_STYLE_PRESET_MAP.get(config.styleId);
    const pattern = styleMeta?.axes.pattern ?? "none";
    const motion = styleMeta?.axes.motion ?? "crisp";
    const morph = styleMeta?.axes.morph ?? "default";
    localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({
        shellMode: config.shellMode,
        navDensity: config.navDensity,
        styleId: config.styleId,
        surfacePattern: pattern,
        motion,
        morph,
        themeTokensCss,
      }),
    );
    document.documentElement.setAttribute("data-shell-mode", config.shellMode);
    document.documentElement.setAttribute("data-nav-density", config.navDensity);
    applyThemeTokensToDocument(config.themeTokens, config.styleId);
  } catch {
    // Ignore storage quota/privacy mode errors cleanly.
  }
}

export function LayoutProvider({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<LayoutConfig>(DEFAULT_LAYOUT_CONFIG);

  const refreshConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/layout", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { config?: LayoutConfig };
      if (data.config && typeof data.config === "object") {
        const normalized = normalizeLayoutConfig(data.config);
        setConfig(normalized);
        syncShellSnapshot(normalized);
      }
    } catch {
      // Keep default layout if runtime hydration is temporarily unavailable.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/layout", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { config?: LayoutConfig };
        if (!cancelled && data.config && typeof data.config === "object") {
          const normalized = normalizeLayoutConfig(data.config);
          setConfig(normalized);
          syncShellSnapshot(normalized);
        }
      } catch {
        // Keep default layout if runtime hydration is temporarily unavailable.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const applyConfig = useCallback((next: LayoutConfig) => {
    const normalized = normalizeLayoutConfig(next);
    setConfig(normalized);
    syncShellSnapshot(normalized);
  }, []);

  const value = useMemo<LayoutContextValue>(
    () => ({ config, applyConfig, refreshConfig }),
    [config, applyConfig, refreshConfig],
  );

  return (
    <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>
  );
}

export function useLayoutConfig(): LayoutContextValue {
  const ctx = useContext(LayoutContext);
  if (!ctx) {
    throw new Error("useLayoutConfig must be used within <LayoutProvider>");
  }
  return ctx;
}
