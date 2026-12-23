/**
 * Multi-connection, fault-isolated Channel Supervisor.
 *
 * Starts/stops any number of `ChannelAdapter` instances across platforms in
 * parallel. A failure in one connection NEVER brings down or blocks the others.
 */
import { scrubMattermostText } from "@/mastra/integrations/mattermost-shared";
import type { ChannelDispatcher } from "./dispatcher";
import type {
  ChannelAdapter,
  ChannelConnectionStatus,
  ChannelHealth,
} from "./types";

interface AdapterStats {
  status: ChannelConnectionStatus;
  lastError: string | null;
  lastEventAt: string | null;
  processedCount: number;
  duplicateCount: number;
  rateLimitedCount: number;
}

export class ChannelSupervisor {
  private readonly adapters = new Map<string, ChannelAdapter>();
  private readonly stats = new Map<string, AdapterStats>();
  private readonly dispatcher: ChannelDispatcher;
  private readonly logger: {
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
  };

  constructor(options: {
    dispatcher: ChannelDispatcher;
    adapters?: ChannelAdapter[];
    logger?: {
      info: (msg: string) => void;
      warn: (msg: string) => void;
      error: (msg: string) => void;
    };
  }) {
    this.dispatcher = options.dispatcher;
    this.logger = options.logger ?? {
      info: (msg) => process.stdout.write(`${msg}\n`),
      warn: (msg) => process.stderr.write(`${msg}\n`),
      error: (msg) => process.stderr.write(`${msg}\n`),
    };
    for (const adapter of options.adapters ?? []) {
      this.addAdapter(adapter);
    }
  }

  addAdapter(adapter: ChannelAdapter): void {
    if (this.adapters.has(adapter.connectionId)) {
      throw new Error(`Duplicate channel connectionId: "${adapter.connectionId}"`);
    }
    this.adapters.set(adapter.connectionId, adapter);
    this.stats.set(adapter.connectionId, {
      status: "idle",
      lastError: null,
      lastEventAt: null,
      processedCount: 0,
      duplicateCount: 0,
      rateLimitedCount: 0,
    });
  }

  get size(): number {
    return this.adapters.size;
  }

  getAdapter(connectionId: string): ChannelAdapter | undefined {
    return this.adapters.get(connectionId);
  }

  /**
   * Starts every registered adapter independently.
   * Fault-isolated: if one adapter fails to start, others keep running.
   */
  async startAll(): Promise<{ started: string[]; failed: Array<{ connectionId: string; error: string }> }> {
    const started: string[] = [];
    const failed: Array<{ connectionId: string; error: string }> = [];

    const tasks = Array.from(this.adapters.entries()).map(
      async ([connectionId, adapter]) => {
        const st = this.stats.get(connectionId)!;
        st.status = "starting";
        try {
          await adapter.start({
            onEvent: async (event) => {
              st.lastEventAt = event.receivedAt ?? new Date().toISOString();
              try {
                const outcome = await this.dispatcher.dispatch(event, adapter);
                if (outcome.status === "duplicate") {
                  st.duplicateCount += 1;
                } else if (outcome.status === "rate_limited") {
                  st.rateLimitedCount += 1;
                } else {
                  st.processedCount += 1;
                }
              } catch (err) {
                const safeErr = scrubMattermostText(
                  err instanceof Error ? err.message : String(err),
                );
                st.lastError = safeErr;
                this.logger.error(
                  `[channel-supervisor] Dispatch error on ${connectionId}: ${safeErr}`,
                );
              }
            },
            onError: (_id, err) => {
              const safeErr = scrubMattermostText(
                err instanceof Error ? err.message : String(err),
              );
              st.status = "degraded";
              st.lastError = safeErr;
              this.logger.warn(
                `[channel-supervisor] Adapter error on ${connectionId}: ${safeErr}`,
              );
            },
          });
          st.status = "healthy";
          st.lastError = null;
          started.push(connectionId);
          this.logger.info(
            `[channel-supervisor] Started ${adapter.platform}:${connectionId}`,
          );
        } catch (err) {
          const safeErr = scrubMattermostText(
            err instanceof Error ? err.message : String(err),
          );
          st.status = "error";
          st.lastError = safeErr;
          failed.push({ connectionId, error: safeErr });
          this.logger.error(
            `[channel-supervisor] Failed to start ${adapter.platform}:${connectionId}: ${safeErr}`,
          );
        }
      },
    );

    await Promise.allSettled(tasks);
    return { started, failed };
  }

  async stopAll(): Promise<void> {
    const tasks = Array.from(this.adapters.entries()).map(
      async ([connectionId, adapter]) => {
        const st = this.stats.get(connectionId);
        try {
          await adapter.stop();
        } catch (err) {
          const safeErr = scrubMattermostText(
            err instanceof Error ? err.message : String(err),
          );
          this.logger.warn(
            `[channel-supervisor] Error stopping ${connectionId}: ${safeErr}`,
          );
        } finally {
          if (st) {
            st.status = "stopped";
          }
        }
      },
    );
    await Promise.allSettled(tasks);
    this.logger.info("[channel-supervisor] All channel adapters stopped.");
  }

  getHealthSummary(): ChannelHealth[] {
    return Array.from(this.adapters.entries()).map(([connectionId, adapter]) => {
      const base = adapter.health();
      const st = this.stats.get(connectionId);
      if (!st) return base;
      return {
        ...base,
        status: st.status === "idle" ? base.status : st.status,
        lastError: st.lastError ?? base.lastError,
        lastEventAt: st.lastEventAt ?? base.lastEventAt,
        processedCount: st.processedCount + base.processedCount,
        duplicateCount: st.duplicateCount + base.duplicateCount,
        rateLimitedCount: st.rateLimitedCount + base.rateLimitedCount,
      };
    });
  }
}
