import type { MinorUnits } from "@/lib/money";

export type AiBudgetCycle = {
  cycleKey: string;
  limit: MinorUnits;
  funded: boolean;
  spent: MinorUnits;
  pendingSubscriptions: number;
  pendingBankFees: number;
};

/** Independent envelopes: a new month's budget never consumes the preceding one. */
export function aiBudgetPosition(cycles: readonly AiBudgetCycle[], currentCycle: string, personal: MinorUnits) {
  const positions = cycles.filter((cycle) => cycle.cycleKey <= currentCycle).map((cycle) => {
    const remaining = cycle.limit > cycle.spent ? cycle.limit - cycle.spent : 0n;
    const overrun = cycle.spent > cycle.limit ? cycle.spent - cycle.limit : 0n;
    // Even when every planned charge is resolved early, keep the allowance until month end.
    const released = cycle.cycleKey < currentCycle && cycle.pendingSubscriptions === 0 && cycle.pendingBankFees === 0;
    const held = cycle.funded && !released ? remaining : 0n;
    return { ...cycle, remaining, overrun, released, held };
  });
  const held = positions.reduce((sum, cycle) => sum + cycle.held, 0n);
  const available = personal > held ? personal - held : 0n;
  const shortfall = held > personal ? held - personal : 0n;
  const bankFeePending = positions.some((cycle) => cycle.pendingBankFees > 0);
  const exhaustedWithPending = positions.some((cycle) => cycle.funded && cycle.pendingSubscriptions > 0 && cycle.remaining === 0n);
  return { positions, held, available, shortfall, bankFeePending, exhaustedWithPending };
}
