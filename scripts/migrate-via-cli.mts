// Management API authentication stays in the Supabase CLI/keychain. No database
// password or app credential is changed, and no secret is written to disk.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readMigrationFiles } from "drizzle-orm/migrator";

import { migrationPlan, type AppliedMigration } from "./migration-plan.ts";

const exec = promisify(execFile);

export async function migrateViaCli(projectRef: string, migrationsFolder: string) {
  if (!/^[a-z]{20}$/.test(projectRef)) throw new Error("An explicit Supabase project ref is required.");
  const migrations = readMigrationFiles({ migrationsFolder });
  async function query(sql: string, readOnly: boolean): Promise<unknown[]> {
    const { stdout } = await exec("supabase", ["db", "query", `--remote=${projectRef}`, readOnly ? "--read-only" : "--yes", "--output", "json", sql], { maxBuffer: 4 * 1024 * 1024 });
    if (!readOnly) return []; // DDL result shape varies; the next read verifies the committed journal.
    const result = JSON.parse(stdout) as { rows?: unknown[] };
    if (!Array.isArray(result.rows)) throw new Error("Unexpected Supabase CLI query result.");
    return result.rows;
  }
  const historySql = "select hash, created_at::text as created_at from drizzle.__drizzle_migrations order by created_at";
  // Existing databases only. Bootstrap still uses the original admin connection.
  const before = await query(historySql, true) as AppliedMigration[];
  const plan = migrationPlan(migrations, before);
  if (plan) {
    console.log(`Applying ${plan.count} committed migration(s) to Supabase project ${projectRef}`);
    await query(plan.sql, false);
  }
  const after = await query(historySql, true) as AppliedMigration[];
  if (migrationPlan(migrations, after)) throw new Error("Migration verification failed; the committed journal is not fully applied.");
  console.log(`Migrations verified: ${after.length} committed hashes match (applied ${plan?.count ?? 0}).`);
}
