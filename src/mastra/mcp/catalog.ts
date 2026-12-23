export type McpPlatform =
  | "mattermost"
  | "gitlab"
  | "github"
  | "notion"
  | "slack"
  | "linear"
  | "jira"
  | "postgres"
  | "custom";

export interface McpTemplateEnvField {
  key: string;
  label: string;
  placeholder: string;
  secret: boolean;
  required: boolean;
  /** Whether this value belongs inside `headers` (for HTTP) vs `env` (for STDIO). */
  target: "header" | "env" | "url";
  headerName?: string;
  headerPrefix?: string;
}

export interface McpPlatformTemplate {
  templateId: string;
  platform: McpPlatform;
  label: string;
  shortDesc: string;
  defaultServerId: string;
  transport: "http" | "stdio";
  defaultUrl?: string;
  /**
   * `defaultUrl` is the platform vendor's real endpoint, so non-admins may send
   * this template's env fields there. Never set it on an example domain.
   */
  vendorHosted?: boolean;
  defaultCommand?: string;
  defaultArgs?: string[];
  envFields: McpTemplateEnvField[];
  docsUrl: string;
}

/**
 * Static setup templates for popular MCP platforms.
 * These are strictly blueprints for the "Add Connection" catalog — they are
 * NEVER loaded into `loadMcpRegistryConfig()` or shown as active connections.
 */
export const MCP_PLATFORM_CATALOG: readonly McpPlatformTemplate[] = [
  {
    templateId: "mattermost-bot",
    platform: "mattermost",
    label: "Mattermost (Bot Token)",
    shortDesc: "Kết nối thẳng URL Mattermost (:8065) + Bot Access Token qua bridge nội bộ.",
    defaultServerId: "mattermost_bot",
    transport: "stdio",
    defaultCommand: "npx",
    defaultArgs: ["tsx", "src/mastra/mcp/bridges/mattermost-stdio.ts"],
    envFields: [
      {
        key: "MATTERMOST_URL",
        label: "Mattermost URL",
        placeholder: "https://mattermost.example.com:8065",
        secret: false,
        required: true,
        target: "env",
      },
      {
        key: "MATTERMOST_BOT_TOKEN",
        label: "Bot Access Token",
        placeholder: "${MATTERMOST_BOT_TOKEN}",
        secret: true,
        required: true,
        target: "env",
      },
    ],
    docsUrl: "https://developers.mattermost.com/integrate/reference/bot-accounts/",
  },
  {
    templateId: "mattermost-http",
    platform: "mattermost",
    label: "Mattermost",
    shortDesc: "Channels, threads, incident digests & pinned specs (HTTP MCP).",
    defaultServerId: "mattermost_prod",
    transport: "http",
    defaultUrl: "https://your-mattermost-mcp.company.com/mcp",
    envFields: [
      {
        key: "MATTERMOST_MCP_TOKEN",
        label: "Access Token",
        placeholder: "${MATTERMOST_MCP_TOKEN}",
        secret: true,
        required: true,
        target: "header",
        headerName: "Authorization",
        headerPrefix: "Bearer ",
      },
    ],
    docsUrl: "https://developers.mattermost.com/",
  },
  {
    templateId: "gitlab-http",
    platform: "gitlab",
    label: "GitLab (HTTP)",
    shortDesc: "Repositories, merge requests, issues & CI pipelines via HTTP MCP.",
    defaultServerId: "gitlab_prod",
    transport: "http",
    defaultUrl: "https://your-gitlab-mcp.company.com/mcp",
    envFields: [
      {
        key: "GITLAB_MCP_TOKEN",
        label: "Personal Access Token",
        placeholder: "${GITLAB_MCP_TOKEN}",
        secret: true,
        required: true,
        target: "header",
        headerName: "Authorization",
        headerPrefix: "Bearer ",
      },
    ],
    docsUrl: "https://docs.gitlab.com/ee/api/rest/",
  },
  {
    templateId: "gitlab-stdio",
    platform: "gitlab",
    label: "GitLab (STDIO)",
    shortDesc: "Local official `@modelcontextprotocol/server-gitlab` process.",
    defaultServerId: "gitlab_local",
    transport: "stdio",
    defaultCommand: "npx",
    defaultArgs: ["-y", "@modelcontextprotocol/server-gitlab"],
    envFields: [
      {
        key: "GITLAB_API_URL",
        label: "GitLab API URL",
        placeholder: "${GITLAB_API_URL}",
        secret: false,
        required: true,
        target: "env",
      },
      {
        key: "GITLAB_PERSONAL_ACCESS_TOKEN",
        label: "Personal Access Token",
        placeholder: "${GITLAB_PERSONAL_ACCESS_TOKEN}",
        secret: true,
        required: true,
        target: "env",
      },
    ],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    templateId: "github-stdio",
    platform: "github",
    label: "GitHub",
    shortDesc: "PR reviews, issues, commits & code search via MCP.",
    defaultServerId: "github_main",
    transport: "stdio",
    defaultCommand: "npx",
    defaultArgs: ["-y", "@modelcontextprotocol/server-github"],
    envFields: [
      {
        key: "GITHUB_PERSONAL_ACCESS_TOKEN",
        label: "GitHub PAT",
        placeholder: "${GITHUB_PERSONAL_ACCESS_TOKEN}",
        secret: true,
        required: true,
        target: "env",
      },
    ],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    templateId: "notion-http",
    platform: "notion",
    label: "Notion",
    shortDesc: "Search pages, specs, meeting notes & databases (HTTP MCP).",
    defaultServerId: "notion_workspace",
    transport: "http",
    defaultUrl: "https://mcp.notion.com/mcp",
    vendorHosted: true,
    envFields: [
      {
        key: "NOTION_API_KEY",
        label: "Integration Token",
        placeholder: "${NOTION_API_KEY}",
        secret: true,
        required: true,
        target: "header",
        headerName: "Authorization",
        headerPrefix: "Bearer ",
      },
    ],
    docsUrl: "https://developers.notion.com/",
  },
  {
    templateId: "slack-stdio",
    platform: "slack",
    label: "Slack",
    shortDesc: "Read channels, summarize threads & search workspace messages.",
    defaultServerId: "slack_workspace",
    transport: "stdio",
    defaultCommand: "npx",
    defaultArgs: ["-y", "@modelcontextprotocol/server-slack"],
    envFields: [
      {
        key: "SLACK_BOT_TOKEN",
        label: "Bot User OAuth Token",
        placeholder: "${SLACK_BOT_TOKEN}",
        secret: true,
        required: true,
        target: "env",
      },
      {
        key: "SLACK_TEAM_ID",
        label: "Slack Team ID",
        placeholder: "${SLACK_TEAM_ID}",
        secret: false,
        required: true,
        target: "env",
      },
    ],
    docsUrl: "https://api.slack.com/apps",
  },
  {
    templateId: "linear-http",
    platform: "linear",
    label: "Linear",
    shortDesc: "Issues, sprints, roadmaps & cycle status (HTTP MCP).",
    defaultServerId: "linear_team",
    transport: "http",
    defaultUrl: "https://mcp.linear.app/mcp",
    vendorHosted: true,
    envFields: [
      {
        key: "LINEAR_API_KEY",
        label: "Linear API Key",
        placeholder: "${LINEAR_API_KEY}",
        secret: true,
        required: true,
        target: "header",
        headerName: "Authorization",
        headerPrefix: "Bearer ",
      },
    ],
    docsUrl: "https://developers.linear.app/docs/",
  },
  {
    templateId: "jira-http",
    platform: "jira",
    label: "Jira",
    shortDesc: "Issues, boards, release tickets & comments (HTTP MCP).",
    defaultServerId: "jira_cloud",
    transport: "http",
    defaultUrl: "https://your-jira-mcp.company.com/mcp",
    envFields: [
      {
        key: "JIRA_API_TOKEN",
        label: "Jira API Token",
        placeholder: "${JIRA_API_TOKEN}",
        secret: true,
        required: true,
        target: "header",
        headerName: "Authorization",
        headerPrefix: "Bearer ",
      },
    ],
    docsUrl: "https://developer.atlassian.com/cloud/jira/platform/",
  },
  {
    templateId: "postgres-stdio",
    platform: "postgres",
    label: "PostgreSQL",
    shortDesc: "Read-only schema inspection & safe SQL queries via STDIO MCP.",
    defaultServerId: "postgres_readonly",
    transport: "stdio",
    defaultCommand: "npx",
    defaultArgs: ["-y", "@modelcontextprotocol/server-postgres"],
    envFields: [
      {
        key: "POSTGRES_CONNECTION_STRING",
        label: "Connection String",
        placeholder: "${POSTGRES_CONNECTION_STRING}",
        secret: true,
        required: true,
        target: "env",
      },
    ],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    templateId: "custom-http",
    platform: "custom",
    label: "Custom MCP",
    shortDesc: "Connect any internal Streamable HTTP or STDIO MCP server.",
    defaultServerId: "custom_server",
    transport: "http",
    defaultUrl: "https://mcp.example.internal/mcp",
    envFields: [],
    docsUrl: "https://modelcontextprotocol.io/",
  },
];

export function listMcpPlatformCatalog(): readonly McpPlatformTemplate[] {
  return MCP_PLATFORM_CATALOG;
}
