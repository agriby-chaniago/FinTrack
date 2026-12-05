import type { MinorUnits } from "@/lib/money";

export type AiBudgetCycle = {
  cycleKey: string;
  limit: MinorUnits;
  spent: MinorUnits;
  pendingSubscriptions: number;
  pendingBankFees: number;
};

/** Real personal cash covers allowances; unused resolved cash can prepare the next month. */
export function aiBudgetPosition(
  cycles: readonly AiBudgetCycle[],
  currentCycle: string,
  personal: MinorUnits,
  next: { limit: MinorUnits; reserve: boolean },
) {
  const positions = cycles.filter((cycle) => cycle.cycleKey <= currentCycle).map((cycle) => {
    const remaining = cycle.limit > cycle.spent ? cycle.limit - cycle.spent : 0n;
    const overrun = cycle.spent > cycle.limit ? cycle.spent - cycle.limit : 0n;
    // A resolved current allowance joins next month's reserve instead of being held twice.
    const released = (cycle.cycleKey < currentCycle || next.reserve) && cycle.pendingSubscriptions === 0 && cycle.pendingBankFees === 0;
    const held = released ? 0n : remaining;
    return { ...cycle, remaining, overrun, released, held };
  });
  const nextHeld = next.reserve ? next.limit : 0n;
  const held = positions.reduce((sum, cycle) => sum + cycle.held, nextHeld);
  const available = personal > held ? personal - held : 0n;
  const shortfall = held > personal ? held - personal : 0n;
  const bankFeePending = positions.some((cycle) => cycle.pendingBankFees > 0);
  const exhaustedWithPending = positions.some((cycle) => cycle.pendingSubscriptions > 0 && cycle.remaining === 0n);
  return { positions, nextHeld, held, available, shortfall, bankFeePending, exhaustedWithPending };
}
