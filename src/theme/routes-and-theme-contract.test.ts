import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const EXPECTED_CORE_ROUTES = [
  "/",
  "/agents",
  "/autopilot",
  "/connections",
  "/governance",
  "/schedules",
];
const EXPECTED_DYNAMIC_ROUTES = ["/runs/[id]"];

function discoverPageRoutes(appDir: string): string[] {
  const routes: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "api") continue;
        walk(fullPath);
      } else if (entry.name === "page.tsx") {
        const rel = path.relative(appDir, dir).replace(/\\/g, "/");
        routes.push(rel === "" ? "/" : `/${rel}`);
      }
    }
  };
  walk(appDir);
  return routes.sort();
}

async function main() {
  let passed = 0;
  let failed = 0;
  async function check(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      passed += 1;
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      failed += 1;
      process.stdout.write(
        `FAIL | ${name} -> ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }

  process.stdout.write("\n=== Nura Core Routes & Theme Contract Tests ===\n");

  await check("src/app contains exactly 6 core routes + /runs/[id]", () => {
    const appDir = path.resolve(process.cwd(), "src/app");
    const discovered = discoverPageRoutes(appDir);
    const expected = [...EXPECTED_CORE_ROUTES, ...EXPECTED_DYNAMIC_ROUTES].sort();
    assert.deepEqual(
      discovered,
      expected,
      `Route drift! discovered=${discovered.join(",")} vs expected=${expected.join(",")}`,
    );
  });

  await check("every core route has matching vi/en nav label", async () => {
    const { MESSAGES } = await import("@/i18n/messages");
    for (const id of ["chat", "autopilot", "agents", "schedules", "connections", "governance"] as const) {
      assert.ok(MESSAGES.vi.nav[id]?.trim().length > 0, `Missing vi nav label for ${id}`);
      assert.ok(MESSAGES.en.nav[id]?.trim().length > 0, `Missing en nav label for ${id}`);
    }
  });

  await check(
    "themeTokens: strips invalid/injection values, normalizes hex, builds 3-state CSS",
    async () => {
      const { buildThemeTokensCss, normalizeThemeTokens, themeTokensSchema } =
        await import("@/theme/tokens");

      const dirty = normalizeThemeTokens({
        light: {
          "--accent": "#1D4ED8",
          "--accent-hover": "red;background:url(javascript:alert(1))",
          "--unknown-var": "#000000",
        },
        dark: {
          "--accent": " #3B82F6 ",
          "--surface": "not-a-color",
        },
      });
      assert.deepEqual(dirty.light, { "--accent": "#1d4ed8" });
      assert.deepEqual(dirty.dark, { "--accent": "#3b82f6" });
      assert.deepEqual(normalizeThemeTokens(dirty), dirty);

      const css = buildThemeTokensCss(dirty, "pixel-gameboy");
      assert.ok(css.includes(":root{"));
      assert.ok(css.includes("--radius-md:0px;"));
      assert.ok(css.includes("--accent:#1d4ed8;"));
      assert.ok(
        css.includes('@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){'),
      );
      assert.ok(css.includes(':root[data-theme="dark"]{'));
      assert.ok(css.includes("--accent:#3b82f6;"));
      assert.equal(css.includes("javascript:"), false);

      const badParse = themeTokensSchema.safeParse({
        light: { "--accent": "url(x)" },
        dark: {},
      });
      assert.equal(badParse.success, false);
    },
  );

  await check(
    "all 16 style presets x Light/Dark pass WCAG AA contrast (text>=4.5, muted>=4.5, accent>=3.0)",
    async () => {
      const {
        THEME_STYLE_PRESETS,
        contrastRatio,
        getEffectiveTokenColor,
        normalizeStyleId,
      } = await import("@/theme/tokens");

      assert.ok(
        THEME_STYLE_PRESETS.length >= 16,
        `Expected >= 16 style presets, got ${THEME_STYLE_PRESETS.length}`,
      );
      assert.equal(normalizeStyleId("not-a-style"), "nura-teal");

      for (const preset of THEME_STYLE_PRESETS) {
        for (const mode of ["light", "dark"] as const) {
          const surface = getEffectiveTokenColor(preset.tokens, mode, "--surface");
          const subtle = getEffectiveTokenColor(preset.tokens, mode, "--surface-subtle");
          const ink = getEffectiveTokenColor(preset.tokens, mode, "--ink");
          const muted = getEffectiveTokenColor(preset.tokens, mode, "--ink-muted");
          const accent = getEffectiveTokenColor(preset.tokens, mode, "--accent");

          assert.ok(contrastRatio(ink, surface) >= 4.5, `${preset.id} (${mode}) ink/surface`);
          assert.ok(contrastRatio(ink, subtle) >= 4.5, `${preset.id} (${mode}) ink/subtle`);
          assert.ok(contrastRatio(muted, surface) >= 4.5, `${preset.id} (${mode}) muted/surface`);
          assert.ok(contrastRatio(accent, surface) >= 3.0, `${preset.id} (${mode}) accent/surface`);
        }
      }
    },
  );

  process.stdout.write(
    `\nSummary: ${passed}/${passed + failed} routes & theme contract tests passed.\n\n`,
  );
  process.exit(failed > 0 ? 1 : 0);
}

void main();
