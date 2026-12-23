import { z } from "zod";
import type { AgentRole } from "@/mastra/auth/scopes";
import {
  DEFAULT_THEME_TOKENS,
  normalizeStyleId,
  normalizeThemeTokens,
  themeStyleIdSchema,
  themeTokensSchema,
  type ThemeStyleId,
  type ThemeTokensConfig,
} from "@/theme/tokens";
import {
  LOCKED_VISIBLE_NAV_ITEMS,
  NAV_GROUP_IDS,
  NAV_GROUPS,
  NAV_ITEM_IDS,
  NAV_REGISTRY,
  NAV_REGISTRY_MAP,
  type NavGroupId,
  type NavItemId,
} from "./registry";

export {
  LOCKED_VISIBLE_NAV_ITEMS,
  NAV_GROUP_IDS,
  NAV_GROUPS,
  NAV_ITEM_HREFS,
  NAV_ITEM_IDS,
  NAV_REGISTRY,
  NAV_REGISTRY_MAP,
  type NavGroupId,
  type NavItemId,
} from "./registry";

export const SHELL_MODES = [
  "sidebar-left",
  "sidebar-right",
  "compact-rail",
] as const;
export type ShellMode = (typeof SHELL_MODES)[number];
export type SidebarWidth = "normal" | "wide";
export type NavDensity = "compact" | "comfortable";

export const ROLE_KEYS: readonly AgentRole[] = [
  "viewer",
  "product",
  "infra",
  "admin",
];

export interface NavGroupConfig {
  id: NavGroupId;
  collapsed: boolean;
}

export interface NavItemConfig {
  id: NavItemId;
  groupId: NavGroupId;
  visible: boolean;
}

export type RoleHiddenMap = Record<AgentRole, NavItemId[]>;

export interface LayoutConfig {
  shellMode: ShellMode;
  sidebarWidth: SidebarWidth;
  navDensity: NavDensity;
  showBrandTitle: boolean;
  showThemeToggle: boolean;
  showLanguageToggle: boolean;
  showWorkspaceStatus: boolean;
  enableCommandPalette: boolean;
  groups: NavGroupConfig[];
  navItems: NavItemConfig[];
  roleHiddenItems: RoleHiddenMap;
  styleId: ThemeStyleId;
  themeTokens: ThemeTokensConfig;
}

export interface LayoutConfigFile {
  version: number;
  updatedAt: string | null;
  config: LayoutConfig;
}

export const LAYOUT_STORAGE_KEY = "nura-layout-shell";

const navGroupConfigSchema = z.object({
  id: z.enum(NAV_GROUP_IDS),
  collapsed: z.boolean(),
});

const navItemConfigSchema = z.object({
  id: z.enum(NAV_ITEM_IDS),
  groupId: z.enum(NAV_GROUP_IDS).default("core"),
  visible: z.boolean(),
});

const roleHiddenArraySchema = z.array(z.enum(NAV_ITEM_IDS)).max(NAV_ITEM_IDS.length);

export const layoutConfigSchema = z.object({
  shellMode: z.enum(SHELL_MODES).default("sidebar-left"),
  sidebarWidth: z.enum(["normal", "wide"]).default("normal"),
  navDensity: z.enum(["compact", "comfortable"]).default("comfortable"),
  showBrandTitle: z.boolean().default(true),
  showThemeToggle: z.boolean().default(true),
  showLanguageToggle: z.boolean().default(true),
  showWorkspaceStatus: z.boolean().default(true),
  enableCommandPalette: z.boolean().default(true),
  groups: z.array(navGroupConfigSchema).max(NAV_GROUP_IDS.length).default([]),
  navItems: z.array(navItemConfigSchema).max(NAV_ITEM_IDS.length).default([]),
  roleHiddenItems: z
    .object({
      viewer: roleHiddenArraySchema.default([]),
      product: roleHiddenArraySchema.default([]),
      infra: roleHiddenArraySchema.default([]),
      admin: roleHiddenArraySchema.default([]),
    })
    .default({ viewer: [], product: [], infra: [], admin: [] }),
  styleId: themeStyleIdSchema.default("nura-teal"),
  themeTokens: themeTokensSchema.default(DEFAULT_THEME_TOKENS),
});

export const layoutConfigFileSchema = z.object({
  version: z.number().int().min(1).default(1),
  updatedAt: z.string().nullable().default(null),
  config: layoutConfigSchema,
});

function buildDefaultRoleHiddenItems(): RoleHiddenMap {
  const result: RoleHiddenMap = {
    viewer: [],
    product: [],
    infra: [],
    admin: [],
  };
  for (const role of ROLE_KEYS) {
    result[role] = NAV_REGISTRY.filter(
      (entry) => !entry.lockedVisible && !entry.defaultRoles.includes(role),
    ).map((entry) => entry.id);
  }
  return result;
}

export const DEFAULT_LAYOUT_CONFIG: LayoutConfig = {
  shellMode: "sidebar-left",
  sidebarWidth: "normal",
  navDensity: "comfortable",
  showBrandTitle: true,
  showThemeToggle: true,
  showLanguageToggle: true,
  showWorkspaceStatus: true,
  enableCommandPalette: true,
  groups: NAV_GROUPS.map((g) => ({ id: g.id, collapsed: g.defaultCollapsed })),
  navItems: NAV_REGISTRY.map((entry) => ({
    id: entry.id,
    groupId: entry.defaultGroup,
    visible: true,
  })),
  roleHiddenItems: buildDefaultRoleHiddenItems(),
  styleId: "nura-teal",
  themeTokens: DEFAULT_THEME_TOKENS,
};

const VALID_GROUPS = new Set<NavGroupId>(NAV_GROUP_IDS);

/**
 * Total, idempotent normalizer for `LayoutConfig`:
 * - Every known group appears exactly once.
 * - Every known route appears exactly once with a valid `groupId`.
 * - Locked admin routes (`layout`) can never be hidden globally or in infra/admin presets.
 */
export function normalizeLayoutConfig(
  input: Partial<Omit<LayoutConfig, "navItems">> & {
    navItems?: Array<{ id: NavItemId; groupId?: NavGroupId; visible: boolean }>;
  },
): LayoutConfig {
  // Groups
  const seenGroups = new Set<NavGroupId>();
  const normalizedGroups: NavGroupConfig[] = [];
  for (const g of input.groups ?? []) {
    if (!VALID_GROUPS.has(g.id) || seenGroups.has(g.id)) continue;
    seenGroups.add(g.id);
    normalizedGroups.push({ id: g.id, collapsed: Boolean(g.collapsed) });
  }
  for (const g of NAV_GROUPS) {
    if (!seenGroups.has(g.id)) {
      normalizedGroups.push({ id: g.id, collapsed: g.defaultCollapsed });
    }
  }

  // Nav Items
  const seenItems = new Set<NavItemId>();
  const normalizedItems: NavItemConfig[] = [];
  for (const item of input.navItems ?? []) {
    const meta = NAV_REGISTRY_MAP.get(item.id);
    if (!meta || seenItems.has(item.id)) continue;
    seenItems.add(item.id);
    const groupId =
      item.groupId && VALID_GROUPS.has(item.groupId)
        ? item.groupId
        : meta.defaultGroup;
    normalizedItems.push({
      id: item.id,
      groupId,
      visible: LOCKED_VISIBLE_NAV_ITEMS.has(item.id)
        ? true
        : Boolean(item.visible),
    });
  }
  for (const meta of NAV_REGISTRY) {
    if (!seenItems.has(meta.id)) {
      normalizedItems.push({
        id: meta.id,
        groupId: meta.defaultGroup,
        visible: true,
      });
    }
  }

  // Role hidden presets
  const defaultHidden = buildDefaultRoleHiddenItems();
  const normalizedRoleHidden: RoleHiddenMap = {
    viewer: [],
    product: [],
    infra: [],
    admin: [],
  };
  for (const role of ROLE_KEYS) {
    const source = input.roleHiddenItems?.[role] ?? defaultHidden[role];
    const unique = Array.from(
      new Set(
        source.filter((id) => {
          if (!NAV_REGISTRY_MAP.has(id)) return false;
          // Admin & infra can never lock themselves out of layout management
          if (
            (role === "admin" || role === "infra") &&
            LOCKED_VISIBLE_NAV_ITEMS.has(id)
          ) {
            return false;
          }
          return true;
        }),
      ),
    );
    normalizedRoleHidden[role] = unique;
  }

  const shellMode: ShellMode = SHELL_MODES.includes(input.shellMode as ShellMode)
    ? (input.shellMode as ShellMode)
    : "sidebar-left";

  return {
    shellMode,
    sidebarWidth: input.sidebarWidth === "wide" ? "wide" : "normal",
    navDensity: input.navDensity === "compact" ? "compact" : "comfortable",
    showBrandTitle:
      input.showBrandTitle !== undefined ? Boolean(input.showBrandTitle) : true,
    showThemeToggle:
      input.showThemeToggle !== undefined
        ? Boolean(input.showThemeToggle)
        : true,
    showLanguageToggle:
      input.showLanguageToggle !== undefined
        ? Boolean(input.showLanguageToggle)
        : true,
    showWorkspaceStatus:
      input.showWorkspaceStatus !== undefined
        ? Boolean(input.showWorkspaceStatus)
        : true,
    enableCommandPalette:
      input.enableCommandPalette !== undefined
        ? Boolean(input.enableCommandPalette)
        : true,
    groups: normalizedGroups,
    navItems: normalizedItems,
    roleHiddenItems: normalizedRoleHidden,
    styleId: normalizeStyleId(input.styleId),
    themeTokens: normalizeThemeTokens(
      input.themeTokens as
        | { light?: Record<string, unknown>; dark?: Record<string, unknown> }
        | undefined,
    ),
  };
}
