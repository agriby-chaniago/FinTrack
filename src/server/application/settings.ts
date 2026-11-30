// Pengaturan: workflow settings that are data, never provider-name rules.
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { businessDateOf, cycleKeyOf } from "@/lib/business-time";
import { parseIdrDecimal, toIdrDecimal } from "@/lib/money";
import { ApiError } from "@/server/api/errors";
import { nonNegativeAmount } from "@/server/api/schemas";
import type { OwnerTx } from "@/server/db/owner";
import { account, monthlyAccountSetting, monthlyAiBudget, ownerSetting } from "@/server/db/schema/onboarding";

import { requireActiveCashAccounts } from "./accounts";
import { syncAiBudgetPlans } from "./ai-budget";
import { lockLedger } from "./ledger";

export async function getSettings(tx: OwnerTx, ownerId: string) {
  const [setting] = await tx.select().from(ownerSetting).where(eq(ownerSetting.ownerId, ownerId));
  const floors = await tx
    .select({ accountId: monthlyAccountSetting.accountId, floor: monthlyAccountSetting.retainedBalanceFloorMinor, budget: monthlyAccountSetting.aiBudgetMonthlyMinor, first: monthlyAccountSetting.aiBudgetFirstCycle, name: account.displayName })
    .from(monthlyAccountSetting)
    .innerJoin(account, eq(account.id, monthlyAccountSetting.accountId))
    .where(eq(monthlyAccountSetting.ownerId, ownerId));
  return {
    defaultSpecialSourceAccountId: setting?.defaultSpecialSourceAccountId ?? null,
    reserveAccountId: setting?.reserveAccountId ?? null,
    retainedFloors: floors.map((row) => ({ accountId: row.accountId, accountName: row.name, retainedBalanceFloor: toIdrDecimal(row.floor), aiBudgetMonthly: row.budget === null ? null : toIdrDecimal(row.budget), aiBudgetFirstCycle: row.first })),
  };
}

export const settingsSchema = z.object({
  defaultSpecialSourceAccountId: z.uuid().optional(),
  retainedFloor: z.object({ accountId: z.uuid(), amount: nonNegativeAmount }).optional(),
  aiBudget: z.object({ accountId: z.uuid(), amount: nonNegativeAmount }).optional(),
});

/**
 * The floor change applies only to targets frozen later; existing targets keep
 * the floor they used (PRD). The default special-expense source must be active.
 */
export async function updateSettings(tx: OwnerTx, ownerId: string, input: z.infer<typeof settingsSchema>, now: Date = new Date()): Promise<void> {
  if (input.aiBudget) {
    await lockLedger(tx, ownerId);
    const [setting] = await tx.select().from(monthlyAccountSetting).where(and(eq(monthlyAccountSetting.ownerId, ownerId), eq(monthlyAccountSetting.accountId, input.aiBudget.accountId)));
    if (!setting) throw new ApiError("NOT_FOUND");
    await syncAiBudgetPlans(tx, ownerId, now);
    const current = cycleKeyOf(businessDateOf(now));
    const amount = parseIdrDecimal(input.aiBudget.amount);
    await tx.update(monthlyAccountSetting).set({ aiBudgetMonthlyMinor: amount, aiBudgetFirstCycle: setting.aiBudgetFirstCycle ?? current, updatedAt: now })
      .where(and(eq(monthlyAccountSetting.ownerId, ownerId), eq(monthlyAccountSetting.accountId, setting.accountId)));
    await syncAiBudgetPlans(tx, ownerId, now);
    await tx.update(monthlyAiBudget).set({ amountMinor: amount, updatedAt: now })
      .where(and(eq(monthlyAiBudget.ownerId, ownerId), eq(monthlyAiBudget.accountId, setting.accountId), eq(monthlyAiBudget.cycleKey, current)));
  }
  if (input.defaultSpecialSourceAccountId) {
    await requireActiveCashAccounts(tx, ownerId, [input.defaultSpecialSourceAccountId]);
    await tx.update(ownerSetting).set({ defaultSpecialSourceAccountId: input.defaultSpecialSourceAccountId, updatedAt: new Date() }).where(eq(ownerSetting.ownerId, ownerId));
  }
  if (input.retainedFloor) {
    const updated = await tx
      .update(monthlyAccountSetting)
      .set({ retainedBalanceFloorMinor: parseIdrDecimal(input.retainedFloor.amount), updatedAt: new Date() })
      .where(and(eq(monthlyAccountSetting.ownerId, ownerId), eq(monthlyAccountSetting.accountId, input.retainedFloor.accountId)))
      .returning({ accountId: monthlyAccountSetting.accountId });
    if (updated.length === 0) throw new ApiError("NOT_FOUND");
  }
}
