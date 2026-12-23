/**
 * Multi-connection Channel Registry & Adapter Factory map.
 *
 * Loads connection definitions from JSON config (`CHANNEL_CONNECTIONS_CONFIG_PATH`,
 * default `data/channels.config.json`). Secrets are NEVER stored in config; only
 * environment variable names (`urlEnv`, `tokenEnv`, `webhookTokenEnv`).
 *
 * When the config file is absent, synthesizes a single legacy connection from
 * `MATTERMOST_URL` + `MATTERMOST_BOT_TOKEN` for backwards compatibility.
 * When the config file exists but is malformed, logs a clear warning and returns
 * an explicit error state instead of silently claiming `source: "file"`.
 */
import fs from "node:fs";
import path from "node:path";
import {
  ChannelRegistryFileSchema,
  type ChannelAdapter,
  type ChannelConnectionConfig,
  type ChannelPlatform,
} from "./types";

export const DEFAULT_CHANNELS_CONFIG_PATH = "data/channels.config.json";

export type ChannelAdapterFactory = (
  config: ChannelConnectionConfig,
  env?: Record<string, string | undefined>,
) => ChannelAdapter;

export interface LoadedChannelRegistry {
  connections: ChannelConnectionConfig[];
  source: "file" | "legacy_env" | "empty" | "malformed";
  warnings: string[];
}

const adapterFactories = new Map<ChannelPlatform, ChannelAdapterFactory>();

export function registerChannelAdapterFactory(
  platform: ChannelPlatform,
  factory: ChannelAdapterFactory,
): void {
  adapterFactories.set(platform, factory);
}

export function getChannelAdapterFactory(
  platform: ChannelPlatform,
): ChannelAdapterFactory | undefined {
  return adapterFactories.get(platform);
}

export function clearChannelAdapterFactories(): void {
  adapterFactories.clear();
}

export function loadChannelRegistryConfig(options?: {
  configPath?: string;
  env?: Record<string, string | undefined>;
}): LoadedChannelRegistry {
  const env = options?.env ?? process.env;
  const warnings: string[] = [];
  const filePath = path.resolve(
    /*turbopackIgnore: true*/ process.cwd(),
    options?.configPath ??
      env.CHANNEL_CONNECTIONS_CONFIG_PATH ??
      DEFAULT_CHANNELS_CONFIG_PATH,
  );

  if (fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsedJson = JSON.parse(raw) as unknown;
      const parsed = ChannelRegistryFileSchema.safeParse(parsedJson);
      if (!parsed.success) {
        warnings.push(
          `Invalid channel registry config at ${filePath}: ${parsed.error.issues
            .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
            .join("; ")}`,
        );
        return { connections: [], source: "malformed", warnings };
      }

      const seenIds = new Set<string>();
      const valid: ChannelConnectionConfig[] = [];
      for (const conn of parsed.data.connections) {
        if (seenIds.has(conn.id)) {
          warnings.push(`Duplicate connection id "${conn.id}" skipped.`);
          continue;
        }
        seenIds.add(conn.id);
        valid.push(conn);
      }

      return { connections: valid, source: "file", warnings };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Failed to read channel registry config at ${filePath}: ${msg}`);
      return { connections: [], source: "malformed", warnings };
    }
  }

  // Backwards-compatible legacy single-instance Mattermost env fallback
  const hasLegacyMm = Boolean(
    (env.MATTERMOST_URL ?? "").trim() &&
      ((env.MATTERMOST_BOT_TOKEN ?? env.MATTERMOST_TOKEN ?? "").trim()),
  );
  if (hasLegacyMm) {
    return {
      source: "legacy_env",
      warnings,
      connections: [
        {
          id: "mattermost_default",
          platform: "mattermost",
          enabled: true,
          mode: "websocket",
          urlEnv: "MATTERMOST_URL",
          tokenEnv: "MATTERMOST_BOT_TOKEN",
          webhookTokenEnv: "MATTERMOST_WEBHOOK_TOKENS",
          defaultRole: "viewer",
        },
      ],
    };
  }

  return { connections: [], source: "empty", warnings };
}

/**
 * Instantiates adapters for all enabled connections that have a registered factory.
 * Returns both instantiated adapters and per-connection skip/error warnings.
 */
export function buildAdaptersFromRegistry(
  connections: ChannelConnectionConfig[],
  options?: {
    env?: Record<string, string | undefined>;
    factories?: Map<ChannelPlatform, ChannelAdapterFactory>;
  },
): {
  adapters: ChannelAdapter[];
  errors: Array<{ connectionId: string; error: string }>;
} {
  const env = options?.env ?? process.env;
  const factories = options?.factories ?? adapterFactories;
  const adapters: ChannelAdapter[] = [];
  const errors: Array<{ connectionId: string; error: string }> = [];

  for (const conn of connections) {
    if (!conn.enabled) continue;
    const factory = factories.get(conn.platform);
    if (!factory) {
      errors.push({
        connectionId: conn.id,
        error: `No adapter factory registered for platform "${conn.platform}"`,
      });
      continue;
    }
    try {
      adapters.push(factory(conn, env));
    } catch (err) {
      errors.push({
        connectionId: conn.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { adapters, errors };
}
