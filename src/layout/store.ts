import path from "node:path";
import {
  createVersionedJsonStore,
  VersionConflictError,
} from "@/lib/versioned-json-store";
import {
  DEFAULT_LAYOUT_CONFIG,
  layoutConfigFileSchema,
  normalizeLayoutConfig,
  type LayoutConfig,
  type LayoutConfigFile,
} from "./config";

export { VersionConflictError as LayoutVersionConflictError };

const store = createVersionedJsonStore<LayoutConfigFile>({
  storeName: "layout/store",
  resolvePath: () =>
    path.resolve(
      /*turbopackIgnore: true*/ process.cwd(),
      process.env.NURA_LAYOUT_CONFIG_PATH ?? "data/layout-config.json",
    ),
  schema: layoutConfigFileSchema,
  createEmpty: () => ({
    version: 1,
    updatedAt: null,
    config: DEFAULT_LAYOUT_CONFIG,
  }),
  normalize: (parsed) => ({
    version: parsed.version,
    updatedAt: parsed.updatedAt,
    config: normalizeLayoutConfig(parsed.config),
  }),
});

export function loadLayoutConfig(): LayoutConfigFile {
  return store.load();
}

export function saveLayoutConfig(
  config: LayoutConfig,
  expectedVersion?: number,
): LayoutConfigFile {
  return store.mutate(
    () => ({ config: normalizeLayoutConfig(config) }),
    expectedVersion,
  );
}

export function resetLayoutConfig(expectedVersion?: number): LayoutConfigFile {
  return saveLayoutConfig(DEFAULT_LAYOUT_CONFIG, expectedVersion);
}
