import type { McpPlatform, McpPlatformTemplate } from "@/mastra/mcp/catalog";

export type McpToolRisk = "read" | "write" | "delete";

export type McpHealthStatus = "healthy" | "degraded" | "unhealthy" | "unknown";

export type McpToolPolicy = {
  enabled?: boolean;
  requireApproval?: boolean;
};

export type McpServerHealth = {
  status: McpHealthStatus;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  totalCalls: number;
  errorCalls: number;
  errorRate: number;
  lastCheckedAt: string | null;
  lastError: string | null;
};

export type McpServerSummary = {
  id: string;
  label: string;
  platform: McpPlatform;
  transport: "http" | "stdio";
  enabled: boolean;
  description?: string;
  missingEnvVars: string[];
  toolPolicies: Record<string, McpToolPolicy>;
  health: McpServerHealth;
  url?: string;
  command?: string;
  args?: string[];
  headerKeys?: string[];
  envKeys?: string[];
};

export type McpDiscoveredTool = {
  namespacedName: string;
  serverId: string;
  toolName: string;
  description: string;
  risk: McpToolRisk;
  enabled: boolean;
  requireApproval: boolean;
};

export type ProbeInfo = {
  activeIds: string[];
  toolNames: string[];
  tools: McpDiscoveredTool[];
  skipped: Array<{ id: string; reason: string }>;
  errors: Record<string, string>;
};

export type { McpPlatform, McpPlatformTemplate };

export const ALL_MCP_PLATFORMS: readonly McpPlatform[] = [
  "mattermost",
  "gitlab",
  "github",
  "notion",
  "slack",
  "linear",
  "jira",
  "postgres",
  "custom",
];
