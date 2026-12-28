import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL ?? "file:./data/nura.db";

export function getDatabaseUrl(): string {
  return databaseUrl;
}

if (databaseUrl.startsWith("file:")) {
  const rawPath = databaseUrl.replace(/^file:/, "");
  const dir = path.dirname(path.resolve(/*turbopackIgnore: true*/ process.cwd(), rawPath));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export const client = createClient({
  url: databaseUrl,
  authToken: process.env.DATABASE_AUTH_TOKEN,
});

export const db = drizzle(client, { schema });

let initPromise: Promise<void> | null = null;

/**
 * Zero-config local bootstrap: creates tables if they do not exist yet.
 * For production, prefer running `npx drizzle-kit push` or migrations in CI.
 */
export function ensureDbInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await client.execute(`PRAGMA foreign_keys = ON;`);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS research_runs (
          id TEXT PRIMARY KEY NOT NULL,
          query TEXT NOT NULL,
          mode TEXT NOT NULL,
          status TEXT NOT NULL,
          max_sub_agents INTEGER NOT NULL,
          owner_user_id TEXT,
          role TEXT NOT NULL DEFAULT 'viewer',
          visibility TEXT NOT NULL DEFAULT 'private',
          plan_json TEXT,
          critique_json TEXT,
          report_json TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      // Backfill ActorContext isolation columns on pre-existing research_runs.
      const runCols = await client.execute(`PRAGMA table_info(research_runs);`);
      const runColNames = new Set(
        runCols.rows.map((r) => String((r as Record<string, unknown>).name)),
      );
      if (!runColNames.has("owner_user_id")) {
        await client.execute(`ALTER TABLE research_runs ADD COLUMN owner_user_id TEXT;`);
      }
      if (!runColNames.has("role")) {
        await client.execute(
          `ALTER TABLE research_runs ADD COLUMN role TEXT NOT NULL DEFAULT 'viewer';`,
        );
      }
      if (!runColNames.has("visibility")) {
        await client.execute(
          `ALTER TABLE research_runs ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';`,
        );
      }
      await client.execute(`
        CREATE TABLE IF NOT EXISTS research_steps (
          id TEXT PRIMARY KEY NOT NULL,
          run_id TEXT NOT NULL,
          step_name TEXT NOT NULL,
          sub_query_id TEXT,
          status TEXT NOT NULL,
          payload_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (run_id) REFERENCES research_runs(id) ON DELETE CASCADE
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS research_citations (
          id TEXT PRIMARY KEY NOT NULL,
          run_id TEXT NOT NULL,
          citation_id TEXT NOT NULL,
          title TEXT NOT NULL,
          url TEXT NOT NULL,
          snippet TEXT NOT NULL,
          published_date TEXT,
          FOREIGN KEY (run_id) REFERENCES research_runs(id) ON DELETE CASCADE
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS agent_lessons (
          id TEXT PRIMARY KEY NOT NULL,
          domain TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          failure_pattern TEXT NOT NULL,
          lesson_rule TEXT NOT NULL,
          status TEXT NOT NULL,
          source_run_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS research_schedules (
          id TEXT PRIMARY KEY NOT NULL,
          name TEXT NOT NULL,
          query TEXT NOT NULL,
          cron_expression TEXT NOT NULL,
          time_zone TEXT NOT NULL,
          role TEXT NOT NULL,
          created_by_role TEXT NOT NULL DEFAULT 'viewer',
          max_sub_agents INTEGER NOT NULL,
          agent_id TEXT,
          params_json TEXT,
          enabled INTEGER NOT NULL,
          last_run_at TEXT,
          last_run_id TEXT,
          next_run_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      // Backfill `created_by_role` and `agent_id` on pre-existing databases.
      const scheduleCols = await client.execute(`PRAGMA table_info(research_schedules);`);
      const hasCreatedByRole = scheduleCols.rows.some(
        (r) => String((r as Record<string, unknown>).name) === "created_by_role",
      );
      if (!hasCreatedByRole) {
        await client.execute(
          `ALTER TABLE research_schedules ADD COLUMN created_by_role TEXT NOT NULL DEFAULT 'viewer';`,
        );
      }
      const hasAgentId = scheduleCols.rows.some(
        (r) => String((r as Record<string, unknown>).name) === "agent_id",
      );
      if (!hasAgentId) {
        await client.execute(
          `ALTER TABLE research_schedules ADD COLUMN agent_id TEXT;`,
        );
      }
      const hasParamsJson = scheduleCols.rows.some(
        (r) => String((r as Record<string, unknown>).name) === "params_json",
      );
      if (!hasParamsJson) {
        await client.execute(
          `ALTER TABLE research_schedules ADD COLUMN params_json TEXT;`,
        );
      }
      await client.execute(`
        CREATE TABLE IF NOT EXISTS agent_profiles (
          id TEXT PRIMARY KEY NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          role_prompt TEXT NOT NULL,
          model_role TEXT NOT NULL,
          token_budget INTEGER NOT NULL,
          allowed_mcp_servers_json TEXT NOT NULL,
          allowed_tools_json TEXT NOT NULL DEFAULT '["*"]',
          skill_ids_json TEXT NOT NULL,
          allow_dynamic_sub_agents INTEGER NOT NULL DEFAULT 1,
          max_sub_agents INTEGER NOT NULL DEFAULT 5,
          prompt_version INTEGER NOT NULL,
          enabled INTEGER NOT NULL,
          is_system INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      // Backfill capability/sub-agent policy columns on pre-existing agent_profiles.
      const agentCols = await client.execute(`PRAGMA table_info(agent_profiles);`);
      const agentColNames = new Set(
        agentCols.rows.map((r) => String((r as Record<string, unknown>).name)),
      );
      if (!agentColNames.has("allowed_tools_json")) {
        await client.execute(
          `ALTER TABLE agent_profiles ADD COLUMN allowed_tools_json TEXT NOT NULL DEFAULT '["*"]';`,
        );
      }
      if (!agentColNames.has("allow_dynamic_sub_agents")) {
        await client.execute(
          `ALTER TABLE agent_profiles ADD COLUMN allow_dynamic_sub_agents INTEGER NOT NULL DEFAULT 1;`,
        );
      }
      if (!agentColNames.has("max_sub_agents")) {
        await client.execute(
          `ALTER TABLE agent_profiles ADD COLUMN max_sub_agents INTEGER NOT NULL DEFAULT 5;`,
        );
      }
      await client.execute(`
        CREATE TABLE IF NOT EXISTS skills (
          id TEXT PRIMARY KEY NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          instructions TEXT NOT NULL,
          tags_json TEXT NOT NULL,
          version INTEGER NOT NULL,
          enabled INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS threads (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          agent_profile_id TEXT,
          role TEXT NOT NULL,
          owner_user_id TEXT,
          team_id TEXT,
          visibility TEXT NOT NULL DEFAULT 'private',
          platform TEXT NOT NULL DEFAULT 'web',
          connection_id TEXT,
          external_channel_id TEXT,
          external_thread_id TEXT,
          external_user_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      // Backfill unified cross-platform source columns on pre-existing databases.
      const threadCols = await client.execute(`PRAGMA table_info(threads);`);
      const threadColNames = new Set(
        threadCols.rows.map((r) => String((r as Record<string, unknown>).name)),
      );
      if (!threadColNames.has("platform")) {
        await client.execute(
          `ALTER TABLE threads ADD COLUMN platform TEXT NOT NULL DEFAULT 'web';`,
        );
      }
      for (const col of [
        "owner_user_id",
        "team_id",
        "connection_id",
        "external_channel_id",
        "external_thread_id",
        "external_user_id",
      ]) {
        if (!threadColNames.has(col)) {
          await client.execute(`ALTER TABLE threads ADD COLUMN ${col} TEXT;`);
        }
      }
      if (!threadColNames.has("visibility")) {
        await client.execute(
          `ALTER TABLE threads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';`,
        );
      }
      await client.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_threads_external_thread
        ON threads (connection_id, external_thread_id)
        WHERE connection_id IS NOT NULL AND external_thread_id IS NOT NULL;
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY NOT NULL,
          thread_id TEXT NOT NULL,
          sender TEXT NOT NULL,
          content TEXT NOT NULL,
          run_id TEXT,
          meta_json TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS approval_requests (
          id TEXT PRIMARY KEY NOT NULL,
          run_id TEXT,
          action_type TEXT NOT NULL,
          target_server TEXT NOT NULL,
          summary TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          requested_by_role TEXT NOT NULL,
          status TEXT NOT NULL,
          decided_by TEXT,
          decided_at TEXT,
          created_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS audit_logs (
          id TEXT PRIMARY KEY NOT NULL,
          actor_role TEXT NOT NULL,
          action TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          detail_json TEXT,
          created_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS usage_ledger (
          id TEXT PRIMARY KEY NOT NULL,
          run_id TEXT NOT NULL,
          agent_role TEXT NOT NULL,
          model TEXT NOT NULL,
          estimated_input_tokens INTEGER NOT NULL,
          estimated_output_tokens INTEGER NOT NULL,
          estimated_cost_usd TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS runtime_telemetry (
          id TEXT PRIMARY KEY NOT NULL,
          run_id TEXT,
          role TEXT NOT NULL,
          model TEXT,
          provider_id TEXT,
          start_tier TEXT NOT NULL,
          final_tier TEXT,
          attempts INTEGER NOT NULL,
          fallbacks_used INTEGER NOT NULL,
          latency_ms INTEGER NOT NULL,
          outcome TEXT NOT NULL,
          error_class TEXT,
          skipped_count INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS provider_circuit_breakers (
          provider_id TEXT PRIMARY KEY NOT NULL,
          state TEXT NOT NULL,
          consecutive_failures INTEGER NOT NULL,
          last_error_class TEXT,
          opened_at_ms INTEGER,
          updated_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS provider_probe_snapshots (
          provider_id TEXT PRIMARY KEY NOT NULL,
          status TEXT NOT NULL,
          http_status INTEGER,
          latency_ms INTEGER,
          error_class TEXT,
          error_message TEXT,
          checked_at TEXT,
          discovered_models_json TEXT NOT NULL,
          discovery_source TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS channel_inbound_events (
          connection_id TEXT NOT NULL,
          external_event_id TEXT NOT NULL,
          expires_at_ms INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (connection_id, external_event_id)
        );
      `);
      await client.execute(`
        CREATE INDEX IF NOT EXISTS idx_channel_inbound_events_expires_at
        ON channel_inbound_events (expires_at_ms);
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS prompt_versions (
          id TEXT PRIMARY KEY NOT NULL,
          agent_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          role_prompt TEXT NOT NULL,
          created_by_role TEXT NOT NULL,
          change_note TEXT,
          gate_status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (agent_id) REFERENCES agent_profiles(id) ON DELETE CASCADE
        );
      `);
      await client.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_prompt_versions_agent_version
        ON prompt_versions (agent_id, version);
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS channel_grants (
          id TEXT PRIMARY KEY NOT NULL,
          name TEXT NOT NULL,
          platform TEXT NOT NULL,
          connection_id TEXT,
          scope_label TEXT NOT NULL DEFAULT '',
          user_id TEXT,
          team_id TEXT,
          default_role TEXT NOT NULL DEFAULT 'viewer',
          allowed_agents_json TEXT NOT NULL,
          allowed_mcp_servers_json TEXT NOT NULL,
          allowed_tools_json TEXT NOT NULL,
          allowed_skills_json TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE INDEX IF NOT EXISTS idx_channel_grants_platform_conn
        ON channel_grants (platform, connection_id);
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS autopilot_actions (
          id TEXT PRIMARY KEY NOT NULL,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          decided_by TEXT,
          source TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          dedupe_key TEXT,
          run_id TEXT,
          created_at TEXT NOT NULL,
          resolved_at TEXT
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS autopilot_grants (
          kind TEXT PRIMARY KEY NOT NULL,
          granted_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS autopilot_routines (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          cron_expression TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS life_items (
          id TEXT PRIMARY KEY NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          due_at TEXT,
          all_day INTEGER NOT NULL,
          amount_vnd INTEGER,
          status TEXT NOT NULL,
          routine_id TEXT,
          done_at TEXT,
          postponed_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
      `);
      // Databases created before these columns existed.
      const lifeCols = (await client.execute(`PRAGMA table_info(life_items);`)).rows.map((r) => String(r.name));
      if (!lifeCols.includes("done_at")) await client.execute(`ALTER TABLE life_items ADD COLUMN done_at TEXT;`);
      if (!lifeCols.includes("postponed_count")) {
        await client.execute(`ALTER TABLE life_items ADD COLUMN postponed_count INTEGER NOT NULL DEFAULT 0;`);
      }
      await client.execute(
        `CREATE TABLE IF NOT EXISTS autopilot_deliveries (key TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL);`,
      );
      await client.execute(
        `CREATE TABLE IF NOT EXISTS autopilot_phrases (id TEXT PRIMARY KEY NOT NULL, pattern TEXT NOT NULL, meaning TEXT NOT NULL, uses INTEGER NOT NULL, created_at TEXT NOT NULL);`,
      );
      await client.execute(
        `CREATE TABLE IF NOT EXISTS autopilot_memory (id TEXT PRIMARY KEY NOT NULL, memory_json TEXT NOT NULL, created_at TEXT NOT NULL);`,
      );
      await client.execute(
        `CREATE UNIQUE INDEX IF NOT EXISTS autopilot_phrases_pattern_unique ON autopilot_phrases (pattern);`,
      );
      await client.execute(
        `CREATE UNIQUE INDEX IF NOT EXISTS autopilot_actions_dedupe_key_unique ON autopilot_actions (dedupe_key);`,
      );

      const now = new Date().toISOString();
      const seedAgents = [
        {
          id: "deep-researcher",
          name: "Deep Researcher",
          description: "Orchestrates parallel research tracks with verified citations.",
          rolePrompt:
            "Decompose complex questions into focused parallel tracks, synthesize verified evidence, and cite only real sources [C#].",
          modelRole: "orchestrator",
          tokenBudget: 8000,
          allowedMcpServersJson: JSON.stringify(["*"]),
          skillIdsJson: JSON.stringify(["deep-research-vn"]),
          isSystem: 1,
        },
        {
          id: "gitlab-mr-auditor",
          name: "GitLab MR Auditor",
          description: "Reviews merge requests, risks, and test coverage across local GitLab instances.",
          rolePrompt:
            "Inspect merge requests focusing on breaking changes, security boundaries, auth checks, and missing tests. Cite MR links strictly.",
          modelRole: "critic",
          tokenBudget: 6000,
          allowedMcpServersJson: JSON.stringify([]),
          skillIdsJson: JSON.stringify(["gitlab-mr-audit"]),
          isSystem: 1,
        },
        {
          id: "mattermost-incident-analyst",
          name: "Incident Analyst",
          description: "Summarizes outage threads, timelines, and action items from Mattermost.",
          rolePrompt:
            "Extract chronological incident timelines, affected systems, root cause hypotheses, and owners directly from Mattermost threads.",
          modelRole: "researcher",
          tokenBudget: 6000,
          allowedMcpServersJson: JSON.stringify([]),
          skillIdsJson: JSON.stringify(["mattermost-incident-summary"]),
          isSystem: 1,
        },
      ];

      for (const a of seedAgents) {
        await client.execute({
          sql: `INSERT OR IGNORE INTO agent_profiles
            (id, name, description, role_prompt, model_role, token_budget, allowed_mcp_servers_json, allowed_tools_json, skill_ids_json, allow_dynamic_sub_agents, max_sub_agents, prompt_version, enabled, is_system, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, '["*"]', ?, 1, 5, 1, 1, ?, ?, ?)`,
          args: [
            a.id,
            a.name,
            a.description,
            a.rolePrompt,
            a.modelRole,
            a.tokenBudget,
            a.allowedMcpServersJson,
            a.skillIdsJson,
            a.isSystem,
            now,
            now,
          ],
        });
        await client.execute({
          sql: `INSERT OR IGNORE INTO prompt_versions
            (id, agent_id, version, role_prompt, created_by_role, change_note, gate_status, created_at)
            VALUES (?, ?, 1, ?, 'system', 'Initial seeded prompt', 'seed', ?)`,
          args: [`${a.id}:v1`, a.id, a.rolePrompt, now],
        });
      }

      // Backfill immutable v1 snapshot for any pre-existing agent_profiles row missing history.
      await client.execute(`
        INSERT OR IGNORE INTO prompt_versions
          (id, agent_id, version, role_prompt, created_by_role, change_note, gate_status, created_at)
        SELECT id || ':v' || prompt_version, id, prompt_version, role_prompt, 'system', 'Backfilled current prompt', 'seed', updated_at
        FROM agent_profiles;
      `);

      const seedSkills = [
        {
          id: "deep-research-vn",
          name: "Deep Research Citations",
          description: "Strict inline citation rules [C1], [C2] and Vietnamese executive report structure.",
          instructions:
            "1. Start with a 2-sentence executive summary.\n2. Every factual section must include at least one verified [C#] citation.\n3. Never invent URLs or citation IDs.\n4. Note explicit limitations and unresolved questions.",
          tagsJson: JSON.stringify(["research", "citation", "report", "nghien cuu", "so sanh"]),
        },
        {
          id: "gitlab-mr-audit",
          name: "GitLab MR Audit Checklist",
          description: "Audit checklist for diffs, auth scopes, migrations, and test coverage on GitLab.",
          instructions:
            "1. Check auth/RBAC enforcement at code level (not prompt level).\n2. Flag schema migrations, breaking API changes, and leaked secrets.\n3. Filter by state=merged/opened before fetching large diffs.\n4. Summarize risks as High / Medium / Low with exact MR URLs.",
          tagsJson: JSON.stringify(["gitlab", "mr", "diff", "review", "code", "security"]),
        },
        {
          id: "mattermost-incident-summary",
          name: "Incident Thread Digest",
          description: "Builds timeline, impact, root cause, and action items from Mattermost outage threads.",
          instructions:
            "1. Build a UTC / Asia/Ho_Chi_Minh timeline of key events.\n2. Separate confirmed facts from hypotheses.\n3. List concrete follow-up action items with owners.\n4. Keep summary concise and scannable.",
          tagsJson: JSON.stringify(["mattermost", "incident", "outage", "alert", "su co", "latency", "ops"]),
        },
      ];

      for (const s of seedSkills) {
        await client.execute({
          sql: `INSERT OR IGNORE INTO skills
            (id, name, description, instructions, tags_json, version, enabled, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)`,
          args: [s.id, s.name, s.description, s.instructions, s.tagsJson, now, now],
        });
      }

      const seedGrants = [
        {
          id: "web_default",
          name: "Web Chat · Nội bộ",
          platform: "web",
          connectionId: null,
          scopeLabel: "Mọi user đã đăng nhập",
          defaultRole: "product",
        },
        {
          id: "api_research",
          name: "API /api/research",
          platform: "web",
          connectionId: "api_research",
          scopeLabel: "Direct API callers",
          defaultRole: "product",
        },
        {
          id: "mattermost_default",
          name: "Mattermost · Mặc định",
          platform: "mattermost",
          connectionId: null,
          scopeLabel: "Mọi kênh Mattermost",
          defaultRole: "viewer",
        },
        {
          id: "telegram_default",
          name: "Telegram Bot",
          platform: "telegram",
          connectionId: null,
          scopeLabel: "Khách / Di động",
          defaultRole: "viewer",
        },
        {
          id: "webhook_default",
          name: "Webhook · Tích hợp",
          platform: "webhook",
          connectionId: null,
          scopeLabel: "Webhook / CI-CD",
          defaultRole: "viewer",
        },
        {
          id: "schedule_default",
          name: "Schedules · Cron tự động",
          platform: "schedule",
          connectionId: null,
          scopeLabel: "Lịch chạy định kỳ",
          defaultRole: "product",
        },
      ];

      for (const g of seedGrants) {
        await client.execute({
          sql: `INSERT OR IGNORE INTO channel_grants
            (id, name, platform, connection_id, scope_label, user_id, team_id, default_role, allowed_agents_json, allowed_mcp_servers_json, allowed_tools_json, allowed_skills_json, enabled, version, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, '["*"]', '["*"]', '["*"]', '["*"]', 1, 1, ?, ?)`,
          args: [
            g.id,
            g.name,
            g.platform,
            g.connectionId,
            g.scopeLabel,
            g.defaultRole,
            now,
            now,
          ],
        });
      }
    })();
  }
  return initPromise;
}
