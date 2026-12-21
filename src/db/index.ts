import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL ?? "file:./data/nura.db";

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
          plan_json TEXT,
          critique_json TEXT,
          report_json TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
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
          max_sub_agents INTEGER NOT NULL,
          enabled INTEGER NOT NULL,
          last_run_at TEXT,
          last_run_id TEXT,
          next_run_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    })();
  }
  return initPromise;
}
