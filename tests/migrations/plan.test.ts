import { describe, expect, it } from "vitest";
import { migrationPlan } from "../../scripts/migration-plan.ts";

const migrations = [
  { hash: "first", folderMillis: 1, sql: ["select 1;"], bps: true },
  { hash: "second", folderMillis: 2, sql: ["select 2;"], bps: true },
];

describe("migration history compatibility", () => {
  it("does no work after every committed migration is applied", () => {
    expect(migrationPlan(migrations, [{ hash: "first", created_at: "1" }, { hash: "second", created_at: "2" }])).toBeNull();
  });
  it("rejects edited migration contents before sending SQL", () => {
    expect(() => migrationPlan(migrations, [{ hash: "edited", created_at: "1" }])).toThrow(/differs/);
  });
  it("rejects a different timestamp or a database ahead of the checkout", () => {
    expect(() => migrationPlan(migrations, [{ hash: "first", created_at: "3" }])).toThrow(/differs/);
    expect(() => migrationPlan(migrations.slice(0, 1), [{ hash: "first", created_at: "1" }, { hash: "second", created_at: "2" }])).toThrow(/differs/);
  });
});
