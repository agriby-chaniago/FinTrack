import type { MigrationMeta } from "drizzle-orm/migrator";

export type AppliedMigration = { hash: string; created_at: string };
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** The CLI transport keeps Drizzle's hashes/timestamps and requires an exact history prefix. */
export function migrationPlan(migrations: readonly MigrationMeta[], applied: readonly AppliedMigration[]) {
  if (applied.length > migrations.length || applied.some((row, i) => row.hash !== migrations[i]?.hash || row.created_at !== String(migrations[i]?.folderMillis))) {
    throw new Error("Database migration history differs from the committed journal; no migration was sent.");
  }
  const pending = migrations.slice(applied.length);
  if (!pending.length) return null;
  const expected = literal(JSON.stringify(applied));
  const statements = pending.flatMap((migration) => [
    ...migration.sql,
    `insert into drizzle.__drizzle_migrations (hash, created_at) values (${literal(migration.hash)}, ${migration.folderMillis});`,
  ]);
  return {
    count: pending.length,
    sql: `begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
select pg_advisory_xact_lock(hashtextextended('fintrack:migrate', 0));
do $fintrack_migrate$
begin
  if (select coalesce(jsonb_agg(jsonb_build_object('hash', hash, 'created_at', created_at::text) order by created_at), '[]'::jsonb) from drizzle.__drizzle_migrations) <> ${expected}::jsonb then
    raise exception 'Migration history changed concurrently; retry after inspection';
  end if;
end $fintrack_migrate$;
${statements.join("\n")}
commit;`,
  };
}
