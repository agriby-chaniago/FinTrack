import { describe, expect, it } from "vitest";
import { parseIdrDecimal as rp } from "@/lib/money";
import { aiBudgetPosition, type AiBudgetCycle } from "./ai-budget";

const cycle = (changes: Partial<AiBudgetCycle> = {}): AiBudgetCycle => ({ cycleKey: "2026-11", limit: rp("700000"), spent: rp("200000"), funded: true, pendingSubscriptions: 1, pendingBankFees: 0, ...changes });

describe("monthly AI budget", () => {
  it("protects only the unspent allowance, excluding the old transfer target", () => {
    expect(aiBudgetPosition([cycle()], "2026-11", rp("1500000"))).toMatchObject({ held: rp("500000"), available: rp("1000000"), shortfall: 0n });
  });
  it("retains unspent allowance until the end of the calendar month", () => {
    expect(aiBudgetPosition([cycle({ pendingSubscriptions: 0 })], "2026-11", rp("500000")).held).toBe(rp("500000"));
    expect(aiBudgetPosition([cycle({ pendingSubscriptions: 0 })], "2026-12", rp("500000")).available).toBe(rp("500000"));
  });
  it("holds an unresolved older envelope alongside the newly funded month", () => {
    const result = aiBudgetPosition([cycle(), cycle({ cycleKey: "2026-12", spent: 0n })], "2026-12", rp("1500000"));
    expect(result).toMatchObject({ held: rp("1200000"), available: rp("300000") });
  });
  it("funds the next allowance only after actual income is confirmed", () => {
    const result = aiBudgetPosition([cycle({ pendingSubscriptions: 0 }), cycle({ cycleKey: "2026-12", spent: 0n, funded: false })], "2026-12", rp("500000"));
    expect(result).toMatchObject({ held: 0n, available: rp("500000") });
  });
  it("retains exact cents and reports a real shortfall without inventing cash", () => {
    const result = aiBudgetPosition([cycle({ spent: rp("136784.03") })], "2026-11", rp("500000.01"));
    expect(result).toMatchObject({ held: rp("563215.97"), available: 0n, shortfall: rp("63215.96") });
  });
  it("exposes overspending and blocks automatic advice when unfunded charges remain", () => {
    const result = aiBudgetPosition([cycle({ spent: rp("800000") })], "2026-11", rp("100000"));
    expect(result.exhaustedWithPending).toBe(true);
    expect(result.positions[0].overrun).toBe(rp("100000"));
  });
});
