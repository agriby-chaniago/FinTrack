import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { recordOtherEvent } from "@/server/application/events";
import { correctEntry } from "@/server/application/corrections";
import { readExportSnapshot } from "@/server/application/export";
import { readExportAnalysis } from "@/server/application/export-analysis";
import { accountBalances } from "@/server/application/ledger";
import { createSubscription, listMonthlyCycles, resolveOccurrence } from "@/server/application/monthly";
import { updateSettings } from "@/server/application/settings";
import { createTargetVersion, ensureTarget, listTargets, recordTransfer, transferSuggestions } from "@/server/application/transfers";
import type { AuthPrincipal, OwnerTx } from "@/server/db/owner";
import { sqlRows } from "@/server/db/rows";

import { asOwner, closeClients, createAuthUser, resetWithConfirmedFixture, testClients, type ConfirmedOwner, type TestUser } from "../helpers/owner";

const clients = testClients();
const NOW = new Date("2026-11-30T12:00:00+07:00");
const DEC = new Date("2026-12-01T12:00:00+07:00");
let user: TestUser;
let owner: ConfirmedOwner;
let oldTarget: string;
let subscriptionId: string;
let originalExpense: string;
const run = <T>(work: (tx: OwnerTx, principal: AuthPrincipal) => Promise<T>) => asOwner(clients.runtime, user.id, work);
const cycles = (now = NOW) => run((tx, p) => listMonthlyCycles(tx, p.ownerId, now));
const advice = (now = NOW) => run(async (tx, p) => (await transferSuggestions(tx, p.ownerId, { cycles: await listMonthlyCycles(tx, p.ownerId, now) }, now)).find((s) => s.kind === "BCA")!);
const activate = (amount = "700000", now = NOW) => run((tx, p) => updateSettings(tx, p.ownerId, { aiBudget: { accountId: owner.accountIds.monthly, amount } }, now));

beforeAll(async () => { user = await createAuthUser(clients.authAdmin, "ai-budget"); });
beforeEach(async () => {
  owner = await resetWithConfirmedFixture(clients, user.id, "2026-10-31T20:00:00+07:00", (draft) => {
    // Personal opening 960k + actual income 750k − AI 200k − bank fee 10k = 1.5m.
    draft.accounts[1].physicalBalance = "1391999.93";
  });
  await run((tx, p) => createSubscription(tx, p.ownerId, { name: "AI berikutnya", expectedDay: 28, expectedAmount: "100000", includeCurrentCycle: true }, NOW));
  const current = (await cycles()).find((cycle) => cycle.cycleKey === "2026-11")!;
  subscriptionId = current.obligations.find((o) => o.name === "Langganan")!.occurrenceId;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "MONTHLY_INCOME", current.income!.occurrenceId, { outcome: "CONFIRMED", actualDate: "2026-11-01", actualAmount: "750000" }, NOW));
  const paid = await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", subscriptionId, { outcome: "CONFIRMED", actualDate: "2026-11-05", actualAmount: "200000" }, NOW));
  originalExpense = paid.entryId!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", current.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "CONFIRMED", actualDate: "2026-11-04", actualAmount: "10000" }, NOW));
  oldTarget = await run(async (tx, p) => {
    const id = await ensureTarget(tx, p.ownerId, { contextType: "BCA_CYCLE", contextKey: "2026-10", contextOrder: "2026-10" }, { sourceAccountId: owner.accountIds.monthly, destinationAccountId: owner.accountIds.reserve });
    await createTargetVersion(tx, p.ownerId, id, { amount: 52230700n, basis: { personalBalanceAtReadiness: "1022307", currentCycleEarlyFulfillment: "0", priorOutstandingAtReadiness: "0", retainedFloorUsed: "500000", frozenOn: "2026-10-28" }, isActionable: true });
    return id;
  });
});
afterAll(async () => {
  await clients.admin`truncate fintrack.app_owner cascade`;
  if (user) await clients.authAdmin.auth.admin.deleteUser(user.id);
  await closeClients(clients);
});

it("reserves the new month's AI allowance from existing personal cash while that month's income is still pending", async () => {
  await activate();
  const november = (await cycles()).find((cycle) => cycle.cycleKey === "2026-11")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", november.obligations.find((o) => o.status === "PENDING")!.occurrenceId, { outcome: "NOT_CHARGED" }, NOW));
  const now = new Date("2026-12-05T12:00:00+07:00");
  const december = (await cycles(now)).find((cycle) => cycle.cycleKey === "2026-12")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", december.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "NOT_CHARGED" }, now));
  await run((tx, p) => recordOtherEvent(tx, p.ownerId, { direction: "INCOME", accountId: owner.accountIds.monthly, amount: "4147", businessDate: "2026-12-05" }, now));
  const before = await clients.admin`select * from fintrack.ledger_entry order by id`;
  expect(await advice(now)).toMatchObject({ transferNow: "804147", budget: { limit: "700000", spent: "0", remaining: "700000", held: "700000", available: "804147", carryHeld: "0" } });
  expect((await cycles(now)).find((cycle) => cycle.cycleKey === "2026-12")!.income!.status).toBe("PENDING");
  expect(await clients.admin`select * from fintrack.ledger_entry order by id`).toEqual(before);
});

it("activates a real monthly allowance without changing any money, opening snapshot, or historical target", async () => {
  const entries = await clients.admin`select * from fintrack.ledger_entry order by id`;
  const snapshots = await clients.admin`select * from fintrack.onboarding_snapshot order by id`;
  const targets = await clients.admin`select * from fintrack.transfer_target_version order by id`;
  await activate();
  expect(await clients.admin`select * from fintrack.ledger_entry order by id`).toEqual(entries);
  expect(await clients.admin`select * from fintrack.onboarding_snapshot order by id`).toEqual(snapshots);
  expect(await clients.admin`select * from fintrack.transfer_target_version order by id`).toEqual(targets);
  expect(await advice()).toMatchObject({ outstanding: "522307", transferNow: "300000", budget: { limit: "700000", spent: "200000", remaining: "500000", currentHeld: "500000", nextCycleKey: "2026-12", nextHeld: "700000", held: "1200000", available: "300000", funded: true, blockedReason: null } });
  const [setting] = await clients.admin`select retained_balance_floor_minor::text as old_floor from fintrack.monthly_account_setting`;
  expect(setting.old_floor).toBe("40000000");
});

it("keeps an already frozen current-month target as history without showing a second budget suggestion", async () => {
  const november = (await cycles()).find((cycle) => cycle.cycleKey === "2026-11")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", november.obligations.find((o) => o.status === "PENDING")!.occurrenceId, { outcome: "NOT_CHARGED" }, NOW));
  const before = (await cycles()).find((cycle) => cycle.cycleKey === "2026-11")!.target;
  expect(before).not.toBeNull();
  const versions = await clients.admin`select * from fintrack.transfer_target_version order by id`;
  await activate();
  expect((await cycles()).find((cycle) => cycle.cycleKey === "2026-11")).toMatchObject({ state: "COMPLETE", target: null, note: "AI_BUDGET_RETAINED" });
  expect(await clients.admin`select * from fintrack.transfer_target_version order by id`).toEqual(versions);
  expect((await run((tx, p) => listTargets(tx, p.ownerId))).some((target) => target.id === before!.id)).toBe(true);
  expect(await advice()).toMatchObject({ transferNow: "800000", budget: { held: "700000", currentHeld: "0", nextHeld: "700000" } });
});

it("records the dynamic transfer once, preserves external money, and does not mark the old plan as exceeded", async () => {
  await activate();
  const before = await run((tx, p) => accountBalances(tx, p.ownerId));
  await run((tx, p) => recordTransfer(tx, p.ownerId, { sourceAccountId: owner.accountIds.monthly, destinationAccountId: owner.accountIds.reserve, amount: "300000", externalComponents: [], businessDate: "2026-11-30" }, NOW));
  const after = await run((tx, p) => accountBalances(tx, p.ownerId));
  expect(after.personalCashRecorded).toBe(before.personalCashRecorded);
  expect(after.accounts.find((a) => a.id === owner.accountIds.monthly)).toMatchObject({ personal: "1200000", external: "431999.93" });
  expect((await run((tx, p) => listTargets(tx, p.ownerId))).find((t) => t.id === oldTarget)).toMatchObject({ linked: "300000", remaining: "222307" });
  expect(await advice()).toMatchObject({ transferNow: "0", budget: { held: "1200000", spent: "200000" } });
  const projection = await run(async (tx, p) => readExportAnalysis(tx, p.ownerId, await readExportSnapshot(tx, p.ownerId), NOW));
  expect(projection.failedChecks).toBe(0);
  const budgetRow = projection.rows.find((row) => row.row_type === "BUDGET");
  expect(budgetRow).toMatchObject({ aggregation_role: "PLAN_NOT_FLOW", value: "700000", period_end: "2026-11-30" });
  expect(budgetRow?.income_effect_idr).toBeUndefined();
  expect(budgetRow?.outflow_effect_idr).toBeUndefined();
  expect(projection.rows.find((row) => row.row_type === "TARGET")?.explanation).toContain("Histori target lama");
});

it("uses resolved unused cash for the next allowance and keeps advice stable across month rollover", async () => {
  await activate();
  await run((tx, p) => recordTransfer(tx, p.ownerId, { sourceAccountId: owner.accountIds.monthly, destinationAccountId: owner.accountIds.reserve, amount: "300000", externalComponents: [], businessDate: "2026-11-30" }, NOW));
  const november = (await cycles()).find((cycle) => cycle.cycleKey === "2026-11")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", november.obligations.find((o) => o.status === "PENDING")!.occurrenceId, { outcome: "CONFIRMED", actualDate: "2026-11-28", actualAmount: "100000" }, NOW));
  expect(await advice()).toMatchObject({ transferNow: "400000", budget: { remaining: "400000", held: "700000", currentHeld: "0", nextHeld: "700000" } });
  expect((await cycles()).find((cycle) => cycle.cycleKey === "2026-11")).toMatchObject({ state: "COMPLETE", note: "AI_BUDGET_RETAINED", target: null });
  const december = (await cycles(DEC)).find((cycle) => cycle.cycleKey === "2026-12")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", december.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "NOT_CHARGED" }, DEC));
  expect(await advice(DEC)).toMatchObject({ transferNow: "400000", budget: { held: "700000", currentHeld: "700000", nextHeld: "0", remaining: "700000" } });
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "MONTHLY_INCOME", december.income!.occurrenceId, { outcome: "CONFIRMED", actualDate: "2026-12-01", actualAmount: "750000" }, DEC));
  expect(await advice(DEC)).toMatchObject({ transferNow: "450000", budget: { held: "1400000", currentHeld: "700000", nextHeld: "700000", funded: true, carryHeld: "0" } });
});

it("retains a pending older envelope and preserves each month's limit after a budget change", async () => {
  await activate();
  await activate("800000", DEC);
  const december = (await cycles(DEC)).find((cycle) => cycle.cycleKey === "2026-12")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", december.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "NOT_CHARGED" }, DEC));
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "MONTHLY_INCOME", december.income!.occurrenceId, { outcome: "CONFIRMED", actualDate: "2026-12-01", actualAmount: "750000" }, DEC));
  const plans = await clients.admin`select cycle_key, amount_minor::text as amount from fintrack.monthly_ai_budget order by cycle_key`;
  expect(plans).toEqual([{ cycle_key: "2026-11", amount: "70000000" }, { cycle_key: "2026-12", amount: "80000000" }]);
  expect(await advice(DEC)).toMatchObject({ transferNow: "150000", budget: { limit: "800000", held: "2100000", currentHeld: "800000", nextHeld: "800000", carryHeld: "500000" } });
});

it("uses corrected effective AI expense amounts and restores the allowance when an expense is voided", async () => {
  await activate();
  await run((tx, p) => correctEntry(tx, p.ownerId, originalExpense, { action: "REPLACE", amount: "150000.03", businessDate: "2026-11-05" }, NOW));
  expect(await advice()).toMatchObject({ transferNow: "300000", budget: { spent: "150000.03", remaining: "549999.97" } });
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", subscriptionId, { outcome: "NOT_CHARGED" }, NOW));
  expect(await advice()).toMatchObject({ transferNow: "300000", budget: { spent: "0", remaining: "700000" } });
});

it("does not turn other expenses or a low balance into budget spending or imaginary transfer liquidity", async () => {
  await activate();
  await run((tx, p) => recordOtherEvent(tx, p.ownerId, { direction: "EXPENSE", accountId: owner.accountIds.monthly, amount: "1100000", businessDate: "2026-11-06" }, NOW));
  expect(await advice()).toMatchObject({ transferNow: "0", budget: { spent: "200000", held: "1200000", shortfall: "800000", funded: false } });
});

it("reads advice without inserting plans, targets or financial records", async () => {
  await activate();
  const before = await clients.admin`select (select count(*) from fintrack.monthly_ai_budget)::text as plans, (select count(*) from fintrack.transfer_target)::text as targets, (select count(*) from fintrack.ledger_entry)::text as entries`;
  await advice();
  await advice();
  const after = await clients.admin`select (select count(*) from fintrack.monthly_ai_budget)::text as plans, (select count(*) from fintrack.transfer_target)::text as targets, (select count(*) from fintrack.ledger_entry)::text as entries`;
  expect(after).toEqual(before);
});

it("releases a resolved older allowance but keeps the current reserve when income is voided", async () => {
  await activate();
  const december = (await cycles(DEC)).find((cycle) => cycle.cycleKey === "2026-12")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", december.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "NOT_CHARGED" }, DEC));
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "MONTHLY_INCOME", december.income!.occurrenceId, { outcome: "CONFIRMED", actualDate: "2026-12-01", actualAmount: "750000" }, DEC));
  expect(await advice(DEC)).toMatchObject({ transferNow: "350000", budget: { held: "1900000", carryHeld: "500000", nextHeld: "700000" } });
  const pending = (await cycles(DEC)).find((cycle) => cycle.cycleKey === "2026-11")!.obligations.find((o) => o.status === "PENDING")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", pending.occurrenceId, { outcome: "CONFIRMED", actualDate: "2026-12-01", actualAmount: "100000" }, DEC));
  expect(await advice(DEC)).toMatchObject({ transferNow: "750000", budget: { held: "1400000", spent: "0", carryHeld: "0", nextHeld: "700000" } });
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "MONTHLY_INCOME", december.income!.occurrenceId, { outcome: "NOT_RECEIVED" }, DEC));
  expect(await advice(DEC)).toMatchObject({ transferNow: "700000", budget: { held: "700000", currentHeld: "700000", nextHeld: "0", funded: true } });
});

it("prepares the next month on the last Jakarta day even when income was not received", async () => {
  await activate();
  const november = (await cycles()).find((cycle) => cycle.cycleKey === "2026-11")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", november.obligations.find((o) => o.status === "PENDING")!.occurrenceId, { outcome: "NOT_CHARGED" }, NOW));
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "MONTHLY_INCOME", november.income!.occurrenceId, { outcome: "NOT_RECEIVED" }, NOW));
  expect(await advice(new Date("2026-11-29T12:00:00+07:00"))).toMatchObject({ transferNow: "250000", budget: { currentHeld: "500000", nextHeld: "0" } });
  expect(await advice()).toMatchObject({ transferNow: "50000", budget: { held: "700000", currentHeld: "0", nextHeld: "700000", nextCycleKey: "2026-12" } });
});

it("uses Jakarta month end, keeps pending charges across the year boundary, and does not double reserve January", async () => {
  await activate();
  const november = (await cycles()).find((cycle) => cycle.cycleKey === "2026-11")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", november.obligations.find((o) => o.status === "PENDING")!.occurrenceId, { outcome: "NOT_CHARGED" }, NOW));
  const beforeBoundary = new Date("2026-12-30T16:59:00Z");
  const lastDay = new Date("2026-12-30T17:00:00Z");
  const december = (await cycles(beforeBoundary)).find((cycle) => cycle.cycleKey === "2026-12")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", december.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "NOT_CHARGED" }, beforeBoundary));
  expect(await advice(beforeBoundary)).toMatchObject({ transferNow: "800000", budget: { currentHeld: "700000", nextHeld: "0" } });
  expect(await advice(lastDay)).toMatchObject({ transferNow: "100000", budget: { held: "1400000", currentHeld: "700000", nextHeld: "700000", nextCycleKey: "2027-01" } });
  const januaryNow = new Date("2027-01-01T00:00:00+07:00");
  const january = (await cycles(januaryNow)).find((cycle) => cycle.cycleKey === "2027-01")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", january.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "NOT_CHARGED" }, januaryNow));
  expect(await advice(januaryNow)).toMatchObject({ transferNow: "100000", budget: { held: "1400000", carryHeld: "700000", currentHeld: "700000", nextHeld: "0", nextCycleKey: "2027-02" } });
});

it("projects missing historical plans to protect pending charges without creating plans during a read", async () => {
  await activate();
  const november = (await cycles()).find((cycle) => cycle.cycleKey === "2026-11")!;
  await run((tx, p) => resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", november.obligations.find((o) => o.status === "PENDING")!.occurrenceId, { outcome: "NOT_CHARGED" }, NOW));
  const before = await clients.admin`select * from fintrack.monthly_ai_budget order by id`;
  expect(await advice(new Date("2027-01-05T12:00:00+07:00"))).toMatchObject({ budget: { held: "1400000", carryHeld: "700000", currentHeld: "700000", nextHeld: "0" } });
  expect(await clients.admin`select * from fintrack.monthly_ai_budget order by id`).toEqual(before);
});

it("keeps budget plans private under RLS and grants backup only read access", async () => {
  await activate();
  // Deliberately omit owner claims to exercise the database policy itself.
  expect(await sqlRows(clients.runtime, sql`select id from fintrack.monthly_ai_budget`)).toHaveLength(0);
  await expect(sqlRows(clients.runtime, sql`insert into fintrack.monthly_ai_budget (owner_id, account_id, cycle_key, amount_minor) values (${owner.ownerId}, ${owner.accountIds.monthly}, '2026-12', 1)`)).rejects.toThrow();
  const [grants] = await clients.admin`select has_table_privilege('anon', 'fintrack.monthly_ai_budget', 'SELECT') as anon_read, has_table_privilege('authenticated', 'fintrack.monthly_ai_budget', 'SELECT') as auth_read, has_table_privilege('fintrack_backup', 'fintrack.monthly_ai_budget', 'SELECT') as backup_read, has_table_privilege('fintrack_backup', 'fintrack.monthly_ai_budget', 'UPDATE') as backup_write`;
  expect(grants).toEqual({ anon_read: false, auth_read: false, backup_read: true, backup_write: false });
});
