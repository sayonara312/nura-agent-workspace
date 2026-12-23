import { z } from "zod";

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const THEME_TOKEN_GROUPS = [
  "accent",
  "surface",
  "ink",
  "line",
  "status",
] as const;
export type ThemeTokenGroup = (typeof THEME_TOKEN_GROUPS)[number];

export const THEME_TOKEN_KEYS = [
  // Accent
  "--accent",
  "--accent-hover",
  "--accent-soft",
  "--accent-tint",
  "--accent-border",
  // Surface
  "--surface",
  "--surface-subtle",
  "--surface-sidebar",
  "--surface-hover",
  // Ink
  "--ink",
  "--ink-muted",
  "--ink-subtle",
  // Line
  "--line",
  "--line-strong",
  // Status
  "--warn-soft",
  "--warn-text",
  "--danger-soft",
  "--danger-text",
  "--info-soft",
  "--info-text",
] as const;

export type ThemeTokenKey = (typeof THEME_TOKEN_KEYS)[number];
export type ThemeTokenMode = "light" | "dark";
export type ThemeTokenOverrides = Partial<Record<ThemeTokenKey, string>>;

export interface ThemeTokensConfig {
  light: ThemeTokenOverrides;
  dark: ThemeTokenOverrides;
}

export const THEME_STYLE_CATEGORIES = [
  "all",
  "iconic",
  "retro",
  "minimal",
  "expressive",
] as const;
export type ThemeStyleCategory = (typeof THEME_STYLE_CATEGORIES)[number];

export const THEME_MORPH_IDS = [
  "default",
  "neo-swiss",
  "spatial-glass",
  "kinetic-studio",
  "tactile-hardware",
  "poster-brutal",
  "luxury-atelier",
  "organic-clay",
  "cyber-hud",
  "wabi-sabi",
  "chrome-y2k",
] as const;

export type ThemeMorphId = (typeof THEME_MORPH_IDS)[number];

export const THEME_STYLE_IDS = [
  "nura-teal",
  "ultra-minimal",
  "bauhaus",
  "catppuccin",
  "nord",
  "dracula",
  "gruvbox",
  "tokyo-night",
  "rose-pine",
  "solarized",
  "matcha-zen",
  "pixel-gameboy",
  "retro-95",
  "blueprint-cad",
  "neo-brutalist",
  "synthwave",
  "neo-swiss",
  "spatial-glass",
  "kinetic-studio",
  "tactile-hardware",
  "poster-brutal",
  "luxury-atelier",
  "organic-clay",
  "cyber-hud",
  "wabi-sabi",
  "chrome-y2k",
] as const;

export type ThemeStyleId = (typeof THEME_STYLE_IDS)[number];

export interface ThemeStyleAxes {
  radiusSm: string;
  radiusMd: string;
  radiusLg: string;
  borderW: string;
  shadowCard: string;
  shadowCardDark: string;
  font: "sans" | "mono" | "serif";
  pattern: "none" | "grid" | "dots" | "stripes" | "bevel";
  blur: "none" | "subtle";
  motion: "crisp" | "lift" | "press";
  morph?: ThemeMorphId;
}

export interface ThemeStylePreset {
  id: ThemeStyleId;
  category: Exclude<ThemeStyleCategory, "all">;
  labelVi: string;
  labelEn: string;
  tagVi: string;
  tagEn: string;
  swatch: string;
  axes: ThemeStyleAxes;
  tokens: ThemeTokensConfig;
}

export interface ThemeTokenMeta {
  key: ThemeTokenKey;
  group: ThemeTokenGroup;
  labelVi: string;
  labelEn: string;
  defaultLight: string;
  defaultDark: string;
}

export const THEME_TOKEN_META: readonly ThemeTokenMeta[] = [
  // Accent
  {
    key: "--accent",
    group: "accent",
    labelVi: "Màu nhấn chính",
    labelEn: "Accent",
    defaultLight: "#0f5c53",
    defaultDark: "#1d9a8b",
  },
  {
    key: "--accent-hover",
    group: "accent",
    labelVi: "Màu nhấn (hover)",
    labelEn: "Accent hover",
    defaultLight: "#0c4a43",
    defaultDark: "#24b09f",
  },
  {
    key: "--accent-soft",
    group: "accent",
    labelVi: "Nền nhấn nhạt",
    labelEn: "Accent soft",
    defaultLight: "#e6f2ef",
    defaultDark: "#132c29",
  },
  {
    key: "--accent-tint",
    group: "accent",
    labelVi: "Nền nhấn rất nhạt",
    labelEn: "Accent tint",
    defaultLight: "#edf6f4",
    defaultDark: "#102422",
  },
  {
    key: "--accent-border",
    group: "accent",
    labelVi: "Viền nhấn",
    labelEn: "Accent border",
    defaultLight: "#cde7e1",
    defaultDark: "#1e4b45",
  },
  // Surface
  {
    key: "--surface",
    group: "surface",
    labelVi: "Nền chính",
    labelEn: "Surface",
    defaultLight: "#ffffff",
    defaultDark: "#111315",
  },
  {
    key: "--surface-subtle",
    group: "surface",
    labelVi: "Nền phụ / Card",
    labelEn: "Surface subtle",
    defaultLight: "#fafbfc",
    defaultDark: "#16191d",
  },
  {
    key: "--surface-sidebar",
    group: "surface",
    labelVi: "Nền sidebar",
    labelEn: "Sidebar surface",
    defaultLight: "#f5f6f8",
    defaultDark: "#0d0f12",
  },
  {
    key: "--surface-hover",
    group: "surface",
    labelVi: "Nền khi hover",
    labelEn: "Hover surface",
    defaultLight: "#eceef2",
    defaultDark: "#1f242a",
  },
  // Ink
  {
    key: "--ink",
    group: "ink",
    labelVi: "Chữ chính",
    labelEn: "Primary ink",
    defaultLight: "#14171a",
    defaultDark: "#eef1f4",
  },
  {
    key: "--ink-muted",
    group: "ink",
    labelVi: "Chữ phụ",
    labelEn: "Muted ink",
    defaultLight: "#4a5056",
    defaultDark: "#adb6c2",
  },
  {
    key: "--ink-subtle",
    group: "ink",
    labelVi: "Chữ mô tả",
    labelEn: "Subtle ink",
    defaultLight: "#5c636a",
    defaultDark: "#96a0ad",
  },
  // Line
  {
    key: "--line",
    group: "line",
    labelVi: "Đường viền",
    labelEn: "Border line",
    defaultLight: "#e6e8ec",
    defaultDark: "#272c34",
  },
  {
    key: "--line-strong",
    group: "line",
    labelVi: "Đường viền đậm",
    labelEn: "Strong border",
    defaultLight: "#d8dce2",
    defaultDark: "#353c47",
  },
  // Status
  {
    key: "--warn-soft",
    group: "status",
    labelVi: "Nền cảnh báo",
    labelEn: "Warning soft",
    defaultLight: "#fbf4e4",
    defaultDark: "#2c2413",
  },
  {
    key: "--warn-text",
    group: "status",
    labelVi: "Chữ cảnh báo",
    labelEn: "Warning text",
    defaultLight: "#7a5c1d",
    defaultDark: "#e2b857",
  },
  {
    key: "--danger-soft",
    group: "status",
    labelVi: "Nền lỗi",
    labelEn: "Danger soft",
    defaultLight: "#fdf4f4",
    defaultDark: "#2d1618",
  },
  {
    key: "--danger-text",
    group: "status",
    labelVi: "Chữ lỗi",
    labelEn: "Danger text",
    defaultLight: "#8a2b2b",
    defaultDark: "#f08a8a",
  },
  {
    key: "--info-soft",
    group: "status",
    labelVi: "Nền thông tin",
    labelEn: "Info soft",
    defaultLight: "#f0f4ff",
    defaultDark: "#162238",
  },
  {
    key: "--info-text",
    group: "status",
    labelVi: "Chữ thông tin",
    labelEn: "Info text",
    defaultLight: "#2b4cb0",
    defaultDark: "#8bb0f8",
  },
];

export const THEME_TOKEN_META_MAP = new Map<ThemeTokenKey, ThemeTokenMeta>(
  THEME_TOKEN_META.map((item) => [item.key, item]),
);

export const DEFAULT_THEME_TOKENS: ThemeTokensConfig = {
  light: {},
  dark: {},
};

const VALID_TOKEN_KEYS = new Set<string>(THEME_TOKEN_KEYS);
const VALID_STYLE_IDS = new Set<string>(THEME_STYLE_IDS);

const hexColorSchema = z.string().regex(HEX_COLOR_RE, "Expected #RRGGBB hex color");

const tokenMapShape = Object.fromEntries(
  THEME_TOKEN_KEYS.map((key) => [key, hexColorSchema.optional()]),
) as Record<ThemeTokenKey, z.ZodOptional<z.ZodString>>;

export const themeTokensSchema = z.object({
  light: z.object(tokenMapShape).default({}),
  dark: z.object(tokenMapShape).default({}),
});

export const themeStyleIdSchema = z.enum(THEME_STYLE_IDS);

export const THEME_STYLE_PRESETS: readonly ThemeStylePreset[] = [
  // === MINIMAL ===
  {
    id: "nura-teal",
    category: "minimal",
    labelVi: "Nura Teal",
    labelEn: "Nura Teal",
    tagVi: "Mặc định",
    tagEn: "Default",
    swatch: "#0f5c53",
    axes: {
      radiusSm: "4px",
      radiusMd: "6px",
      radiusLg: "10px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "none",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "crisp",
    },
    tokens: { light: {}, dark: {} },
  },
  {
    id: "ultra-minimal",
    category: "minimal",
    labelVi: "Ultra Minimal",
    labelEn: "Ultra Minimal",
    tagVi: "Đơn sắc Zen",
    tagEn: "Monochrome",
    swatch: "#18181b",
    axes: {
      radiusSm: "2px",
      radiusMd: "4px",
      radiusLg: "6px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "none",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "crisp",
    },
    tokens: {
      light: {
        "--accent": "#18181b",
        "--accent-hover": "#09090b",
        "--accent-soft": "#f4f4f5",
        "--accent-tint": "#fafafa",
        "--accent-border": "#d4d4d8",
        "--surface": "#ffffff",
        "--surface-subtle": "#fcfcfd",
        "--surface-sidebar": "#f8f8f9",
        "--surface-hover": "#f0f0f2",
        "--line": "#ebebee",
        "--line-strong": "#d4d4d8",
        "--ink": "#18181b",
        "--ink-muted": "#52525b",
        "--ink-subtle": "#63636e",
      },
      dark: {
        "--accent": "#e4e4e7",
        "--accent-hover": "#ffffff",
        "--accent-soft": "#27272a",
        "--accent-tint": "#1f1f23",
        "--accent-border": "#3f3f46",
        "--surface": "#0c0c0e",
        "--surface-subtle": "#111114",
        "--surface-sidebar": "#09090b",
        "--surface-hover": "#1c1c21",
        "--line": "#222228",
        "--line-strong": "#32323a",
        "--ink": "#f4f4f5",
        "--ink-muted": "#a1a1aa",
        "--ink-subtle": "#93939d",
      },
    },
  },
  {
    id: "matcha-zen",
    category: "minimal",
    labelVi: "Matcha Zen",
    labelEn: "Matcha Zen",
    tagVi: "Trà xanh Nhật",
    tagEn: "Botanical",
    swatch: "#2f6b47",
    axes: {
      radiusSm: "8px",
      radiusMd: "12px",
      radiusLg: "18px",
      borderW: "1px",
      shadowCard: "0 4px 16px rgba(34, 62, 43, 0.07)",
      shadowCardDark: "0 6px 22px rgba(0, 0, 0, 0.35)",
      font: "serif",
      pattern: "none",
      blur: "none",
      motion: "lift",
    },
    tokens: {
      light: {
        "--accent": "#2f6b47",
        "--accent-hover": "#235236",
        "--accent-soft": "#dcecdf",
        "--accent-tint": "#e9f3eb",
        "--accent-border": "#a9ceb1",
        "--surface": "#edf4ec",
        "--surface-subtle": "#f6faf5",
        "--surface-sidebar": "#e1ebe0",
        "--surface-hover": "#d3e1d2",
        "--line": "#bfd2be",
        "--line-strong": "#96b394",
        "--ink": "#182b1e",
        "--ink-muted": "#3a5442",
        "--ink-subtle": "#4a6652",
      },
      dark: {
        "--accent": "#7ed49b",
        "--accent-hover": "#a0e2b6",
        "--accent-soft": "#1b3324",
        "--accent-tint": "#15281c",
        "--accent-border": "#316143",
        "--surface": "#121c16",
        "--surface-subtle": "#18261e",
        "--surface-sidebar": "#0d1510",
        "--surface-hover": "#213328",
        "--line": "#2a4032",
        "--line-strong": "#3e5c49",
        "--ink": "#e8f5ec",
        "--ink-muted": "#a8c7b3",
        "--ink-subtle": "#8fae9a",
      },
    },
  },
  // === ICONIC DEVELOPER THEMES ===
  {
    id: "catppuccin",
    category: "iconic",
    labelVi: "Catppuccin",
    labelEn: "Catppuccin",
    tagVi: "Latte & Mocha",
    tagEn: "Pastel",
    swatch: "#8839ef",
    axes: {
      radiusSm: "6px",
      radiusMd: "10px",
      radiusLg: "14px",
      borderW: "1px",
      shadowCard: "0 4px 16px rgba(76, 79, 105, 0.08)",
      shadowCardDark: "0 6px 20px rgba(0, 0, 0, 0.35)",
      font: "sans",
      pattern: "none",
      blur: "subtle",
      motion: "lift",
    },
    tokens: {
      light: {
        "--accent": "#762cd6",
        "--accent-hover": "#6120b5",
        "--accent-soft": "#ebe2fb",
        "--accent-tint": "#f4effd",
        "--accent-border": "#cdb5f6",
        "--surface": "#eff1f5",
        "--surface-subtle": "#e6e9ef",
        "--surface-sidebar": "#dce0e8",
        "--surface-hover": "#ccd0da",
        "--line": "#bcc0cc",
        "--line-strong": "#9ca0b0",
        "--ink": "#2e3148",
        "--ink-muted": "#4c4f69",
        "--ink-subtle": "#5c5f77",
      },
      dark: {
        "--accent": "#cba6f7",
        "--accent-hover": "#dec2fb",
        "--accent-soft": "#312845",
        "--accent-tint": "#272136",
        "--accent-border": "#68508c",
        "--surface": "#1e1e2e",
        "--surface-subtle": "#242437",
        "--surface-sidebar": "#181825",
        "--surface-hover": "#313244",
        "--line": "#45475a",
        "--line-strong": "#585b70",
        "--ink": "#cdd6f4",
        "--ink-muted": "#a6adc8",
        "--ink-subtle": "#9399b2",
      },
    },
  },
  {
    id: "nord",
    category: "iconic",
    labelVi: "Nord Arctic",
    labelEn: "Nord Arctic",
    tagVi: "Băng tuyết Bắc Âu",
    tagEn: "Arctic Blue",
    swatch: "#5e81ac",
    axes: {
      radiusSm: "4px",
      radiusMd: "6px",
      radiusLg: "10px",
      borderW: "1px",
      shadowCard: "0 2px 10px rgba(46, 52, 64, 0.06)",
      shadowCardDark: "0 4px 14px rgba(0, 0, 0, 0.28)",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "lift",
    },
    tokens: {
      light: {
        "--accent": "#3b608c",
        "--accent-hover": "#2e4d72",
        "--accent-soft": "#d7e3f0",
        "--accent-tint": "#e5edf5",
        "--accent-border": "#a2b9d4",
        "--surface": "#eceff4",
        "--surface-subtle": "#e5e9f0",
        "--surface-sidebar": "#d8dee9",
        "--surface-hover": "#cbd3e2",
        "--line": "#bfc9d9",
        "--line-strong": "#96a6bf",
        "--ink": "#2e3440",
        "--ink-muted": "#434c5e",
        "--ink-subtle": "#4c566a",
      },
      dark: {
        "--accent": "#88c0d0",
        "--accent-hover": "#a6d4e0",
        "--accent-soft": "#243442",
        "--accent-tint": "#1f2c38",
        "--accent-border": "#4c7285",
        "--surface": "#2e3440",
        "--surface-subtle": "#343b49",
        "--surface-sidebar": "#242933",
        "--surface-hover": "#3b4252",
        "--line": "#434c5e",
        "--line-strong": "#5a667d",
        "--ink": "#eceff4",
        "--ink-muted": "#cbd3e0",
        "--ink-subtle": "#b6c0d1",
      },
    },
  },
  {
    id: "dracula",
    category: "iconic",
    labelVi: "Dracula",
    labelEn: "Dracula",
    tagVi: "Tím hồng Neon",
    tagEn: "Vampire Neon",
    swatch: "#bd93f9",
    axes: {
      radiusSm: "4px",
      radiusMd: "8px",
      radiusLg: "12px",
      borderW: "1px",
      shadowCard: "0 4px 18px rgba(68, 71, 90, 0.08)",
      shadowCardDark: "0 8px 24px rgba(0, 0, 0, 0.4)",
      font: "mono",
      pattern: "none",
      blur: "none",
      motion: "lift",
    },
    tokens: {
      light: {
        "--accent": "#7c3aed",
        "--accent-hover": "#6d28d9",
        "--accent-soft": "#ebe2ff",
        "--accent-tint": "#f4effd",
        "--accent-border": "#c4b5fd",
        "--surface": "#f4f1fb",
        "--surface-subtle": "#ece7f7",
        "--surface-sidebar": "#e1d9f2",
        "--surface-hover": "#d4c9ec",
        "--line": "#c6b9e0",
        "--line-strong": "#9c8ac2",
        "--ink": "#211f2e",
        "--ink-muted": "#443f5c",
        "--ink-subtle": "#544e6e",
      },
      dark: {
        "--accent": "#bd93f9",
        "--accent-hover": "#d1b3fc",
        "--accent-soft": "#3a3154",
        "--accent-tint": "#302847",
        "--accent-border": "#7a5ca8",
        "--surface": "#282a36",
        "--surface-subtle": "#2f3241",
        "--surface-sidebar": "#21222c",
        "--surface-hover": "#3c3f52",
        "--line": "#44475a",
        "--line-strong": "#6272a4",
        "--ink": "#f8f8f2",
        "--ink-muted": "#d4d4cc",
        "--ink-subtle": "#bebec9",
      },
    },
  },
  {
    id: "gruvbox",
    category: "iconic",
    labelVi: "Gruvbox Warm",
    labelEn: "Gruvbox Warm",
    tagVi: "Hoài cổ đất ấm",
    tagEn: "Retro Groove",
    swatch: "#af3a03",
    axes: {
      radiusSm: "2px",
      radiusMd: "4px",
      radiusLg: "6px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "none",
      font: "mono",
      pattern: "none",
      blur: "none",
      motion: "crisp",
    },
    tokens: {
      light: {
        "--accent": "#af3a03",
        "--accent-hover": "#8f2f02",
        "--accent-soft": "#f0dfc0",
        "--accent-tint": "#f7ebd2",
        "--accent-border": "#d6b685",
        "--surface": "#fbf1c7",
        "--surface-subtle": "#f2e5bc",
        "--surface-sidebar": "#ebdbb2",
        "--surface-hover": "#e0cea0",
        "--line": "#d5c4a1",
        "--line-strong": "#a89984",
        "--ink": "#282828",
        "--ink-muted": "#504945",
        "--ink-subtle": "#665c54",
      },
      dark: {
        "--accent": "#fe8019",
        "--accent-hover": "#ffa048",
        "--accent-soft": "#402a1d",
        "--accent-tint": "#332218",
        "--accent-border": "#965324",
        "--surface": "#282828",
        "--surface-subtle": "#32302f",
        "--surface-sidebar": "#1d2021",
        "--surface-hover": "#3c3836",
        "--line": "#504945",
        "--line-strong": "#665c54",
        "--ink": "#ebdbb2",
        "--ink-muted": "#d5c4a1",
        "--ink-subtle": "#bdae93",
      },
    },
  },
  {
    id: "tokyo-night",
    category: "iconic",
    labelVi: "Tokyo Night",
    labelEn: "Tokyo Night",
    tagVi: "Đêm Tokyo xanh tím",
    tagEn: "Night City",
    swatch: "#3d59a1",
    axes: {
      radiusSm: "4px",
      radiusMd: "8px",
      radiusLg: "12px",
      borderW: "1px",
      shadowCard: "0 4px 16px rgba(26, 27, 38, 0.08)",
      shadowCardDark: "0 8px 24px rgba(0, 0, 0, 0.45)",
      font: "sans",
      pattern: "none",
      blur: "subtle",
      motion: "lift",
    },
    tokens: {
      light: {
        "--accent": "#2e4ea6",
        "--accent-hover": "#233c82",
        "--accent-soft": "#ccd4ee",
        "--accent-tint": "#dde3f5",
        "--accent-border": "#96a6d9",
        "--surface": "#d5d6db",
        "--surface-subtle": "#e1e2e7",
        "--surface-sidebar": "#c7c9d1",
        "--surface-hover": "#b8bac4",
        "--line": "#a9acb8",
        "--line-strong": "#7f8496",
        "--ink": "#1a1b26",
        "--ink-muted": "#34374d",
        "--ink-subtle": "#434661",
      },
      dark: {
        "--accent": "#7aa2f7",
        "--accent-hover": "#99b9fa",
        "--accent-soft": "#242e4c",
        "--accent-tint": "#1d253d",
        "--accent-border": "#3d59a1",
        "--surface": "#1a1b26",
        "--surface-subtle": "#202333",
        "--surface-sidebar": "#16161e",
        "--surface-hover": "#292e42",
        "--line": "#2f354d",
        "--line-strong": "#444d6e",
        "--ink": "#c0caf5",
        "--ink-muted": "#a0abd6",
        "--ink-subtle": "#8c97c2",
      },
    },
  },
  {
    id: "rose-pine",
    category: "iconic",
    labelVi: "Rosé Pine",
    labelEn: "Rosé Pine",
    tagVi: "Hoàng hôn dịu",
    tagEn: "Dusk Warm",
    swatch: "#b4637a",
    axes: {
      radiusSm: "6px",
      radiusMd: "10px",
      radiusLg: "16px",
      borderW: "1px",
      shadowCard: "0 4px 16px rgba(87, 82, 121, 0.06)",
      shadowCardDark: "0 6px 20px rgba(0, 0, 0, 0.35)",
      font: "serif",
      pattern: "none",
      blur: "none",
      motion: "lift",
    },
    tokens: {
      light: {
        "--accent": "#9e3f5c",
        "--accent-hover": "#82314a",
        "--accent-soft": "#f4dde2",
        "--accent-tint": "#faecef",
        "--accent-border": "#dcb0ba",
        "--surface": "#faf4ed",
        "--surface-subtle": "#fffaf3",
        "--surface-sidebar": "#f2e9e1",
        "--surface-hover": "#e6dcd3",
        "--line": "#dfd4ca",
        "--line-strong": "#c4b6a8",
        "--ink": "#2e2a45",
        "--ink-muted": "#575279",
        "--ink-subtle": "#686285",
      },
      dark: {
        "--accent": "#eb6f92",
        "--accent-hover": "#f08ea9",
        "--accent-soft": "#3a2232",
        "--accent-tint": "#2e1b28",
        "--accent-border": "#7a3b52",
        "--surface": "#191724",
        "--surface-subtle": "#1f1d2e",
        "--surface-sidebar": "#13111c",
        "--surface-hover": "#26233a",
        "--line": "#312e47",
        "--line-strong": "#494466",
        "--ink": "#e0def4",
        "--ink-muted": "#b8b4d4",
        "--ink-subtle": "#9e9ab8",
      },
    },
  },
  {
    id: "solarized",
    category: "iconic",
    labelVi: "Solarized",
    labelEn: "Solarized",
    tagVi: "Kinh điển dịu mắt",
    tagEn: "Precision",
    swatch: "#268bd2",
    axes: {
      radiusSm: "2px",
      radiusMd: "4px",
      radiusLg: "8px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "none",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "crisp",
    },
    tokens: {
      light: {
        "--accent": "#18649c",
        "--accent-hover": "#124e7a",
        "--accent-soft": "#e5e9dc",
        "--accent-tint": "#eef0e5",
        "--accent-border": "#9fc0ce",
        "--surface": "#fdf6e3",
        "--surface-subtle": "#f5edd8",
        "--surface-sidebar": "#eee8d5",
        "--surface-hover": "#e4dcc5",
        "--line": "#d3cbb2",
        "--line-strong": "#93a1a1",
        "--ink": "#073642",
        "--ink-muted": "#405258",
        "--ink-subtle": "#506168",
      },
      dark: {
        "--accent": "#2aa198",
        "--accent-hover": "#43bfb5",
        "--accent-soft": "#0a424d",
        "--accent-tint": "#073642",
        "--accent-border": "#1e6e72",
        "--surface": "#002b36",
        "--surface-subtle": "#073642",
        "--surface-sidebar": "#00212b",
        "--surface-hover": "#0d4352",
        "--line": "#134c5c",
        "--line-strong": "#2d6a7a",
        "--ink": "#eee8d5",
        "--ink-muted": "#b2bec0",
        "--ink-subtle": "#96a6a8",
      },
    },
  },
  // === RETRO & TECHNICAL ===
  {
    id: "pixel-gameboy",
    category: "retro",
    labelVi: "Pixel GameBoy",
    labelEn: "Pixel GameBoy",
    tagVi: "8-Bit Retro LCD",
    tagEn: "8-Bit LCD",
    swatch: "#306230",
    axes: {
      radiusSm: "0px",
      radiusMd: "0px",
      radiusLg: "0px",
      borderW: "2px",
      shadowCard: "3px 3px 0px #0f380f",
      shadowCardDark: "3px 3px 0px #000000",
      font: "mono",
      pattern: "dots",
      blur: "none",
      motion: "press",
    },
    tokens: {
      light: {
        "--accent": "#1e4a1e",
        "--accent-hover": "#0f380f",
        "--accent-soft": "#9bbc0f",
        "--accent-tint": "#b2cc58",
        "--accent-border": "#0f380f",
        "--surface": "#cadc9f",
        "--surface-subtle": "#b8ce82",
        "--surface-sidebar": "#a7be6d",
        "--surface-hover": "#96af5b",
        "--line": "#306230",
        "--line-strong": "#0f380f",
        "--ink": "#0f380f",
        "--ink-muted": "#1d461d",
        "--ink-subtle": "#244f24",
      },
      dark: {
        "--accent": "#a7e86f",
        "--accent-hover": "#c1f097",
        "--accent-soft": "#223b18",
        "--accent-tint": "#1b2e13",
        "--accent-border": "#79b848",
        "--surface": "#121f12",
        "--surface-subtle": "#192b19",
        "--surface-sidebar": "#0c140c",
        "--surface-hover": "#233d23",
        "--line": "#396139",
        "--line-strong": "#79b848",
        "--ink": "#e4f5c6",
        "--ink-muted": "#b2cf8f",
        "--ink-subtle": "#9ab876",
      },
    },
  },
  {
    id: "retro-95",
    category: "retro",
    labelVi: "Retro OS 95",
    labelEn: "Retro OS 95",
    tagVi: "Windows cổ điển",
    tagEn: "Classic 95",
    swatch: "#000080",
    axes: {
      radiusSm: "0px",
      radiusMd: "0px",
      radiusLg: "0px",
      borderW: "2px",
      shadowCard: "inset 1px 1px 0px #ffffff, inset -1px -1px 0px #808080",
      shadowCardDark: "inset 1px 1px 0px #5e5e5e, inset -1px -1px 0px #000000",
      font: "mono",
      pattern: "bevel",
      blur: "none",
      motion: "press",
    },
    tokens: {
      light: {
        "--accent": "#000080",
        "--accent-hover": "#0000a8",
        "--accent-soft": "#b8c7e0",
        "--accent-tint": "#ccd7eb",
        "--accent-border": "#000080",
        "--surface": "#c8c8c4",
        "--surface-subtle": "#d8d8d4",
        "--surface-sidebar": "#b8b8b2",
        "--surface-hover": "#aaaaa4",
        "--line": "#7d7d78",
        "--line-strong": "#30302e",
        "--ink": "#111111",
        "--ink-muted": "#333330",
        "--ink-subtle": "#40403c",
      },
      dark: {
        "--accent": "#6aa2ff",
        "--accent-hover": "#91baff",
        "--accent-soft": "#172d52",
        "--accent-tint": "#122442",
        "--accent-border": "#4a78c2",
        "--surface": "#1c2026",
        "--surface-subtle": "#242930",
        "--surface-sidebar": "#14181d",
        "--surface-hover": "#2f3640",
        "--line": "#545d6b",
        "--line-strong": "#8692a6",
        "--ink": "#eef1f5",
        "--ink-muted": "#c2cad6",
        "--ink-subtle": "#a9b3c2",
      },
    },
  },
  {
    id: "blueprint-cad",
    category: "retro",
    labelVi: "Blueprint CAD",
    labelEn: "Blueprint CAD",
    tagVi: "Bản vẽ kỹ thuật",
    tagEn: "Technical Grid",
    swatch: "#1d4ed8",
    axes: {
      radiusSm: "0px",
      radiusMd: "2px",
      radiusLg: "2px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "none",
      font: "mono",
      pattern: "grid",
      blur: "none",
      motion: "crisp",
    },
    tokens: {
      light: {
        "--accent": "#1e40af",
        "--accent-hover": "#1e3a8a",
        "--accent-soft": "#d4e4ff",
        "--accent-tint": "#e5efff",
        "--accent-border": "#60a5fa",
        "--surface": "#e6f0ff",
        "--surface-subtle": "#f0f6ff",
        "--surface-sidebar": "#d4e3fc",
        "--surface-hover": "#c2d7fa",
        "--line": "#8fb4ea",
        "--line-strong": "#3b6fd4",
        "--ink": "#0c2047",
        "--ink-muted": "#284473",
        "--ink-subtle": "#365485",
      },
      dark: {
        "--accent": "#60a5fa",
        "--accent-hover": "#93c5fd",
        "--accent-soft": "#10284a",
        "--accent-tint": "#0c1f3b",
        "--accent-border": "#2563eb",
        "--surface": "#0b1930",
        "--surface-subtle": "#102342",
        "--surface-sidebar": "#081326",
        "--surface-hover": "#173159",
        "--line": "#22467a",
        "--line-strong": "#3b6eb5",
        "--ink": "#e6f0ff",
        "--ink-muted": "#a6c2eb",
        "--ink-subtle": "#8eafde",
      },
    },
  },
  // === EXPRESSIVE & ARTISTIC ===
  {
    id: "neo-brutalist",
    category: "expressive",
    labelVi: "Neo-Brutalist",
    labelEn: "Neo-Brutalist",
    tagVi: "Vàng chanh Pop",
    tagEn: "Bold Pop",
    swatch: "#eab308",
    axes: {
      radiusSm: "0px",
      radiusMd: "2px",
      radiusLg: "4px",
      borderW: "2px",
      shadowCard: "4px 4px 0px #111111",
      shadowCardDark: "4px 4px 0px #facc15",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "press",
    },
    tokens: {
      light: {
        "--accent": "#9a3412",
        "--accent-hover": "#7c2d12",
        "--accent-soft": "#fde68a",
        "--accent-tint": "#fef3c7",
        "--accent-border": "#111111",
        "--surface": "#ffef9f",
        "--surface-subtle": "#fff8d6",
        "--surface-sidebar": "#f5df6e",
        "--surface-hover": "#ebd14b",
        "--line": "#111111",
        "--line-strong": "#111111",
        "--ink": "#111111",
        "--ink-muted": "#332c14",
        "--ink-subtle": "#453b1c",
      },
      dark: {
        "--accent": "#facc15",
        "--accent-hover": "#fde047",
        "--accent-soft": "#3b3006",
        "--accent-tint": "#2c2404",
        "--accent-border": "#facc15",
        "--surface": "#121212",
        "--surface-subtle": "#1d1b12",
        "--surface-sidebar": "#0a0a0a",
        "--surface-hover": "#2b281a",
        "--line": "#5e5638",
        "--line-strong": "#facc15",
        "--ink": "#fefce8",
        "--ink-muted": "#e0d8b0",
        "--ink-subtle": "#c9c095",
      },
    },
  },
  {
    id: "synthwave",
    category: "expressive",
    labelVi: "Synthwave 84",
    labelEn: "Synthwave 84",
    tagVi: "Hoàng hôn Neon",
    tagEn: "Outrun",
    swatch: "#d946ef",
    axes: {
      radiusSm: "6px",
      radiusMd: "10px",
      radiusLg: "14px",
      borderW: "1px",
      shadowCard: "0 6px 20px rgba(162, 28, 175, 0.12)",
      shadowCardDark: "0 8px 26px rgba(217, 70, 239, 0.22)",
      font: "mono",
      pattern: "stripes",
      blur: "subtle",
      motion: "lift",
    },
    tokens: {
      light: {
        "--accent": "#a21caf",
        "--accent-hover": "#86198f",
        "--accent-soft": "#f3d6fa",
        "--accent-tint": "#fae8ff",
        "--accent-border": "#df96ed",
        "--surface": "#f7e8f6",
        "--surface-subtle": "#fcf2fb",
        "--surface-sidebar": "#ecd5eb",
        "--surface-hover": "#e0c2de",
        "--line": "#d3a8d0",
        "--line-strong": "#a96ea5",
        "--ink": "#2a1230",
        "--ink-muted": "#532f5e",
        "--ink-subtle": "#643e70",
      },
      dark: {
        "--accent": "#f472b6",
        "--accent-hover": "#f9a8d4",
        "--accent-soft": "#401a4a",
        "--accent-tint": "#311338",
        "--accent-border": "#a21caf",
        "--surface": "#1c1230",
        "--surface-subtle": "#251840",
        "--surface-sidebar": "#140c24",
        "--surface-hover": "#312152",
        "--line": "#442c6b",
        "--line-strong": "#7346a8",
        "--ink": "#fdf2fc",
        "--ink-muted": "#d5bce0",
        "--ink-subtle": "#bea1cc",
      },
    },
  },
  {
    id: "bauhaus",
    category: "expressive",
    labelVi: "Bauhaus Grid",
    labelEn: "Bauhaus Grid",
    tagVi: "Hình học cơ bản",
    tagEn: "Geometric",
    swatch: "#d92626",
    axes: {
      radiusSm: "0px",
      radiusMd: "0px",
      radiusLg: "2px",
      borderW: "2px",
      shadowCard: "none",
      shadowCardDark: "none",
      font: "sans",
      pattern: "grid",
      blur: "none",
      motion: "crisp",
    },
    tokens: {
      light: {
        "--accent": "#b91c1c",
        "--accent-hover": "#991b1b",
        "--accent-soft": "#e0ecff",
        "--accent-tint": "#f0f5ff",
        "--accent-border": "#1d4ed8",
        "--surface": "#f2f1ed",
        "--surface-subtle": "#ffffff",
        "--surface-sidebar": "#e6e3da",
        "--surface-hover": "#d9d5c8",
        "--line": "#262626",
        "--line-strong": "#121212",
        "--ink": "#121212",
        "--ink-muted": "#363636",
        "--ink-subtle": "#454545",
      },
      dark: {
        "--accent": "#f87171",
        "--accent-hover": "#fca5a5",
        "--accent-soft": "#172b54",
        "--accent-tint": "#112040",
        "--accent-border": "#60a5fa",
        "--surface": "#121212",
        "--surface-subtle": "#1a1a1a",
        "--surface-sidebar": "#0a0a0a",
        "--surface-hover": "#262626",
        "--line": "#4d4d4d",
        "--line-strong": "#e5e5e5",
        "--ink": "#f5f5f4",
        "--ink-muted": "#cccccc",
        "--ink-subtle": "#b3b3b3",
      },
    },
  },
  // === 10 WOTD COMPONENT-MORPHING PRESETS ===
  {
    id: "neo-swiss",
    category: "minimal",
    labelVi: "Neo-Swiss Editorial",
    labelEn: "Neo-Swiss Editorial",
    tagVi: "Lưới hairline & tạp chí",
    tagEn: "Hairline grid & editorial",
    swatch: "#d9381e",
    axes: {
      radiusSm: "0px",
      radiusMd: "0px",
      radiusLg: "0px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "none",
      font: "serif",
      pattern: "none",
      blur: "none",
      motion: "crisp",
      morph: "neo-swiss",
    },
    tokens: {
      light: {
        "--accent": "#d9381e",
        "--accent-hover": "#b82d17",
        "--accent-soft": "#fcebe8",
        "--accent-tint": "#fdf5f3",
        "--accent-border": "#f0c2b9",
        "--surface": "#f6f4ef",
        "--surface-subtle": "#f6f4ef",
        "--surface-sidebar": "#f0ede6",
        "--surface-hover": "#e7e3d9",
        "--line": "#cbc6bb",
        "--line-strong": "#111110",
        "--ink": "#111110",
        "--ink-muted": "#4f4c46",
        "--ink-subtle": "#5c5952",
      },
      dark: {
        "--accent": "#ff5a3c",
        "--accent-hover": "#ff7359",
        "--accent-soft": "#321814",
        "--accent-tint": "#24120f",
        "--accent-border": "#6b2920",
        "--surface": "#111110",
        "--surface-subtle": "#151513",
        "--surface-sidebar": "#181715",
        "--surface-hover": "#23221e",
        "--line": "#2e2c28",
        "--line-strong": "#f4f1ea",
        "--ink": "#f4f1ea",
        "--ink-muted": "#b8b2a7",
        "--ink-subtle": "#9e998f",
      },
    },
  },
  {
    id: "spatial-glass",
    category: "expressive",
    labelVi: "Spatial Glass Bento",
    labelEn: "Spatial Glass Bento",
    tagVi: "Kính mờ & viền sáng",
    tagEn: "Frosted glass & specular",
    swatch: "#4f46e5",
    axes: {
      radiusSm: "12px",
      radiusMd: "14px",
      radiusLg: "20px",
      borderW: "1px",
      shadowCard: "0 18px 40px -18px rgba(15, 23, 42, 0.22)",
      shadowCardDark: "0 20px 48px -18px rgba(0, 0, 0, 0.65)",
      font: "sans",
      pattern: "none",
      blur: "subtle",
      motion: "lift",
      morph: "spatial-glass",
    },
    tokens: {
      light: {
        "--accent": "#4f46e5",
        "--accent-hover": "#4338ca",
        "--accent-soft": "#eef2ff",
        "--accent-tint": "#f5f7ff",
        "--accent-border": "#c7d2fe",
        "--surface": "#eef2f9",
        "--surface-subtle": "#f6f8fd",
        "--surface-sidebar": "#e6ecf7",
        "--surface-hover": "#dce4f4",
        "--line": "#d3ddec",
        "--line-strong": "#94a3b8",
        "--ink": "#0f172a",
        "--ink-muted": "#475569",
        "--ink-subtle": "#64748b",
      },
      dark: {
        "--accent": "#818cf8",
        "--accent-hover": "#a5b4fc",
        "--accent-soft": "#1e2245",
        "--accent-tint": "#151933",
        "--accent-border": "#3730a3",
        "--surface": "#0b1020",
        "--surface-subtle": "#11192e",
        "--surface-sidebar": "#070b14",
        "--surface-hover": "#1a2542",
        "--line": "#25314d",
        "--line-strong": "#4b5a7d",
        "--ink": "#f1f5f9",
        "--ink-muted": "#a9b7cb",
        "--ink-subtle": "#94a3b8",
      },
    },
  },
  {
    id: "kinetic-studio",
    category: "expressive",
    labelVi: "Kinetic Dark Studio",
    labelEn: "Kinetic Dark Studio",
    tagVi: "Viền gradient & LED pulse",
    tagEn: "Gradient rim & LED",
    swatch: "#38f8b3",
    axes: {
      radiusSm: "4px",
      radiusMd: "6px",
      radiusLg: "12px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "0 0 0 1px rgba(56, 248, 179, 0.16)",
      font: "mono",
      pattern: "dots",
      blur: "none",
      motion: "lift",
      morph: "kinetic-studio",
    },
    tokens: {
      light: {
        "--accent": "#059669",
        "--accent-hover": "#047857",
        "--accent-soft": "#e6f8f1",
        "--accent-tint": "#f0fbf7",
        "--accent-border": "#a7f3d0",
        "--surface": "#f1f4f8",
        "--surface-subtle": "#ffffff",
        "--surface-sidebar": "#e7ebf2",
        "--surface-hover": "#dbe1eb",
        "--line": "#cbd3e0",
        "--line-strong": "#059669",
        "--ink": "#0d1117",
        "--ink-muted": "#475569",
        "--ink-subtle": "#525d70",
      },
      dark: {
        "--accent": "#38f8b3",
        "--accent-hover": "#62f9c2",
        "--accent-soft": "#0e2920",
        "--accent-tint": "#0a1e17",
        "--accent-border": "#1d6b4f",
        "--surface": "#08090c",
        "--surface-subtle": "#101218",
        "--surface-sidebar": "#0c0e13",
        "--surface-hover": "#181c26",
        "--line": "#232734",
        "--line-strong": "#38f8b3",
        "--ink": "#f4f6fb",
        "--ink-muted": "#a2abc0",
        "--ink-subtle": "#8b93a7",
      },
    },
  },
  {
    id: "tactile-hardware",
    category: "retro",
    labelVi: "Tactile Hardware",
    labelEn: "Tactile Hardware",
    tagVi: "Vỏ mờ & nút cơ lún",
    tagEn: "Matte chassis & keycaps",
    swatch: "#ff5500",
    axes: {
      radiusSm: "6px",
      radiusMd: "8px",
      radiusLg: "14px",
      borderW: "1px",
      shadowCard: "0 6px 0 #9d978a",
      shadowCardDark: "0 6px 0 #111214",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "press",
      morph: "tactile-hardware",
    },
    tokens: {
      light: {
        "--accent": "#dc4900",
        "--accent-hover": "#c23f00",
        "--accent-soft": "#ffe9dd",
        "--accent-tint": "#fff2eb",
        "--accent-border": "#ffb38a",
        "--surface": "#dfdcd5",
        "--surface-subtle": "#ebe8e1",
        "--surface-sidebar": "#d7d3cb",
        "--surface-hover": "#cec9bf",
        "--line": "#b9b4a9",
        "--line-strong": "#8f897c",
        "--ink": "#1e1d1b",
        "--ink-muted": "#524e47",
        "--ink-subtle": "#635f57",
      },
      dark: {
        "--accent": "#ff6214",
        "--accent-hover": "#ff7936",
        "--accent-soft": "#3a1f10",
        "--accent-tint": "#2b170c",
        "--accent-border": "#8c370c",
        "--surface": "#1c1d1f",
        "--surface-subtle": "#25272a",
        "--surface-sidebar": "#161719",
        "--surface-hover": "#2f3237",
        "--line": "#3a3d42",
        "--line-strong": "#585c63",
        "--ink": "#f0eee9",
        "--ink-muted": "#b4b0a7",
        "--ink-subtle": "#98948b",
      },
    },
  },
  {
    id: "poster-brutal",
    category: "expressive",
    labelVi: "Poster Brutalism",
    labelEn: "Poster Brutalism",
    tagVi: "Display cực lớn & đảo màu",
    tagEn: "Oversized slabs & invert",
    swatch: "#ff2e63",
    axes: {
      radiusSm: "0px",
      radiusMd: "0px",
      radiusLg: "0px",
      borderW: "3px",
      shadowCard: "8px 8px 0 #111111",
      shadowCardDark: "8px 8px 0 #fff566",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "press",
      morph: "poster-brutal",
    },
    tokens: {
      light: {
        "--accent": "#ff2e63",
        "--accent-hover": "#111111",
        "--accent-soft": "#ffe1e8",
        "--accent-tint": "#fff0f4",
        "--accent-border": "#111111",
        "--surface": "#fff566",
        "--surface-subtle": "#ffffff",
        "--surface-sidebar": "#111111",
        "--surface-hover": "#f5ea42",
        "--line": "#111111",
        "--line-strong": "#111111",
        "--ink": "#111111",
        "--ink-muted": "#2d2d2d",
        "--ink-subtle": "#3d3d3d",
      },
      dark: {
        "--accent": "#00f5d4",
        "--accent-hover": "#fff566",
        "--accent-soft": "#0e3832",
        "--accent-tint": "#092622",
        "--accent-border": "#fff566",
        "--surface": "#111111",
        "--surface-subtle": "#1d1d1d",
        "--surface-sidebar": "#181818",
        "--surface-hover": "#2b2b2b",
        "--line": "#fff566",
        "--line-strong": "#fff566",
        "--ink": "#fff566",
        "--ink-muted": "#f3ec8c",
        "--ink-subtle": "#dfd671",
      },
    },
  },
  {
    id: "luxury-atelier",
    category: "minimal",
    labelVi: "Luxury Atelier",
    labelEn: "Luxury Atelier",
    tagVi: "Viền đôi & vàng mảnh",
    tagEn: "Double frame & gold",
    swatch: "#8f6b32",
    axes: {
      radiusSm: "0px",
      radiusMd: "0px",
      radiusLg: "0px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "none",
      font: "serif",
      pattern: "none",
      blur: "none",
      motion: "crisp",
      morph: "luxury-atelier",
    },
    tokens: {
      light: {
        "--accent": "#8f6b32",
        "--accent-hover": "#745626",
        "--accent-soft": "#f3ebdc",
        "--accent-tint": "#faf6ee",
        "--accent-border": "#cbbba1",
        "--surface": "#f7f3ed",
        "--surface-subtle": "#fdfbf8",
        "--surface-sidebar": "#efe9e0",
        "--surface-hover": "#e6ded2",
        "--line": "#cbbba1",
        "--line-strong": "#8f6b32",
        "--ink": "#1d1a16",
        "--ink-muted": "#5c5449",
        "--ink-subtle": "#6e6559",
      },
      dark: {
        "--accent": "#d4b072",
        "--accent-hover": "#e2c48f",
        "--accent-soft": "#2c2416",
        "--accent-tint": "#211b11",
        "--accent-border": "#5c4c34",
        "--surface": "#0f0e0c",
        "--surface-subtle": "#161411",
        "--surface-sidebar": "#0b0a09",
        "--surface-hover": "#201d18",
        "--line": "#5c4c34",
        "--line-strong": "#d4b072",
        "--ink": "#f3ece0",
        "--ink-muted": "#bfb199",
        "--ink-subtle": "#a69882",
      },
    },
  },
  {
    id: "organic-clay",
    category: "expressive",
    labelVi: "Organic Clay 3D",
    labelEn: "Organic Clay 3D",
    tagVi: "Mềm phồng & bouncy",
    tagEn: "Inflated 3D & bouncy",
    swatch: "#7c5cff",
    axes: {
      radiusSm: "14px",
      radiusMd: "18px",
      radiusLg: "28px",
      borderW: "1px",
      shadowCard: "0 18px 34px -16px rgba(60, 40, 120, 0.25)",
      shadowCardDark: "0 18px 34px -16px rgba(0, 0, 0, 0.55)",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "lift",
      morph: "organic-clay",
    },
    tokens: {
      light: {
        "--accent": "#7c5cff",
        "--accent-hover": "#6644f0",
        "--accent-soft": "#ece7ff",
        "--accent-tint": "#f5f2ff",
        "--accent-border": "#c9bdff",
        "--surface": "#ece7f6",
        "--surface-subtle": "#f7f4fc",
        "--surface-sidebar": "#e3dbf2",
        "--surface-hover": "#d9cfee",
        "--line": "#d6cce8",
        "--line-strong": "#b8a8dc",
        "--ink": "#2a2142",
        "--ink-muted": "#5a4f78",
        "--ink-subtle": "#675b85",
      },
      dark: {
        "--accent": "#9b82ff",
        "--accent-hover": "#b29eff",
        "--accent-soft": "#2d2452",
        "--accent-tint": "#231c40",
        "--accent-border": "#5844a6",
        "--surface": "#1e1a2e",
        "--surface-subtle": "#28233d",
        "--surface-sidebar": "#1b172a",
        "--surface-hover": "#322c4c",
        "--line": "#3d355b",
        "--line-strong": "#625690",
        "--ink": "#f3effc",
        "--ink-muted": "#bfb5dc",
        "--ink-subtle": "#a99ec9",
      },
    },
  },
  {
    id: "cyber-hud",
    category: "retro",
    labelVi: "Cyber Telemetry HUD",
    labelEn: "Cyber Telemetry HUD",
    tagVi: "Cắt vát góc & ngàm sáng",
    tagEn: "Chamfered cockpit HUD",
    swatch: "#00e5ff",
    axes: {
      radiusSm: "0px",
      radiusMd: "0px",
      radiusLg: "0px",
      borderW: "1px",
      shadowCard: "none",
      shadowCardDark: "inset 0 0 24px rgba(0, 229, 255, 0.08)",
      font: "mono",
      pattern: "grid",
      blur: "none",
      motion: "crisp",
      morph: "cyber-hud",
    },
    tokens: {
      light: {
        "--accent": "#007ea7",
        "--accent-hover": "#006687",
        "--accent-soft": "#dff2f9",
        "--accent-tint": "#eef8fc",
        "--accent-border": "#84cce4",
        "--surface": "#eaf2f7",
        "--surface-subtle": "#f6fbfe",
        "--surface-sidebar": "#dfeaf2",
        "--surface-hover": "#cfe0ec",
        "--line": "#a4c6da",
        "--line-strong": "#007ea7",
        "--ink": "#072233",
        "--ink-muted": "#385b70",
        "--ink-subtle": "#46697f",
      },
      dark: {
        "--accent": "#00e5ff",
        "--accent-hover": "#40ecff",
        "--accent-soft": "#072c38",
        "--accent-tint": "#051f29",
        "--accent-border": "#0e6b82",
        "--surface": "#050a12",
        "--surface-subtle": "#0a1422",
        "--surface-sidebar": "#070e18",
        "--surface-hover": "#0f2036",
        "--line": "#173652",
        "--line-strong": "#00e5ff",
        "--ink": "#d9f3ff",
        "--ink-muted": "#88b3cc",
        "--ink-subtle": "#6994ad",
      },
    },
  },
  {
    id: "wabi-sabi",
    category: "minimal",
    labelVi: "Wabi-Sabi Paper",
    labelEn: "Wabi-Sabi Paper",
    tagVi: "Giấy Washi & con dấu đỏ",
    tagEn: "Washi paper & hanko",
    swatch: "#a63d2d",
    axes: {
      radiusSm: "3px",
      radiusMd: "6px",
      radiusLg: "18px",
      borderW: "1px",
      shadowCard: "0 6px 20px -14px rgba(44, 42, 37, 0.25)",
      shadowCardDark: "none",
      font: "serif",
      pattern: "none",
      blur: "none",
      motion: "crisp",
      morph: "wabi-sabi",
    },
    tokens: {
      light: {
        "--accent": "#a63d2d",
        "--accent-hover": "#873023",
        "--accent-soft": "#f5e6e3",
        "--accent-tint": "#faf1ef",
        "--accent-border": "#dfa9a0",
        "--surface": "#f3efe6",
        "--surface-subtle": "#faf7f0",
        "--surface-sidebar": "#eae4d7",
        "--surface-hover": "#e0d9c9",
        "--line": "#cfc8b8",
        "--line-strong": "#8f8878",
        "--ink": "#2c2a25",
        "--ink-muted": "#5c584e",
        "--ink-subtle": "#6e6a60",
      },
      dark: {
        "--accent": "#d46555",
        "--accent-hover": "#e07e70",
        "--accent-soft": "#341c19",
        "--accent-tint": "#261513",
        "--accent-border": "#6e3229",
        "--surface": "#1d1c19",
        "--surface-subtle": "#252420",
        "--surface-sidebar": "#181714",
        "--surface-hover": "#302e28",
        "--line": "#3e3c35",
        "--line-strong": "#6b675b",
        "--ink": "#ebe6da",
        "--ink-muted": "#b5b0a3",
        "--ink-subtle": "#9e998c",
      },
    },
  },
  {
    id: "chrome-y2k",
    category: "expressive",
    labelVi: "Chrome Y2K",
    labelEn: "Chrome Y2K",
    tagVi: "Kim loại bóng & acid",
    tagEn: "Metallic & acid lime",
    swatch: "#7cff00",
    axes: {
      radiusSm: "999px",
      radiusMd: "999px",
      radiusLg: "26px",
      borderW: "2px",
      shadowCard: "0 14px 28px -12px rgba(15, 23, 42, 0.28)",
      shadowCardDark: "0 14px 28px -12px rgba(0, 0, 0, 0.55)",
      font: "sans",
      pattern: "none",
      blur: "none",
      motion: "lift",
      morph: "chrome-y2k",
    },
    tokens: {
      light: {
        "--accent": "#458d00",
        "--accent-hover": "#3d7d00",
        "--accent-soft": "#ebffd4",
        "--accent-tint": "#f5ffea",
        "--accent-border": "#a2e854",
        "--surface": "#d9dee8",
        "--surface-subtle": "#eef2f7",
        "--surface-sidebar": "#cfd7e5",
        "--surface-hover": "#c3cde0",
        "--line": "#94a3b8",
        "--line-strong": "#475569",
        "--ink": "#0e1017",
        "--ink-muted": "#374151",
        "--ink-subtle": "#4b5563",
      },
      dark: {
        "--accent": "#a8ff00",
        "--accent-hover": "#beff40",
        "--accent-soft": "#1f2e08",
        "--accent-tint": "#162106",
        "--accent-border": "#4d7800",
        "--surface": "#0c0e14",
        "--surface-subtle": "#171c29",
        "--surface-sidebar": "#10131c",
        "--surface-hover": "#232a3b",
        "--line": "#64748b",
        "--line-strong": "#a8ff00",
        "--ink": "#f8fafc",
        "--ink-muted": "#cbd5e1",
        "--ink-subtle": "#9ca3af",
      },
    },
  },
];

export const THEME_PRESETS = THEME_STYLE_PRESETS;

export const THEME_STYLE_PRESET_MAP = new Map<ThemeStyleId, ThemeStylePreset>(
  THEME_STYLE_PRESETS.map((preset) => [preset.id, preset]),
);

export function normalizeStyleId(input: unknown): ThemeStyleId {
  if (typeof input === "string" && VALID_STYLE_IDS.has(input)) {
    return input as ThemeStyleId;
  }
  return "nura-teal";
}

function sanitizeModeOverrides(
  input: Record<string, unknown> | undefined,
): ThemeTokenOverrides {
  const out: ThemeTokenOverrides = {};
  if (!input || typeof input !== "object") return out;
  for (const key of THEME_TOKEN_KEYS) {
    if (!VALID_TOKEN_KEYS.has(key)) continue;
    const raw = input[key];
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim().toLowerCase();
    if (HEX_COLOR_RE.test(trimmed)) {
      out[key] = trimmed;
    }
  }
  return out;
}

/**
 * Total, idempotent normalizer for `ThemeTokensConfig`.
 * Strips unknown keys, invalid colors, and normalizes hex values to lowercase.
 */
export function normalizeThemeTokens(
  input: { light?: Record<string, unknown>; dark?: Record<string, unknown> } | undefined,
): ThemeTokensConfig {
  return {
    light: sanitizeModeOverrides(input?.light),
    dark: sanitizeModeOverrides(input?.dark),
  };
}

function serializeDecls(overrides: ThemeTokenOverrides): string {
  const entries: string[] = [];
  for (const key of THEME_TOKEN_KEYS) {
    const val = overrides[key];
    if (val && HEX_COLOR_RE.test(val)) {
      entries.push(`${key}:${val};`);
    }
  }
  return entries.join("");
}

function buildAxesDecls(preset: ThemeStylePreset, mode: ThemeTokenMode): string {
  const { axes } = preset;
  const shadow = mode === "dark" ? axes.shadowCardDark : axes.shadowCard;
  const fontVar =
    axes.font === "mono"
      ? "var(--font-jetbrains-mono),ui-monospace,SFMono-Regular,monospace"
      : axes.font === "serif"
        ? "var(--font-editorial),Georgia,ui-serif,serif"
        : "var(--font-inter),ui-sans-serif,system-ui,sans-serif";
  const blurVal = axes.blur === "subtle" ? "blur(10px)" : "none";
  return [
    `--radius-sm:${axes.radiusSm};`,
    `--radius-md:${axes.radiusMd};`,
    `--radius-lg:${axes.radiusLg};`,
    `--border-w:${axes.borderW};`,
    `--shadow-card:${shadow};`,
    `--font-active:${fontVar};`,
    `--backdrop-blur:${blurVal};`,
  ].join("");
}

/**
 * Builds a strict, injection-safe CSS stylesheet string for the 3-state theme system.
 * Combines selected style preset axes + validated per-token overrides.
 */
export function buildThemeTokensCss(
  tokens: ThemeTokensConfig,
  styleId: ThemeStyleId = "nura-teal",
): string {
  const safeStyle = normalizeStyleId(styleId);
  const preset = THEME_STYLE_PRESET_MAP.get(safeStyle);
  const normalized = normalizeThemeTokens(tokens);

  const lightDecls = [
    preset ? buildAxesDecls(preset, "light") : "",
    serializeDecls(normalized.light),
  ].join("");
  const darkDecls = [
    preset ? buildAxesDecls(preset, "dark") : "",
    serializeDecls(normalized.dark),
  ].join("");

  const parts: string[] = [];
  if (lightDecls) {
    parts.push(`:root{${lightDecls}}`);
  }
  if (darkDecls) {
    parts.push(
      `@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${darkDecls}}}`,
    );
    parts.push(`:root[data-theme="dark"]{${darkDecls}}`);
  }
  return parts.join("\n");
}

export const THEME_TOKENS_STYLE_ID = "nura-theme-tokens";

export function applyThemeTokensToDocument(
  tokens: ThemeTokensConfig,
  styleId: ThemeStyleId = "nura-teal",
): void {
  if (typeof document === "undefined") return;
  const safeStyle = normalizeStyleId(styleId);
  const preset = THEME_STYLE_PRESET_MAP.get(safeStyle);
  document.documentElement.setAttribute("data-ui-style", safeStyle);
  document.documentElement.setAttribute(
    "data-surface-pattern",
    preset?.axes.pattern ?? "none",
  );
  document.documentElement.setAttribute(
    "data-motion",
    preset?.axes.motion ?? "crisp",
  );
  document.documentElement.setAttribute(
    "data-morph",
    preset?.axes.morph ?? "default",
  );
  const css = buildThemeTokensCss(tokens, safeStyle);
  const existing = document.getElementById(
    THEME_TOKENS_STYLE_ID,
  ) as HTMLStyleElement | null;
  if (!css) {
    existing?.remove();
    return;
  }
  if (existing) {
    existing.textContent = css;
    return;
  }
  const style = document.createElement("style");
  style.id = THEME_TOKENS_STYLE_ID;
  style.textContent = css;
  document.head.appendChild(style);
}

export function countThemeTokenOverrides(tokens: ThemeTokensConfig): number {
  return Object.keys(tokens.light).length + Object.keys(tokens.dark).length;
}

export function getEffectiveTokenColor(
  tokens: ThemeTokensConfig,
  mode: ThemeTokenMode,
  key: ThemeTokenKey,
): string {
  const override = tokens[mode][key];
  if (override && HEX_COLOR_RE.test(override)) return override;
  const meta = THEME_TOKEN_META_MAP.get(key);
  if (!meta) return "#000000";
  return mode === "light" ? meta.defaultLight : meta.defaultDark;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  if (!HEX_COLOR_RE.test(hexA) || !HEX_COLOR_RE.test(hexB)) return 1;
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

export function wcagLevel(ratio: number): "AAA" | "AA" | "AA+" | "FAIL" {
  if (ratio >= 7) return "AAA";
  if (ratio >= 4.5) return "AA";
  if (ratio >= 3) return "AA+";
  return "FAIL";
}
