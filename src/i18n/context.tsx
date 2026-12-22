"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  type Locale,
  type Messages,
} from "./messages";
import {
  findLocaleMeta,
  getAllLocaleMetas,
  getEffectiveMessages,
  LOCALE_CODE_RE,
  type I18nOverridesByLocale,
  type LocaleMeta,
} from "./overrides";

type I18nContextValue = {
  locale: string;
  intlLocale: string;
  setLocale: (next: string) => void;
  availableLocales: LocaleMeta[];
  customLocales: LocaleMeta[];
  overrides: I18nOverridesByLocale;
  applyOverrides: (next: I18nOverridesByLocale) => void;
  applyI18nState: (next: {
    overrides: I18nOverridesByLocale;
    customLocales: LocaleMeta[];
  }) => void;
  refreshOverrides: () => Promise<void>;
  t: Messages;
};

const I18nContext = createContext<I18nContextValue | null>(null);

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;
const localeListeners = new Set<() => void>();

function subscribeLocale(listener: () => void): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

function readLocaleCookie(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie
    .split("; ")
    .find((row) => row.startsWith(`${LOCALE_COOKIE}=`));
  const value = match?.split("=")[1]?.trim().toLowerCase();
  return value && LOCALE_CODE_RE.test(value) ? value : null;
}

export function I18nProvider({
  initialLocale = DEFAULT_LOCALE,
  children,
}: {
  initialLocale?: Locale;
  children: React.ReactNode;
}) {
  const savedLocale = useSyncExternalStore(
    subscribeLocale,
    readLocaleCookie,
    () => null,
  );
  const [overrides, setOverrides] = useState<I18nOverridesByLocale>({});
  const [customLocales, setCustomLocales] = useState<LocaleMeta[]>([]);

  const allLocales = useMemo(
    () => getAllLocaleMetas(customLocales),
    [customLocales],
  );
  const availableLocales = useMemo(
    () => allLocales.filter((item) => item.enabled),
    [allLocales],
  );

  // Use saved cookie locale if registered (or while hydrating custom locales)
  const resolvedLocale = useMemo(() => {
    if (!savedLocale) return initialLocale;
    if (savedLocale === "vi" || savedLocale === "en") return savedLocale;
    const match = allLocales.find((item) => item.code === savedLocale);
    return match && match.enabled ? match.code : initialLocale;
  }, [savedLocale, allLocales, initialLocale]);

  const refreshOverrides = useCallback(async () => {
    try {
      const res = await fetch("/api/i18n", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        overrides?: I18nOverridesByLocale;
        customLocales?: LocaleMeta[];
      };
      if (data.overrides && typeof data.overrides === "object") {
        setOverrides(data.overrides);
      }
      if (Array.isArray(data.customLocales)) {
        setCustomLocales(data.customLocales);
      }
    } catch {
      // Keep built-in defaults if runtime hydration is temporarily unavailable.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/i18n", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          overrides?: I18nOverridesByLocale;
          customLocales?: LocaleMeta[];
        };
        if (cancelled) return;
        if (data.overrides && typeof data.overrides === "object") {
          setOverrides(data.overrides);
        }
        if (Array.isArray(data.customLocales)) {
          setCustomLocales(data.customLocales);
        }
      } catch {
        // Keep built-in defaults if runtime hydration is temporarily unavailable.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = resolvedLocale;
    }
  }, [resolvedLocale]);

  const setLocale = useCallback((next: string) => {
    const normalized = next.trim().toLowerCase();
    if (!LOCALE_CODE_RE.test(normalized)) return;
    if (typeof document !== "undefined") {
      document.cookie = `${LOCALE_COOKIE}=${normalized}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
      document.documentElement.lang = normalized;
    }
    localeListeners.forEach((listener) => listener());
  }, []);

  const applyOverrides = useCallback((next: I18nOverridesByLocale) => {
    setOverrides(next);
  }, []);

  const applyI18nState = useCallback(
    (next: {
      overrides: I18nOverridesByLocale;
      customLocales: LocaleMeta[];
    }) => {
      setOverrides(next.overrides);
      setCustomLocales(next.customLocales);
    },
    [],
  );

  const value = useMemo<I18nContextValue>(() => {
    const meta = findLocaleMeta(resolvedLocale, customLocales);
    return {
      locale: resolvedLocale,
      intlLocale: meta?.intlLocale ?? (resolvedLocale === "vi" ? "vi-VN" : "en-US"),
      setLocale,
      availableLocales,
      customLocales,
      overrides,
      applyOverrides,
      applyI18nState,
      refreshOverrides,
      t: getEffectiveMessages(resolvedLocale, overrides, customLocales),
    };
  }, [
    resolvedLocale,
    customLocales,
    availableLocales,
    setLocale,
    overrides,
    applyOverrides,
    applyI18nState,
    refreshOverrides,
  ]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within <I18nProvider>");
  }
  return ctx;
}
