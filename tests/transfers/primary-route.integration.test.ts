import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { businessDateOf } from "@/lib/business-time";
import { accountSplitView, splitReserveAccount } from "@/server/application/account-split";
import { recordOtherEvent } from "@/server/application/events";
import { recordingContext } from "@/server/application/recording-context";
import { monthReport } from "@/server/application/reports";
import { closeTarget, createTargetVersion, ensureTarget, listTargets, recordTransfer, transferDraft, transferSuggestions, transferDestination, routeTargets } from "@/server/application/transfers";
import { accountBalances, postLedgerEntry } from "@/server/application/ledger";
import { planRoutingRepair, routingRepairSql, routingSnapshotSql, type RoutingSnapshot } from "../../scripts/repair-transfer-routing-plan";
import type { AuthPrincipal, OwnerTx } from "@/server/db/owner";

import { asOwner, closeClients, createAuthUser, resetWithConfirmedFixture, testClients, type ConfirmedOwner, type TestUser } from "../helpers/owner";

const clients = testClients();
let user: TestUser;
let owner: ConfirmedOwner;
let primary: string;
let target: string;
const now = () => new Date();
const run = <T>(work: (tx: OwnerTx, p: AuthPrincipal) => Promise<T>) => asOwner(clients.runtime, user.id, work);
const targets = () => run((tx, p) => listTargets(tx, p.ownerId));

beforeAll(async () => { user = await createAuthUser(clients.authAdmin, "primary-route"); });
beforeEach(async () => {
  owner = await resetWithConfirmedFixture(clients, user.id, "2026-08-02T20:00:00+07:00");
  target = await run(async (tx, p) => {
    const id = await ensureTarget(tx, p.ownerId, { contextType: "DANA_SETTLEMENT", contextKey: randomUUID(), contextOrder: "2026-08-09" }, {
      sourceAccountId: owner.accountIds.daily, destinationAccountId: owner.accountIds.reserve,
    });
    await createTargetVersion(tx, p.ownerId, id, { amount: 10000000n, basis: { test: true }, isActionable: true });
    return id;
  });
  primary = await run(async (tx, p) => {
    const view = await accountSplitView(tx, p.ownerId);
    return (await splitReserveAccount(tx, p.ownerId, { primaryBalance: "0", version: view.version, externalComponents: [] }, now())).primaryAccountId;
  });
  await run((tx, p) => recordOtherEvent(tx, p.ownerId, { direction: "INCOME", accountId: owner.accountIds.daily, amount: "100000", businessDate: businessDateOf(now()) }, now()));
});
afterAll(async () => {
  await clients.admin`truncate fintrack.app_owner cascade`;
  if (user) await clients.authAdmin.auth.admin.deleteUser(user.id);
  await closeClients(clients);
});

it("suggests Utama after a split while preserving Tabungan as the savings account", async () => {
  const suggestions = await run((tx, p) => transferSuggestions(tx, p.ownerId));
  expect(suggestions.find((s) => s.kind === "DANA")?.route.destinationAccountId).toBe(primary);
  expect((await targets()).find((t) => t.id === target)?.route.destinationAccountId).toBe(primary);
  expect(await run((tx, p) => recordingContext(tx, p.ownerId))).toMatchObject({
    reserveAccountId: owner.accountIds.reserve, transferDestinationAccountId: primary,
  });
});

it("fulfills the existing target on DANA to Utama and counts savings only on the second hop", async () => {
  await run((tx, p) => recordTransfer(tx, p.ownerId, {
    sourceAccountId: owner.accountIds.daily, destinationAccountId: primary, amount: "100000", externalComponents: [], businessDate: businessDateOf(now()), cutoverDayAnswer: "NOT_IN_OPENING",
  }, now()));
  expect((await targets()).find((t) => t.id === target)).toMatchObject({ linked: "100000", remaining: "0", progress: "FULLY_TRANSFERRED" });
  const report = () => run((tx, p) => monthReport(tx, p.ownerId, businessDateOf(now()).slice(0, 7), "corrected", now()));
  expect((await report()).reserve).toMatchObject({ accountId: owner.accountIds.reserve, grossSaved: "0" });
  await run((tx, p) => recordTransfer(tx, p.ownerId, {
    sourceAccountId: primary, destinationAccountId: owner.accountIds.reserve, amount: "100000", externalComponents: [], businessDate: businessDateOf(now()), cutoverDayAnswer: "NOT_IN_OPENING",
  }, now()));
  expect((await report()).reserve.grossSaved).toBe("100000");
  expect((await targets()).find((t) => t.id === target)?.linked).toBe("100000");
});

const snapshot = async () => (await clients.admin.unsafe<{ snapshot: RoutingSnapshot; fingerprint: string; financial_fingerprint: string }[]>(routingSnapshotSql))[0];

it("repairs a legacy unlinked transfer using metadata only, with a stale-plan guard and an idempotent result", async () => {
  // Simulate the old release: a reserve target and an already-posted transfer to Utama.
  await clients.admin`update fintrack.transfer_target_version set basis = basis - 'transferDestinationAccountId' where target_id = ${target}`;
  await clients.admin`select pg_sleep(0.005)`;
  const posted = await run((tx, p) => postLedgerEntry(tx, p.ownerId, transferDraft({
    sourceAccountId: owner.accountIds.daily, destinationAccountId: primary,
  }, 10000000n, [], businessDateOf(now())), { now: now(), cutoverDayAnswer: "NOT_IN_OPENING" }));
  const beforeBalances = await run((tx, p) => accountBalances(tx, p.ownerId));
  if (!posted.recorded) throw new Error("Expected the legacy transfer to be recorded");
  const before = await snapshot();
  const plan = planRoutingRepair(before.snapshot);
  expect(plan.versions).toHaveLength(1);
  expect(plan.allocations).toEqual([{ id: expect.any(String), entryId: posted.entryId, targetId: target, amount: "10000000" }]);
  const sql = routingRepairSql(plan, before.fingerprint, before.financial_fingerprint);
  await clients.admin.unsafe(sql);
  const after = await snapshot();
  expect(after.financial_fingerprint).toBe(before.financial_fingerprint);
  expect(after.snapshot.entries).toEqual(before.snapshot.entries);
  expect(after.snapshot.legs).toEqual(before.snapshot.legs);
  expect(await run((tx, p) => accountBalances(tx, p.ownerId))).toEqual(beforeBalances);
  expect(planRoutingRepair(after.snapshot)).toMatchObject({ versions: [], allocations: [] });
  expect((await targets()).find((t) => t.id === target)).toMatchObject({ route: { destinationAccountId: primary }, linked: "100000", progress: "FULLY_TRANSFERRED" });
  await expect(clients.admin.unsafe(sql)).rejects.toThrow("Routing repair snapshot is stale");
  await clients.admin`rollback`;
});

it("keeps historical contexts and routing metadata when a legacy target is recalculated or closed", async () => {
  const before = (await targets()).find((t) => t.id === target)!;
  await run(async (tx, p) => {
    const route = { sourceAccountId: owner.accountIds.daily, ...await transferDestination(tx, p.ownerId) };
    const existing = (await routeTargets(tx, p.ownerId, route)).find((t) => t.id === target)!;
    expect(await ensureTarget(tx, p.ownerId, { contextType: "DANA_SETTLEMENT", contextKey: existing.contextKey, contextOrder: existing.contextOrder }, route)).toBe(target);
    await createTargetVersion(tx, p.ownerId, target, { amount: 10000001n, basis: { recalculated: true }, isActionable: true });
    await closeTarget(tx, p.ownerId, target);
  });
  const after = (await targets()).find((t) => t.id === target)!;
  expect(after.route).toEqual(before.route);
  expect(after.progress).toBe("CLOSED");
  expect(after.version?.basis).toMatchObject({ transferDestinationAccountId: primary, recalculated: true });
  expect((await targets()).filter((t) => t.contextKey === before.contextKey)).toHaveLength(1);
});

it("allocates only personal cents for a mixed BCA transfer to Utama", async () => {
  const id = await run(async (tx, p) => {
    const route = { sourceAccountId: owner.accountIds.monthly, ...await transferDestination(tx, p.ownerId) };
    const id = await ensureTarget(tx, p.ownerId, { contextType: "BCA_CYCLE", contextKey: "2026-08", contextOrder: "2026-08" }, route);
    await createTargetVersion(tx, p.ownerId, id, { amount: 10000001n, basis: {}, isActionable: true });
    return id;
  });
  const [subject] = await clients.admin`select subject_id from fintrack.external_holding where id = ${owner.dosenHoldingId}`;
  await run((tx, p) => recordTransfer(tx, p.ownerId, {
    sourceAccountId: owner.accountIds.monthly, destinationAccountId: primary, amount: "150000.04", externalComponents: [{ subjectId: subject.subject_id, amount: "50000.03" }], businessDate: businessDateOf(now()), cutoverDayAnswer: "NOT_IN_OPENING",
  }, now()));
  expect((await targets()).find((t) => t.id === id)).toMatchObject({ linked: "100000.01", progress: "FULLY_TRANSFERRED" });
  const balances = await run((tx, p) => accountBalances(tx, p.ownerId));
  expect(balances.accounts.find((a) => a.id === primary)).toMatchObject({ physical: "150000.04", personal: "100000.01", external: "50000.03" });
});

it("preserves targets completed before splitting and finds their original context without duplicating it", async () => {
  owner = await resetWithConfirmedFixture(clients, user.id, "2026-08-02T20:00:00+07:00");
  const key = randomUUID();
  const id = await run(async (tx, p) => {
    const route = { sourceAccountId: owner.accountIds.monthly, destinationAccountId: owner.accountIds.reserve };
    const id = await ensureTarget(tx, p.ownerId, { contextType: "BCA_CYCLE", contextKey: key, contextOrder: "2026-08" }, route);
    await createTargetVersion(tx, p.ownerId, id, { amount: 10000000n, basis: { historical: true }, isActionable: true });
    await recordTransfer(tx, p.ownerId, { ...route, amount: "100000", externalComponents: [], businessDate: businessDateOf(now()) }, now());
    return id;
  });
  const versions = await clients.admin`select * from fintrack.transfer_target_version where target_id = ${id} order by id`;
  await run(async (tx, p) => {
    const view = await accountSplitView(tx, p.ownerId);
    await splitReserveAccount(tx, p.ownerId, { primaryBalance: "0", version: view.version, externalComponents: [] }, now());
    const route = { sourceAccountId: owner.accountIds.monthly, ...await transferDestination(tx, p.ownerId) };
    expect(await ensureTarget(tx, p.ownerId, { contextType: "BCA_CYCLE", contextKey: key, contextOrder: "2026-08" }, route)).toBe(id);
  });
  expect(await clients.admin`select * from fintrack.transfer_target_version where target_id = ${id} order by id`).toEqual(versions);
  expect((await targets()).find((t) => t.id === id)).toMatchObject({ route: { destinationAccountId: owner.accountIds.reserve }, progress: "FULLY_TRANSFERRED" });
});
