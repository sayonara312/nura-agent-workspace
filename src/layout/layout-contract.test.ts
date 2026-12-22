import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

// Isolate SQLite DB and layout config BEFORE importing DB/route modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-layout-contract-"));
const tempDbPath = path.join(tempDir, "layout-contract.db");
const tempLayoutPath = path.join(tempDir, "layout-config.json");
process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;
process.env.NURA_LAYOUT_CONFIG_PATH = tempLayoutPath;
delete process.env.NURA_DEFAULT_ROLE;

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

function seededRand(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

async function main() {
  const {
    DEFAULT_LAYOUT_CONFIG,
    LOCKED_VISIBLE_NAV_ITEMS,
    NAV_GROUP_IDS,
    NAV_ITEM_IDS,
    NAV_REGISTRY,
    normalizeLayoutConfig,
  } = await import("@/layout/config");
  const { NON_NAV_DYNAMIC_ROUTES } = await import("@/layout/registry");
  const {
    LayoutVersionConflictError,
    loadLayoutConfig,
    resetLayoutConfig,
    saveLayoutConfig,
  } = await import("@/layout/store");
  const { PUT: putLayout } = await import("@/app/api/layout/route");
  const { listAuditLogs } = await import("@/db/governance-repository");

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

  process.stdout.write("\n=== Nura Layout Engine Contract & Fuzz Tests ===\n");

  await check("filesystem page routes match NAV_REGISTRY 1:1", () => {
    const appDir = path.resolve(process.cwd(), "src/app");
    const discovered = discoverPageRoutes(appDir);
    const staticDiscovered = discovered.filter(
      (r) => !NON_NAV_DYNAMIC_ROUTES.includes(r),
    );
    const registered = NAV_REGISTRY.map((e) => e.href).sort();
    assert.deepEqual(
      staticDiscovered,
      registered,
      `Route drift! discovered=${staticDiscovered.join(",")} vs registry=${registered.join(",")}`,
    );
  });

  await check("every NAV_REGISTRY entry has matching vi/en nav label", async () => {
    const { MESSAGES } = await import("@/i18n/messages");
    for (const entry of NAV_REGISTRY) {
      assert.ok(
        MESSAGES.vi.nav[entry.id]?.trim().length > 0,
        `Missing vi nav label for ${entry.id}`,
      );
      assert.ok(
        MESSAGES.en.nav[entry.id]?.trim().length > 0,
        `Missing en nav label for ${entry.id}`,
      );
    }
  });

  await check(
    "fuzz 120 random configs: normalizeLayoutConfig is idempotent & preserves locked routes",
    () => {
      const rand = seededRand(20261222);
      for (let i = 0; i < 120; i += 1) {
        const subsetCount = Math.floor(rand() * (NAV_ITEM_IDS.length + 4));
        const navItems = Array.from({ length: subsetCount }, () => {
          const id = NAV_ITEM_IDS[Math.floor(rand() * NAV_ITEM_IDS.length)];
          const groupId =
            rand() < 0.8
              ? NAV_GROUP_IDS[Math.floor(rand() * NAV_GROUP_IDS.length)]
              : ("invalid-group" as typeof NAV_GROUP_IDS[number]);
          return { id, groupId, visible: rand() > 0.5 };
        });

        const groups = Array.from({ length: Math.floor(rand() * 6) }, () => ({
          id: NAV_GROUP_IDS[Math.floor(rand() * NAV_GROUP_IDS.length)],
          collapsed: rand() > 0.5,
        }));

        const once = normalizeLayoutConfig({
          shellMode:
            rand() < 0.75
              ? (["sidebar-left", "sidebar-right", "compact-rail"][
                  Math.floor(rand() * 3)
                ] as "sidebar-left")
              : ("broken-mode" as "sidebar-left"),
          sidebarWidth: rand() > 0.5 ? "wide" : "normal",
          navDensity: rand() > 0.5 ? "compact" : "comfortable",
          groups,
          navItems,
          roleHiddenItems: {
            viewer: ["chat", "layout"],
            product: ["models"],
            infra: ["layout"],
            admin: ["layout", "languages"],
          },
        });

        const twice = normalizeLayoutConfig(once);
        assert.deepEqual(once, twice, `Not idempotent at iteration ${i}`);
        assert.equal(once.navItems.length, NAV_ITEM_IDS.length);
        assert.equal(once.groups.length, NAV_GROUP_IDS.length);

        for (const lockedId of LOCKED_VISIBLE_NAV_ITEMS) {
          assert.equal(
            once.navItems.find((x) => x.id === lockedId)?.visible,
            true,
            `Locked item ${lockedId} was hidden at iteration ${i}`,
          );
          assert.equal(once.roleHiddenItems.admin.includes(lockedId), false);
          assert.equal(once.roleHiddenItems.infra.includes(lockedId), false);
        }
      }
    },
  );

  await check("versioned store: conflict (409) & malformed JSON fallback", () => {
    const s1 = saveLayoutConfig(
      { ...DEFAULT_LAYOUT_CONFIG, shellMode: "sidebar-right" },
      1,
    );
    assert.equal(s1.version, 2);
    assert.equal(s1.config.shellMode, "sidebar-right");

    assert.throws(
      () => saveLayoutConfig(DEFAULT_LAYOUT_CONFIG, 1),
      LayoutVersionConflictError,
    );

    const s2 = resetLayoutConfig(2);
    assert.equal(s2.version, 3);
    assert.equal(s2.config.shellMode, "sidebar-left");

    fs.writeFileSync(tempLayoutPath, "{not valid json", "utf8");
    const recovered = loadLayoutConfig();
    assert.equal(recovered.version, 1);
    assert.equal(recovered.config.shellMode, "sidebar-left");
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

      let minInkRatio = Infinity;
      let minMutedRatio = Infinity;
      let minAccentRatio = Infinity;

      for (const preset of THEME_STYLE_PRESETS) {
        for (const mode of ["light", "dark"] as const) {
          const surface = getEffectiveTokenColor(preset.tokens, mode, "--surface");
          const subtle = getEffectiveTokenColor(
            preset.tokens,
            mode,
            "--surface-subtle",
          );
          const ink = getEffectiveTokenColor(preset.tokens, mode, "--ink");
          const muted = getEffectiveTokenColor(
            preset.tokens,
            mode,
            "--ink-muted",
          );
          const accent = getEffectiveTokenColor(preset.tokens, mode, "--accent");

          const inkSurface = contrastRatio(ink, surface);
          const inkSubtle = contrastRatio(ink, subtle);
          const mutedSurface = contrastRatio(muted, surface);
          const accentSurface = contrastRatio(accent, surface);

          minInkRatio = Math.min(minInkRatio, inkSurface, inkSubtle);
          minMutedRatio = Math.min(minMutedRatio, mutedSurface);
          minAccentRatio = Math.min(minAccentRatio, accentSurface);

          assert.ok(
            inkSurface >= 4.5,
            `${preset.id} (${mode}) ink/surface contrast ${inkSurface.toFixed(2)} < 4.5`,
          );
          assert.ok(
            inkSubtle >= 4.5,
            `${preset.id} (${mode}) ink/subtle contrast ${inkSubtle.toFixed(2)} < 4.5`,
          );
          assert.ok(
            mutedSurface >= 4.5,
            `${preset.id} (${mode}) muted/surface contrast ${mutedSurface.toFixed(2)} < 4.5`,
          );
          assert.ok(
            accentSurface >= 3.0,
            `${preset.id} (${mode}) accent/surface contrast ${accentSurface.toFixed(2)} < 3.0`,
          );
        }
      }
      process.stdout.write(
        `  -> ${THEME_STYLE_PRESETS.length * 2} combos verified | min ink=${minInkRatio.toFixed(2)}:1 | min muted=${minMutedRatio.toFixed(2)}:1 | min accent=${minAccentRatio.toFixed(2)}:1\n`,
      );
    },
  );

  await check(
    "API /api/layout: RBAC 403 + audit_logs, 200 admin save, 409 conflict",
    async () => {
      const initial = loadLayoutConfig();

      const viewerRes = await putLayout(
        new NextRequest("http://localhost/api/layout", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "x-nura-role": "viewer",
          },
          body: JSON.stringify({
            action: "save",
            config: { ...DEFAULT_LAYOUT_CONFIG, shellMode: "compact-rail" },
            expectedVersion: initial.version,
          }),
        }),
      );
      assert.equal(viewerRes.status, 403);

      const adminRes = await putLayout(
        new NextRequest("http://localhost/api/layout", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "x-nura-role": "admin",
          },
          body: JSON.stringify({
            action: "save",
            config: { ...DEFAULT_LAYOUT_CONFIG, shellMode: "compact-rail" },
            expectedVersion: initial.version,
          }),
        }),
      );
      assert.equal(adminRes.status, 200);

      const staleRes = await putLayout(
        new NextRequest("http://localhost/api/layout", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "x-nura-role": "admin",
          },
          body: JSON.stringify({
            action: "reset",
            expectedVersion: initial.version,
          }),
        }),
      );
      assert.equal(staleRes.status, 409);

      const logs = await listAuditLogs(20);
      assert.ok(logs.some((l) => l.action === "layout.update_denied"));
      assert.ok(logs.some((l) => l.action === "layout.updated"));
    },
  );

  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain SQLite handles.
  }

  process.stdout.write(
    `\nSummary: ${passed}/${passed + failed} layout engine contract tests passed.\n\n`,
  );
  process.exit(failed > 0 ? 1 : 0);
}

void main();
