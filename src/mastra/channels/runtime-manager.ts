/**
 * In-process Mattermost listener runtime manager backed by `ChannelSupervisor`
 * (same execution path as `npm run worker:channels`).
 */
import { MattermostChannelAdapter } from "./adapters/mattermost-adapter";
import { ChannelDispatcher } from "./dispatcher";
import { loadChannelRegistryConfig } from "./registry";
import { deliverRunResult } from "./run-follow-up";
import { SqliteChannelEventStore } from "./sqlite-event-store";
import { ChannelSupervisor } from "./supervisor";
import type { ChannelConnectionConfig, ChannelConnectionStatus } from "./types";

export interface ChannelListenerSnapshot {
  connectionId: string;
  platform: "mattermost";
  status: ChannelConnectionStatus;
  running: boolean;
  botUsername: string | null;
  agentId: string | null;
  replyMode: "direct_agent" | "deep_research";
  reconnectAttempts: number;
  lastEventAt: string | null;
  lastError: string | null;
  startedAt: string | null;
}

interface ManagedListener {
  config: ChannelConnectionConfig;
  adapter: MattermostChannelAdapter;
  supervisor: ChannelSupervisor;
  eventStore: SqliteChannelEventStore;
  startedAt: string;
}

const GLOBAL_KEY = "__nura_channel_listeners__";

function getStore(): Map<string, ManagedListener> {
  const g = globalThis as unknown as Record<
    string,
    Map<string, ManagedListener> | undefined
  >;
  return (g[GLOBAL_KEY] ??= new Map<string, ManagedListener>());
}

function toSnapshot(
  conn: ChannelConnectionConfig,
  live?: ManagedListener,
): ChannelListenerSnapshot {
  if (!live) {
    return {
      connectionId: conn.id,
      platform: "mattermost",
      status: "stopped",
      running: false,
      botUsername: null,
      agentId: conn.agentId ?? null,
      replyMode: conn.replyMode ?? "deep_research",
      reconnectAttempts: 0,
      lastEventAt: null,
      lastError: null,
      startedAt: null,
    };
  }
  const health = live.supervisor.getHealthSummary()[0];
  const status = health?.status ?? "stopped";
  return {
    connectionId: conn.id,
    platform: "mattermost",
    status,
    running: status !== "stopped" && status !== "error",
    botUsername: live.adapter.botProfile?.username ?? null,
    agentId: live.config.agentId ?? conn.agentId ?? null,
    replyMode: live.config.replyMode ?? conn.replyMode ?? "deep_research",
    reconnectAttempts: health?.reconnectAttempts ?? 0,
    lastEventAt: health?.lastEventAt ?? null,
    lastError: health?.lastError ?? null,
    startedAt: live.startedAt,
  };
}

export function getListenerSnapshots(): ChannelListenerSnapshot[] {
  const active = getStore();
  return loadChannelRegistryConfig()
    .connections.filter((c) => c.platform === "mattermost")
    .map((conn) => toSnapshot(conn, active.get(conn.id)));
}

export async function startMattermostListener(
  connectionId: string,
): Promise<ChannelListenerSnapshot> {
  const registry = loadChannelRegistryConfig();
  if (registry.source === "malformed") {
    throw new Error("File cấu hình data/channels.config.json đang lỗi cú pháp.");
  }
  const conn = registry.connections.find(
    (c) => c.id === connectionId && c.platform === "mattermost",
  );
  if (!conn) {
    throw new Error(`Không tìm thấy kết nối Mattermost "${connectionId}".`);
  }
  if (!conn.enabled) {
    throw new Error(`Kết nối "${connectionId}" đang tắt. Hãy bật và lưu trước.`);
  }

  await stopMattermostListener(connectionId);

  const eventStore = new SqliteChannelEventStore();
  const dispatcher = new ChannelDispatcher({
    eventStore,
    useLlmRouter: true,
    deliverResult: deliverRunResult,
  });
  const adapter = new MattermostChannelAdapter({ connectionId: conn.id, config: conn });
  const supervisor = new ChannelSupervisor({ dispatcher, adapters: [adapter] });

  const result = await supervisor.startAll();
  if (result.failed.length > 0) {
    await supervisor.stopAll();
    eventStore.close();
    throw new Error(result.failed[0].error);
  }

  const entry: ManagedListener = {
    config: conn,
    adapter,
    supervisor,
    eventStore,
    startedAt: new Date().toISOString(),
  };
  getStore().set(conn.id, entry);
  return toSnapshot(conn, entry);
}

export async function stopMattermostListener(connectionId: string): Promise<void> {
  const store = getStore();
  const existing = store.get(connectionId);
  if (!existing) return;
  store.delete(connectionId);
  try {
    await existing.supervisor.stopAll();
  } finally {
    existing.eventStore.close();
  }
}
