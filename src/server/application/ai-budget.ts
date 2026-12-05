// Budget plans are non-financial. Personal cash covers reserves; confirmed
// subscriptions supply spending. Reading never creates plans or ledger entries.
import { and, eq, isNotNull } from "drizzle-orm";

import { businessDateOf, cycleKeyOf, nextCycleKey } from "@/lib/business-time";
import { parseIdrDecimal, toIdrDecimal } from "@/lib/money";
import type { OwnerTx } from "@/server/db/owner";
import { monthlyAccountSetting, monthlyAiBudget } from "@/server/db/schema/onboarding";
import { aiBudgetPosition } from "@/server/domain/ai-budget";
import { cyclesBetween, lastDayOfCycle } from "@/server/domain/monthly";

import type { CycleView } from "./monthly";

type BudgetSetting = Pick<typeof monthlyAccountSetting.$inferSelect, "accountId" | "aiBudgetMonthlyMinor" | "aiBudgetFirstCycle">;

/** Only mutations call this: preserve each month's limit before settings change. */
export async function syncAiBudgetPlans(tx: OwnerTx, ownerId: string, now: Date): Promise<void> {
  const settings = await tx.select().from(monthlyAccountSetting)
    .where(and(eq(monthlyAccountSetting.ownerId, ownerId), isNotNull(monthlyAccountSetting.aiBudgetMonthlyMinor)));
  if (settings.length === 0) return;
  const plans = await tx.select().from(monthlyAiBudget).where(eq(monthlyAiBudget.ownerId, ownerId));
  const existing = new Set(plans.map((plan) => `${plan.accountId}:${plan.cycleKey}`));
  const current = cycleKeyOf(businessDateOf(now));
  const missing = settings.flatMap((setting) => cyclesBetween(setting.aiBudgetFirstCycle!, current)
    .filter((cycleKey) => !existing.has(`${setting.accountId}:${cycleKey}`))
    .map((cycleKey) => ({ ownerId, accountId: setting.accountId, cycleKey, amountMinor: setting.aiBudgetMonthlyMinor! })));
  if (missing.length) await tx.insert(monthlyAiBudget).values(missing).onConflictDoNothing();
}

/** One set query for all enabled accounts; cycles already loaded by the page are reused. */
export async function aiBudgetViews(tx: OwnerTx, ownerId: string, settings: BudgetSetting[], cycles: CycleView[], now: Date) {
  const enabled = settings.filter((setting) => setting.aiBudgetMonthlyMinor !== null && setting.aiBudgetFirstCycle !== null);
  if (enabled.length === 0) return new Map<string, AiBudgetView>();
  const plans = await tx.select().from(monthlyAiBudget).where(eq(monthlyAiBudget.ownerId, ownerId));
  const today = businessDateOf(now);
  const current = cycleKeyOf(today);
  const following = nextCycleKey(current);
  const atMonthEnd = today === `${current}-${lastDayOfCycle(current)}`;
  const views = new Map<string, AiBudgetView>();
  for (const setting of enabled) {
    // Missing plans are projected without writes, including skipped months with pending bills.
    const saved = plans.filter((plan) => plan.accountId === setting.accountId);
    const limits = new Map(saved.map((plan) => [plan.cycleKey, plan.amountMinor]));
    for (const key of cyclesBetween(setting.aiBudgetFirstCycle!, current)) {
      if (!limits.has(key)) limits.set(key, setting.aiBudgetMonthlyMinor!);
    }
    const periods = [...limits].filter(([key]) => key >= setting.aiBudgetFirstCycle! && key <= current).map(([cycleKey, limit]) => {
      const cycle = cycles.find((candidate) => candidate.accountId === setting.accountId && candidate.cycleKey === cycleKey);
      const subscriptions = cycle?.obligations.filter((obligation) => obligation.kind === "SUBSCRIPTION") ?? [];
      return {
        cycleKey, limit,
        spent: subscriptions.reduce((sum, obligation) => sum + (obligation.actual ? parseIdrDecimal(obligation.actual.amount) : 0n), 0n),
        pendingSubscriptions: subscriptions.filter((obligation) => obligation.status === "PENDING").length,
        pendingBankFees: cycle?.obligations.filter((obligation) => obligation.kind === "BANK_FEE" && obligation.status === "PENDING").length ?? 0,
      };
    });
    const income = cycles.find((cycle) => cycle.accountId === setting.accountId && cycle.cycleKey === current)?.income;
    const reservingNext = atMonthEnd || (income?.status === "CONFIRMED" && income.actual !== null);
    const nextLimit = limits.get(following) ?? setting.aiBudgetMonthlyMinor!;
    const position = aiBudgetPosition(periods, current, 0n, { limit: nextLimit, reserve: reservingNext });
    const latest = position.positions.find((period) => period.cycleKey === current)!;
    const priorBlocked = cycles.some((cycle) => cycle.accountId === setting.accountId && cycle.cycleKey < setting.aiBudgetFirstCycle! &&
      (cycle.income?.status === "PENDING" || cycle.obligations.some((obligation) => obligation.status === "PENDING")));
    views.set(setting.accountId, {
      cycleKey: current, limit: toIdrDecimal(latest.limit), spent: toIdrDecimal(latest.spent),
      remaining: toIdrDecimal(latest.remaining), currentHeld: toIdrDecimal(latest.held),
      nextCycleKey: following, nextLimit: toIdrDecimal(nextLimit), nextHeld: toIdrDecimal(position.nextHeld), reservingNext,
      held: toIdrDecimal(position.held), carryHeld: toIdrDecimal(position.held - latest.held - position.nextHeld),
      pendingSubscriptions: latest.pendingSubscriptions,
      overrun: toIdrDecimal(latest.overrun),
      blockedReason: priorBlocked ? "PRIOR_CYCLE_PENDING" : position.bankFeePending ? "BANK_FEE_PENDING" : position.exhaustedWithPending ? "BUDGET_EXHAUSTED" : null,
    });
  }
  return views;
}

export type AiBudgetView = {
  cycleKey: string; limit: string; spent: string; remaining: string; currentHeld: string;
  nextCycleKey: string; nextLimit: string; nextHeld: string; reservingNext: boolean;
  held: string; carryHeld: string; pendingSubscriptions: number; overrun: string;
  blockedReason: "PRIOR_CYCLE_PENDING" | "BANK_FEE_PENDING" | "BUDGET_EXHAUSTED" | null;
};

export type AiBudgetAdvice = Omit<AiBudgetView, "blockedReason"> & {
  available: string; shortfall: string;
  /** Coverage from real personal cash, independent of the current income's status. */
  funded: boolean;
  blockedReason: AiBudgetView["blockedReason"] | "BALANCE_DISCREPANCY";
};
