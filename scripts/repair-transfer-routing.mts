// Dry-run first. Explicitly opt in to metadata writes with --apply.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planRoutingRepair, routingRepairSql, routingSnapshotSql, type RoutingSnapshot } from "./repair-transfer-routing-plan.ts";

const args = process.argv.slice(2);
const project = args.find((arg) => arg.startsWith("--supabase-project-ref="))?.split("=")[1];
if (!project || !/^[a-z0-9]{20}$/.test(project) || args.some((arg) => arg !== "--apply" && !arg.startsWith("--supabase-project-ref="))) {
  throw new Error("Usage: node scripts/repair-transfer-routing.mts --supabase-project-ref=<ref> [--apply]");
}
const directory = mkdtempSync(join(tmpdir(), "fintrack-routing-"));
function query(sql: string, readOnly: boolean): string {
  const file = join(directory, "query.sql");
  writeFileSync(file, sql, { mode: 0o600 });
  return execFileSync("rtk", ["proxy", "supabase", "db", "query", `--remote=${project}`, "--output", "json", "--yes", ...(readOnly ? ["--read-only"] : []), "--file", file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024 });
}
try {
  type SnapshotRow = { snapshot: RoutingSnapshot; fingerprint: string; financial_fingerprint: string };
  const readSnapshot = () => (JSON.parse(query(routingSnapshotSql, true)) as { rows: SnapshotRow[] }).rows;
  const rows = readSnapshot();
  if (rows.length !== 1) throw new Error("Expected one snapshot");
  const before = rows[0];
  const plan = planRoutingRepair(before.snapshot);
  console.log(JSON.stringify({ mode: args.includes("--apply") ? "apply" : "dry-run", routingVersions: plan.versions.length, allocationLinks: plan.allocations.length, allocatedMinor: plan.allocations.reduce((sum, a) => sum + BigInt(a.amount), 0n).toString() }));
  if (args.includes("--apply") && (plan.versions.length || plan.allocations.length)) {
    query(routingRepairSql(plan, before.fingerprint, before.financial_fingerprint), false);
    const [after] = readSnapshot();
    if (after.financial_fingerprint !== before.financial_fingerprint) throw new Error("Financial verification failed");
    const repeated = planRoutingRepair(after.snapshot);
    if (repeated.versions.length || repeated.allocations.length) throw new Error("Repair is not idempotent");
    console.log(JSON.stringify({ applied: true, financialHistoryUnchanged: true, remainingRepairs: 0 }));
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
