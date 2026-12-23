/**
 * Minimal adapter for request/response webhooks: replies are collected (and
 * sanitized) so the caller can return them in the HTTP response. No bot token.
 */
import { sanitizeUntrustedContent } from "@/mastra/security/prompt-guard";
import type {
  ChannelAdapter,
  ChannelConnectionConfig,
  ChannelHealth,
  ChannelPlatform,
  ChannelReplyTarget,
} from "../types";

export class WebhookReplyAdapter implements ChannelAdapter {
  readonly connectionId: string;
  readonly platform: ChannelPlatform;
  readonly config: ChannelConnectionConfig;
  private readonly replies: string[] = [];

  constructor(config: ChannelConnectionConfig) {
    this.connectionId = config.id;
    this.platform = config.platform;
    this.config = config;
  }

  async start(): Promise<void> {}

  stop(): void {}

  async replyInThread(target: ChannelReplyTarget): Promise<void> {
    this.replies.push(sanitizeUntrustedContent(target.message).sanitized);
  }

  get replyText(): string {
    return this.replies.join("\n");
  }

  health(): ChannelHealth {
    return {
      connectionId: this.connectionId,
      platform: this.platform,
      status: "healthy",
      reconnectAttempts: 0,
      lastEventAt: null,
      lastError: null,
      processedCount: 0,
      duplicateCount: 0,
      rateLimitedCount: 0,
    };
  }
}
