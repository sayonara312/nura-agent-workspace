/**
 * Standalone multi-platform, multi-connection Channel Worker.
 *
 * Loads all enabled connections from `CHANNEL_CONNECTIONS_CONFIG_PATH`
 * (default `data/channels.config.json`) or falls back to legacy single-instance
 * `MATTERMOST_URL`/`MATTERMOST_BOT_TOKEN`, registers platform adapter factories,
 * and starts them under `ChannelSupervisor` with per-connection fault isolation.
 *
 * Run via: `npm run worker:channels`
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MattermostChannelAdapter } from "@/mastra/channels/adapters/mattermost-adapter";
import { TelegramChannelAdapter } from "@/mastra/channels/adapters/telegram-adapter";
import { ChannelDispatcher } from "@/mastra/channels/dispatcher";
import { deliverRunResult } from "@/mastra/channels/run-follow-up";
import {
  buildAdaptersFromRegistry,
  loadChannelRegistryConfig,
  registerChannelAdapterFactory,
} from "@/mastra/channels/registry";
import { SqliteChannelEventStore } from "@/mastra/channels/sqlite-event-store";
import { ChannelSupervisor } from "@/mastra/channels/supervisor";
import { scrubMattermostText } from "@/mastra/channels/adapters/mattermost-shared";

function registerBuiltInAdapters(): void {
  registerChannelAdapterFactory("mattermost", (config, env) => {
    return new MattermostChannelAdapter({
      connectionId: config.id,
      config,
      env,
    });
  });
  registerChannelAdapterFactory("telegram", (config, env) => {
    return new TelegramChannelAdapter({
      connectionId: config.id,
      config,
      env,
    });
  });
}

async function main(): Promise<void> {
  registerBuiltInAdapters();

  const registry = loadChannelRegistryConfig();
  for (const w of registry.warnings) {
    process.stderr.write(`[channel-worker] Warning: ${w}\n`);
  }

  if (registry.source === "malformed") {
    throw new Error("Channel registry config file is malformed (fail-closed).");
  }

  const enabledCount = registry.connections.filter((c) => c.enabled).length;
  if (enabledCount === 0) {
    throw new Error(
      "No enabled channel connections configured. Provide data/channels.config.json (or CHANNEL_CONNECTIONS_CONFIG_PATH) or set MATTERMOST_URL and MATTERMOST_BOT_TOKEN.",
    );
  }

  const { adapters, errors } = buildAdaptersFromRegistry(registry.connections);
  for (const err of errors) {
    process.stderr.write(
      `[channel-worker] Connection "${err.connectionId}" skipped: ${scrubMattermostText(err.error)}\n`,
    );
  }

  if (adapters.length === 0) {
    throw new Error(
      "Zero channel adapters could be initialized from the configured connections (fail-closed).",
    );
  }

  const eventStore = new SqliteChannelEventStore();
  const dispatcher = new ChannelDispatcher({
    eventStore,
    useLlmRouter: true,
    deliverResult: deliverRunResult,
  });
  const supervisor = new ChannelSupervisor({ dispatcher, adapters });

  const shutdown = (signal: string) => {
    process.stdout.write(`[channel-worker] Received ${signal}, shutting down...\n`);
    void supervisor.stopAll().finally(() => {
      eventStore.close();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  const result = await supervisor.startAll();
  process.stdout.write(
    `[channel-worker] Started=${result.started.length}, Failed=${result.failed.length}\n`,
  );

  if (result.started.length === 0) {
    throw new Error("All configured channel connections failed to start.");
  }
}

const isDirectEntry = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
})();

if (isDirectEntry) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[channel-worker] Startup blocked: ${scrubMattermostText(msg)}\n`);
    process.exit(1);
  });
}
