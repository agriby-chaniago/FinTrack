// Synthetic browser/preview fixture: 1.5m personal cash, 431,999.93 external,
// 200k AI already paid, and one pending 100k AI charge. No production data.
import { businessDateOf } from "@/lib/business-time";
import { createSubscription, listMonthlyCycles, resolveOccurrence } from "@/server/application/monthly";
import { createTargetVersion, ensureTarget } from "@/server/application/transfers";

import { asOwner, resetWithConfirmedFixture, type TestClients } from "./owner";

export async function resetAiBudgetFixture(clients: TestClients, userId: string, now = new Date()) {
  const today = businessDateOf(now);
  const current = today.slice(0, 7);
  const previousEnd = new Date(new Date(`${current}-01T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
  const owner = await resetWithConfirmedFixture(clients, userId, `${previousEnd}T20:00:00+07:00`, (draft) => {
    draft.accounts[1].physicalBalance = "1391999.93";
  });
  await asOwner(clients.runtime, userId, async (tx, p) => {
    await createSubscription(tx, p.ownerId, { name: "AI berikutnya", expectedDay: 28, expectedAmount: "100000", includeCurrentCycle: true }, now);
    const cycle = (await listMonthlyCycles(tx, p.ownerId, now)).find((c) => c.cycleKey === current)!;
    await resolveOccurrence(tx, p.ownerId, "MONTHLY_INCOME", cycle.income!.occurrenceId, { outcome: "CONFIRMED", actualDate: today, actualAmount: "750000" }, now);
    await resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", cycle.obligations.find((o) => o.name === "Langganan")!.occurrenceId, { outcome: "CONFIRMED", actualDate: today, actualAmount: "200000" }, now);
    await resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", cycle.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "CONFIRMED", actualDate: today, actualAmount: "10000" }, now);
  });
  const oldTargetId = await asOwner(clients.runtime, userId, async (tx, p) => {
    const id = await ensureTarget(tx, p.ownerId, { contextType: "BCA_CYCLE", contextKey: previousEnd.slice(0, 7), contextOrder: previousEnd.slice(0, 7) }, { sourceAccountId: owner.accountIds.monthly, destinationAccountId: owner.accountIds.reserve });
    await createTargetVersion(tx, p.ownerId, id, { amount: 52230700n, basis: { personalBalanceAtReadiness: "1022307", currentCycleEarlyFulfillment: "0", priorOutstandingAtReadiness: "0", retainedFloorUsed: "500000", frozenOn: previousEnd }, isActionable: true });
    return id;
  });
  return { owner, oldTargetId };
}
