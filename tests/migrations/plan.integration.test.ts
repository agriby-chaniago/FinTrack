import { createHash, randomUUID } from "node:crypto";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterAll, expect, it } from "vitest";

import { migrationPlan, type AppliedMigration } from "../../scripts/migration-plan.ts";
import { closeClients, testClients } from "../helpers/owner";

const clients = testClients();
afterAll(() => closeClients(clients));

// Only an isolated local database may exercise synthetic migration failures.
it.skipIf(!["127.0.0.1", "localhost", "::1"].includes(new URL(process.env.ADMIN_DATABASE_URL!).hostname))("applies exactly once, rejects a concurrent journal change, and rolls back failed DDL and its journal", async () => {
  const db = clients.admin;
  const applied = () => db<AppliedMigration[]>`select hash, created_at::text as created_at from drizzle.__drizzle_migrations order by created_at`;
  const before = await applied();
  const committed = readMigrationFiles({ migrationsFolder: "./drizzle" });
  const suffix = randomUUID().replaceAll("-", "");
  const successTable = `migration_ok_${suffix}`;
  const failedTable = `migration_fail_${suffix}`;
  const candidate = (name: string, offset: number, fail = false) => {
    const sql = [`create temporary table ${name} (id integer);`, ...(fail ? ["select 1 / 0;"] : [])];
    return { sql, folderMillis: committed.at(-1)!.folderMillis + offset, hash: createHash("sha256").update(sql.join("\n")).digest("hex"), bps: true };
  };
  const next = candidate(successTable, 1);
  try {
    const all = [...committed, next];
    const plan = migrationPlan(all, before)!;
    // Another valid migration arrives after the runner read the journal.
    await db`insert into drizzle.__drizzle_migrations (hash, created_at) values (${next.hash}, ${next.folderMillis})`;
    await expect(db.unsafe(plan.sql)).rejects.toThrow(/changed concurrently/);
    await db.unsafe("rollback");
    await db`delete from drizzle.__drizzle_migrations where hash=${next.hash}`;
    expect((await db`select to_regclass(${`pg_temp.${successTable}`}) as relation`)[0].relation).toBeNull();
    await db.unsafe(plan.sql);
    const after = await applied();
    expect(after).toHaveLength(before.length + 1);
    expect(migrationPlan(all, after)).toBeNull();
    const failed = candidate(failedTable, 2, true);
    await expect(db.unsafe(migrationPlan([...all, failed], after)!.sql)).rejects.toThrow(/division by zero/);
    await db.unsafe("rollback");
    expect(await applied()).toEqual(after);
    expect((await db`select to_regclass(${`pg_temp.${failedTable}`}) as relation`)[0].relation).toBeNull();
  } finally {
    await db.unsafe("rollback");
    await db`delete from drizzle.__drizzle_migrations where hash=${next.hash}`;
    await db.unsafe(`drop table if exists pg_temp.${successTable}`);
  }
  expect(await applied()).toEqual(before);
});
