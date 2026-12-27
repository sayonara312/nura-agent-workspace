import type { AgentRole } from "@/mastra/auth/scopes";

export const NAV_GROUP_IDS = [
  "core",
  "operations",
  "governance",
  "system",
] as const;

export type NavGroupId = (typeof NAV_GROUP_IDS)[number];

export const NAV_ITEM_IDS = [
  "chat",
  "autopilot",
  "agents",
  "connections",
  "schedules",
  "models",
  "permissions",
  "governance",
  "readiness",
  "lessons",
  "languages",
  "layout",
  "database",
] as const;

export type NavItemId = (typeof NAV_ITEM_IDS)[number];

export type NavIconName =
  | "message-square"
  | "sparkles"
  | "bot"
  | "plug"
  | "calendar-clock"
  | "cpu"
  | "shield"
  | "file-check"
  | "activity"
  | "book-open"
  | "languages"
  | "layout-grid"
  | "database";

export interface NavRegistryEntry {
  id: NavItemId;
  href: string;
  icon: NavIconName;
  defaultGroup: NavGroupId;
  lockedVisible?: boolean;
  /** Roles that see this item enabled by default in role presets. */
  defaultRoles: readonly AgentRole[];
}

export interface NavGroupMeta {
  id: NavGroupId;
  defaultCollapsed: boolean;
}

export const NAV_GROUPS: readonly NavGroupMeta[] = [
  { id: "core", defaultCollapsed: false },
  { id: "operations", defaultCollapsed: false },
  { id: "governance", defaultCollapsed: false },
  { id: "system", defaultCollapsed: false },
];

/**
 * Single source of truth for all static workspace page routes.
 * Adding a new static page under `src/app/<route>/page.tsx` without registering
 * it here fails `npm run test:layout`.
 */
export const NAV_REGISTRY: readonly NavRegistryEntry[] = [
  {
    id: "chat",
    href: "/",
    icon: "message-square",
    defaultGroup: "core",
    defaultRoles: ["viewer", "product", "infra", "admin"],
  },
  {
    id: "autopilot",
    href: "/autopilot",
    icon: "sparkles",
    defaultGroup: "core",
    defaultRoles: ["infra", "admin"],
  },
  {
    id: "agents",
    href: "/agents",
    icon: "bot",
    defaultGroup: "core",
    defaultRoles: ["viewer", "product", "infra", "admin"],
  },
  {
    id: "lessons",
    href: "/lessons",
    icon: "book-open",
    defaultGroup: "core",
    defaultRoles: ["product", "infra", "admin"],
  },
  {
    id: "connections",
    href: "/connections",
    icon: "plug",
    defaultGroup: "operations",
    defaultRoles: ["product", "infra", "admin"],
  },
  {
    id: "schedules",
    href: "/schedules",
    icon: "calendar-clock",
    defaultGroup: "operations",
    defaultRoles: ["infra", "admin"],
  },
  {
    id: "models",
    href: "/models",
    icon: "cpu",
    defaultGroup: "operations",
    defaultRoles: ["infra", "admin"],
  },
  {
    id: "permissions",
    href: "/permissions",
    icon: "shield",
    defaultGroup: "governance",
    defaultRoles: ["infra", "admin"],
  },
  {
    id: "governance",
    href: "/governance",
    icon: "file-check",
    defaultGroup: "governance",
    defaultRoles: ["infra", "admin"],
  },
  {
    id: "readiness",
    href: "/readiness",
    icon: "activity",
    defaultGroup: "governance",
    defaultRoles: ["viewer", "product", "infra", "admin"],
  },
  {
    id: "languages",
    href: "/languages",
    icon: "languages",
    defaultGroup: "system",
    defaultRoles: ["infra", "admin"],
  },
  {
    id: "layout",
    href: "/layout-settings",
    icon: "layout-grid",
    defaultGroup: "system",
    lockedVisible: true,
    defaultRoles: ["infra", "admin"],
  },
  {
    id: "database",
    href: "/database",
    icon: "database",
    defaultGroup: "system",
    defaultRoles: ["infra", "admin"],
  },
];

export const NAV_REGISTRY_MAP: ReadonlyMap<NavItemId, NavRegistryEntry> =
  new Map(NAV_REGISTRY.map((entry) => [entry.id, entry]));

export const LOCKED_VISIBLE_NAV_ITEMS: ReadonlySet<NavItemId> = new Set(
  NAV_REGISTRY.filter((entry) => entry.lockedVisible).map((entry) => entry.id),
);

export const NAV_ITEM_HREFS: Record<NavItemId, string> = NAV_REGISTRY.reduce(
  (acc, entry) => {
    acc[entry.id] = entry.href;
    return acc;
  },
  {} as Record<NavItemId, string>,
);

/** Dynamic detail routes intentionally excluded from sidebar navigation. */
export const NON_NAV_DYNAMIC_ROUTES: readonly string[] = ["/runs/[id]"];
