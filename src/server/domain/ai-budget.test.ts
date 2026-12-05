import { describe, expect, it } from "vitest";
import { parseIdrDecimal as rp } from "@/lib/money";
import { aiBudgetPosition, type AiBudgetCycle } from "./ai-budget";

const cycle = (changes: Partial<AiBudgetCycle> = {}): AiBudgetCycle => ({ cycleKey: "2026-11", limit: rp("700000"), spent: rp("200000"), pendingSubscriptions: 1, pendingBankFees: 0, ...changes });
const next = { limit: rp("700000"), reserve: false };

describe("monthly AI budget", () => {
  it("protects only the unspent allowance, excluding the old transfer target", () => {
    expect(aiBudgetPosition([cycle()], "2026-11", rp("1500000"), next)).toMatchObject({ held: rp("500000"), available: rp("1000000"), shortfall: 0n });
  });
  it("retains the current allowance before preparing next month and releases resolved older allowances", () => {
    expect(aiBudgetPosition([cycle({ pendingSubscriptions: 0 })], "2026-11", rp("500000"), next).held).toBe(rp("500000"));
    expect(aiBudgetPosition([cycle({ pendingSubscriptions: 0 })], "2026-12", rp("500000"), next).available).toBe(rp("500000"));
  });
  it("holds an unresolved older envelope alongside the current month", () => {
    const result = aiBudgetPosition([cycle(), cycle({ cycleKey: "2026-12", spent: 0n })], "2026-12", rp("1500000"), next);
    expect(result).toMatchObject({ held: rp("1200000"), available: rp("300000") });
  });
  it("reserves the new month from existing personal cash without waiting for that month's income", () => {
    const result = aiBudgetPosition([cycle({ pendingSubscriptions: 0 }), cycle({ cycleKey: "2026-12", spent: 0n })], "2026-12", rp("1504147"), next);
    expect(result).toMatchObject({ held: rp("700000"), available: rp("804147"), nextHeld: 0n });
  });
  it("reuses a resolved 500k remainder toward the next 700k instead of reserving both", () => {
    const result = aiBudgetPosition([cycle({ pendingSubscriptions: 0 })], "2026-11", rp("1250000"), { ...next, reserve: true });
    expect(result).toMatchObject({ held: rp("700000"), nextHeld: rp("700000"), available: rp("550000") });
    expect(result.positions[0]).toMatchObject({ remaining: rp("500000"), held: 0n, released: true });
  });
  it("keeps an unresolved current allowance separate when preparing the next month", () => {
    const closing = aiBudgetPosition([cycle()], "2026-11", rp("1250000"), { ...next, reserve: true });
    const opening = aiBudgetPosition([cycle(), cycle({ cycleKey: "2026-12", spent: 0n })], "2026-12", rp("1250000"), next);
    expect(closing).toMatchObject({ held: rp("1200000"), nextHeld: rp("700000"), available: rp("50000") });
    expect(opening.held).toBe(closing.held);
    expect(opening.available).toBe(closing.available);
  });
  it("reports a shortfall when carried cash cannot cover the next month's reserve", () => {
    const result = aiBudgetPosition([cycle({ pendingSubscriptions: 0 })], "2026-11", rp("500000"), { ...next, reserve: true });
    expect(result).toMatchObject({ held: rp("700000"), available: 0n, shortfall: rp("200000") });
  });
  it("retains exact cents and reports a real shortfall without inventing cash", () => {
    const result = aiBudgetPosition([cycle({ spent: rp("136784.03") })], "2026-11", rp("500000.01"), next);
    expect(result).toMatchObject({ held: rp("563215.97"), available: 0n, shortfall: rp("63215.96") });
  });
  it("exposes overspending and blocks automatic advice while charges remain", () => {
    const result = aiBudgetPosition([cycle({ spent: rp("800000") })], "2026-11", rp("100000"), next);
    expect(result.exhaustedWithPending).toBe(true);
    expect(result.positions[0].overrun).toBe(rp("100000"));
  });
});
