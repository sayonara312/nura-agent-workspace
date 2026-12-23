import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";

// Isolate SQLite DB BEFORE importing src/db modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-schema-drift-"));
const tempDbPath = path.join(tempDir, "schema-drift.db");
process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;

interface PragmaColumnRow {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

const EXPECTED_TABLE_COUNT = 17;

async function main() {
  const schema = await import("@/db/schema");
  const { client, ensureDbInitialized } = await import("@/db");

  await ensureDbInitialized();

  const drizzleTables = (Object.values(schema) as unknown[])
    .filter((exp): exp is SQLiteTable => is(exp, SQLiteTable))
    .map((table) => getTableConfig(table));

  const drizzleTableMap = new Map(drizzleTables.map((t) => [t.name, t]));

  let passed = 0;
  let failed = 0;
  async function check(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      passed += 1;
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(`FAIL | ${name} -> ${msg}\n`);
    }
  }

  process.stdout.write(`\n=== Nura DB Schema Drift Contract Tests (${EXPECTED_TABLE_COUNT}/${EXPECTED_TABLE_COUNT} Tables) ===\n`);

  await check(`schema exports exactly ${EXPECTED_TABLE_COUNT} Drizzle tables`, async () => {
    assert.equal(
      drizzleTables.length,
      EXPECTED_TABLE_COUNT,
      `Expected ${EXPECTED_TABLE_COUNT} tables in src/db/schema.ts, found ${drizzleTables.length}`,
    );
  });

  await check("bootstrap DDL table names match src/db/schema.ts 1:1", async () => {
    const res = await client.execute(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name;`,
    );
    const dbTableNames = res.rows.map((r) => String(r.name)).sort();
    const schemaTableNames = Array.from(drizzleTableMap.keys()).sort();

    const missingInBootstrap = schemaTableNames.filter((t) => !dbTableNames.includes(t));
    const extraInBootstrap = dbTableNames.filter((t) => !drizzleTableMap.has(t));

    assert.deepEqual(
      missingInBootstrap,
      [],
      `Tables missing in src/db/index.ts bootstrap DDL: ${missingInBootstrap.join(", ")}`,
    );
    assert.deepEqual(
      extraInBootstrap,
      [],
      `Extra orphan tables in src/db/index.ts bootstrap DDL: ${extraInBootstrap.join(", ")}`,
    );
    assert.equal(dbTableNames.length, EXPECTED_TABLE_COUNT);
  });

  for (const [tableName, tableCfg] of Array.from(drizzleTableMap.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    await check(`table "${tableName}" columns, types, NOT NULL, PK match 1:1`, async () => {
      const info = await client.execute(`PRAGMA table_info("${tableName}");`);
      const dbCols = new Map<string, PragmaColumnRow>();
      for (const row of info.rows) {
        dbCols.set(String(row.name), {
          name: String(row.name),
          type: String(row.type).toUpperCase(),
          notnull: Number(row.notnull),
          pk: Number(row.pk),
        });
      }

      const schemaCols = new Map(tableCfg.columns.map((c) => [c.name, c]));
      const compositePkCols = new Set(
        tableCfg.primaryKeys.flatMap((pk) => pk.columns.map((c) => c.name)),
      );

      const missingCols = Array.from(schemaCols.keys()).filter((c) => !dbCols.has(c));
      const extraCols = Array.from(dbCols.keys()).filter((c) => !schemaCols.has(c));
      assert.deepEqual(
        missingCols,
        [],
        `Missing columns in bootstrap DDL for ${tableName}: ${missingCols.join(", ")}`,
      );
      assert.deepEqual(
        extraCols,
        [],
        `Extra columns in bootstrap DDL for ${tableName}: ${extraCols.join(", ")}`,
      );

      for (const [colName, col] of schemaCols.entries()) {
        const dbCol = dbCols.get(colName)!;
        const expectedType = col.getSQLType().toUpperCase();
        assert.equal(
          dbCol.type,
          expectedType,
          `${tableName}.${colName} type drift: DDL="${dbCol.type}" vs schema="${expectedType}"`,
        );

        const expectedNotNull = col.notNull || col.primary ? 1 : 0;
        assert.equal(
          dbCol.notnull,
          expectedNotNull,
          `${tableName}.${colName} NOT NULL drift: DDL=${dbCol.notnull} vs schema=${expectedNotNull}`,
        );

        const expectedPk = col.primary || compositePkCols.has(colName) ? 1 : 0;
        assert.equal(
          dbCol.pk > 0 ? 1 : 0,
          expectedPk,
          `${tableName}.${colName} PK drift: DDL=${dbCol.pk} vs schema=${expectedPk}`,
        );
      }
    });
  }

  const migDbPath = path.join(tempDir, "migrated.db");
  const migClient = createClient({ url: `file:${migDbPath.replace(/\\/g, "/")}` });
  const migDb = drizzle(migClient);
  const migrationsFolder = path.resolve(process.cwd(), "drizzle");

  await check("drizzle/0000_baseline.sql migrates cleanly and is idempotent on re-run", async () => {
    await migrate(migDb, { migrationsFolder });
    await migClient.execute({
      sql: `INSERT INTO threads (id, title, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?);`,
      args: ["thr_mig_seed", "Seed", "viewer", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
    });
    // Second run must be a no-op and preserve existing rows
    await migrate(migDb, { migrationsFolder });
    const countRes = await migClient.execute(`SELECT COUNT(*) AS cnt FROM threads WHERE id = 'thr_mig_seed';`);
    assert.equal(Number(countRes.rows[0]?.cnt ?? 0), 1);
  });

  await check("3-way parity: migrated drizzle/*.sql tables, columns, types, NOT NULL, PK, and FKs match bootstrap DDL", async () => {
    const migTablesRes = await migClient.execute(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle_%' ORDER BY name;`,
    );
    const migTableNames = migTablesRes.rows.map((r) => String(r.name)).sort();
    const schemaTableNames = Array.from(drizzleTableMap.keys()).sort();
    assert.deepEqual(migTableNames, schemaTableNames, "Migrated table list drifted from src/db/schema.ts");

    for (const tableName of schemaTableNames) {
      const [bootInfo, migInfo, bootFk, migFk] = await Promise.all([
        client.execute(`PRAGMA table_info("${tableName}");`),
        migClient.execute(`PRAGMA table_info("${tableName}");`),
        client.execute(`PRAGMA foreign_key_list("${tableName}");`),
        migClient.execute(`PRAGMA foreign_key_list("${tableName}");`),
      ]);
      const normCols = (rows: typeof bootInfo.rows) =>
        rows
          .map((r) => `${String(r.name)}:${String(r.type).toUpperCase()}:${Number(r.notnull)}:${Number(r.pk) > 0 ? 1 : 0}`)
          .sort();
      const normFks = (rows: typeof bootFk.rows) =>
        rows
          .map((r) => `${String(r.from)}->${String(r.table)}.${String(r.to)}:${String(r.on_delete).toUpperCase()}`)
          .sort();
      assert.deepEqual(normCols(migInfo.rows), normCols(bootInfo.rows), `Column drift between drizzle/*.sql and bootstrap DDL on ${tableName}`);
      assert.deepEqual(normFks(migFk.rows), normFks(bootFk.rows), `FK drift between drizzle/*.sql and bootstrap DDL on ${tableName}`);
    }
  });

  migClient.close();
  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain SQLite handles after close().
  }

  process.stdout.write(
    `\nSummary: ${passed}/${passed + failed} schema drift checks passed (${EXPECTED_TABLE_COUNT}/${EXPECTED_TABLE_COUNT} tables).\n\n`,
  );
  process.exit(failed > 0 ? 1 : 0);
}

void main();
