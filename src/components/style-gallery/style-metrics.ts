import {
  getEffectiveTokenColor,
  type ThemeStylePreset,
  type ThemeTokenMode,
} from "@/theme/tokens";

export interface PresetSurfaceTokens {
  surface: string;
  subtle: string;
  sidebar: string;
  line: string;
  ink: string;
  inkMuted: string;
  accent: string;
  accentSoft: string;
  shadow: string;
  fontFamily: string;
  borderStyle: "solid" | "outset";
  backgroundImage?: string;
  backgroundSize?: string;
}

export interface StyleAxisScore {
  key: "color" | "type" | "radius" | "depth";
  labelVi: string;
  labelEn: string;
  score: number;
  detail: string;
}

export interface StyleScoreSummary {
  overall: number;
  axes: StyleAxisScore[];
  contrastLabel: string;
}

function parseHex(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0.5;
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function getContrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function getPresetFontFamily(font: ThemeStylePreset["axes"]["font"]): string {
  if (font === "mono") return "var(--font-jetbrains-mono), monospace";
  if (font === "serif") return "var(--font-editorial), Georgia, serif";
  return "var(--font-inter), sans-serif";
}

export function getPresetPatternStyle(
  pattern: ThemeStylePreset["axes"]["pattern"],
  lineColor: string,
): { backgroundImage?: string; backgroundSize?: string } {
  if (pattern === "grid") {
    return {
      backgroundImage: `linear-gradient(to right, ${lineColor}66 1px, transparent 1px), linear-gradient(to bottom, ${lineColor}66 1px, transparent 1px)`,
      backgroundSize: "12px 12px",
    };
  }
  if (pattern === "dots") {
    return {
      backgroundImage: `radial-gradient(${lineColor}88 1px, transparent 1px)`,
      backgroundSize: "10px 10px",
    };
  }
  if (pattern === "stripes") {
    return {
      backgroundImage: `repeating-linear-gradient(-45deg, transparent, transparent 8px, ${lineColor}44 8px, ${lineColor}44 9px)`,
      backgroundSize: undefined,
    };
  }
  return {};
}

export function getPresetSurfaceTokens(
  preset: ThemeStylePreset,
  mode: ThemeTokenMode,
): PresetSurfaceTokens {
  const surface = getEffectiveTokenColor(preset.tokens, mode, "--surface");
  const subtle = getEffectiveTokenColor(preset.tokens, mode, "--surface-subtle");
  const sidebar = getEffectiveTokenColor(
    preset.tokens,
    mode,
    "--surface-sidebar",
  );
  const line = getEffectiveTokenColor(preset.tokens, mode, "--line");
  const ink = getEffectiveTokenColor(preset.tokens, mode, "--ink");
  const inkMuted = getEffectiveTokenColor(preset.tokens, mode, "--ink-muted");
  const accent = getEffectiveTokenColor(preset.tokens, mode, "--accent");
  const accentSoft = getEffectiveTokenColor(
    preset.tokens,
    mode,
    "--accent-soft",
  );
  const shadow =
    mode === "dark" ? preset.axes.shadowCardDark : preset.axes.shadowCard;
  const patternStyle = getPresetPatternStyle(preset.axes.pattern, line);

  return {
    surface,
    subtle,
    sidebar,
    line,
    ink,
    inkMuted,
    accent,
    accentSoft,
    shadow,
    fontFamily: getPresetFontFamily(preset.axes.font),
    borderStyle: preset.axes.pattern === "bevel" ? "outset" : "solid",
    ...patternStyle,
  };
}

function clampScore(value: number): number {
  return Math.round(Math.min(10, Math.max(5.5, value)) * 10) / 10;
}

export function computeStyleScores(
  preset: ThemeStylePreset,
  mode: ThemeTokenMode,
): StyleScoreSummary {
  const t = getPresetSurfaceTokens(preset, mode);
  const inkContrast = getContrastRatio(t.ink, t.surface);
  const accentContrast = getContrastRatio(t.accent, t.surface);

  const colorScore = clampScore(5.8 + Math.min(4.2, (accentContrast / 6.5) * 4.2));
  const typeBonus = preset.axes.font === "sans" ? 0.2 : 0.4;
  const typeScore = clampScore(
    5.8 + Math.min(3.8, (inkContrast / 11) * 3.8) + typeBonus,
  );

  const radiusNum = parseFloat(preset.axes.radiusMd) || 0;
  const radiusScore = clampScore(
    radiusNum === 0
      ? 8.8
      : radiusNum <= 8
        ? 9.4
        : radiusNum <= 14
          ? 9.0
          : 8.5,
  );

  const hasShadow = t.shadow !== "none";
  const hasPattern = preset.axes.pattern !== "none";
  const hasBlur = preset.axes.blur === "subtle";
  const borderNum = parseFloat(preset.axes.borderW) || 1;
  const depthRaw =
    7.2 +
    (hasShadow ? 1.1 : 0.3) +
    (hasPattern ? 0.9 : 0.3) +
    (hasBlur ? 0.4 : 0) +
    (borderNum >= 2 ? 0.4 : 0.2);
  const depthScore = clampScore(depthRaw);

  const overall =
    Math.round(
      ((colorScore + typeScore + radiusScore + depthScore) / 4) * 10,
    ) / 10;

  return {
    overall,
    contrastLabel: `${inkContrast.toFixed(1)}:1`,
    axes: [
      {
        key: "color",
        labelVi: "Màu sắc",
        labelEn: "Color",
        score: colorScore,
        detail: `${accentContrast.toFixed(1)}:1`,
      },
      {
        key: "type",
        labelVi: "Chữ viết",
        labelEn: "Type",
        score: typeScore,
        detail: preset.axes.font.toUpperCase(),
      },
      {
        key: "radius",
        labelVi: "Bo góc",
        labelEn: "Radius",
        score: radiusScore,
        detail: preset.axes.radiusMd,
      },
      {
        key: "depth",
        labelVi: "Độ sâu",
        labelEn: "Depth",
        score: depthScore,
        detail: preset.axes.pattern === "none" ? preset.axes.borderW : preset.axes.pattern,
      },
    ],
  };
}
