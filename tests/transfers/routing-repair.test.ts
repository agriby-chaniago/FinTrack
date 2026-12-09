import { expect, it } from "vitest";
import { planRoutingRepair, type RoutingSnapshot } from "../../scripts/repair-transfer-routing-plan";
import { primaryAccountIdFor } from "@/server/domain/transfer-routing";

function fixture(): RoutingSnapshot {
  const owner = "00000000-0000-4000-8000-000000000001";
  const reserve = "00000000-0000-4000-8000-000000000002";
  const primary = primaryAccountIdFor(owner, reserve);
  return {
    owners: [owner], reserveId: reserve, accounts: [{ id: reserve, is_active: true }, { id: primary, is_active: true }], sources: ["source"],
    targets: [{ id: "target", source_account_id: "source", destination_account_id: reserve, context_order: "2026-12-06", created_at: "2026-12-06T01:00:00Z" }],
    versions: [{ id: "version", target_id: "target", amount_minor: "10000000", basis: {}, is_actionable: true, superseded_by_id: null, created_at: "2026-12-06T01:00:00Z" }],
    allocations: [],
    entries: [{ id: "entry", kind: "TRANSFER", event_class: "PERSONAL_TRANSFER", effective_business_date: "2026-12-09", recorded_at: "2026-12-09T01:00:00Z", correction_role: null, corrects_entry_id: null }],
    legs: [{ entry_id: "entry", account_id: "source", physical_effect_minor: "-10000000", external_effect_minor: "0" }, { entry_id: "entry", account_id: primary, physical_effect_minor: "10000000", external_effect_minor: "0" }],
  };
}

it("does not backfill a transfer recorded before the target became ready", () => {
  const data = fixture();
  data.versions[0].created_at = "2026-12-10T01:00:00Z";
  expect(planRoutingRepair(data).allocations).toEqual([]);
});

it("ignores reversed transfers and entries already associated with a target", () => {
  const data = fixture();
  data.entries.push({ ...data.entries[0], id: "reversal", correction_role: "REVERSAL", corrects_entry_id: "entry" });
  expect(planRoutingRepair(data).allocations).toEqual([]);
  data.entries.pop();
  data.allocations.push({ entry_id: "entry", target_id: "target", magnitude_minor: "1", sign: 1 });
  expect(planRoutingRepair(data).allocations).toEqual([]);
});

it("keeps completed historical targets and their versions unchanged", () => {
  const data = fixture();
  data.allocations.push({ entry_id: "old-entry", target_id: "target", magnitude_minor: "10000000", sign: 1 });
  expect(planRoutingRepair(data)).toMatchObject({ versions: [], allocations: [] });
});

it("uses exact minor units beyond the JavaScript safe integer range and excludes external money", () => {
  const data = fixture();
  data.versions[0].amount_minor = "90071992547409931";
  data.legs[0] = { ...data.legs[0], physical_effect_minor: "-90071992547409998", external_effect_minor: "-67" };
  data.legs[1] = { ...data.legs[1], physical_effect_minor: "90071992547409998", external_effect_minor: "67" };
  expect(planRoutingRepair(data).allocations).toEqual([{ id: expect.any(String), entryId: "entry", targetId: "target", amount: "90071992547409931" }]);
});

it("allocates oldest outstanding targets first and leaves historical surplus unallocated", () => {
  const data = fixture();
  data.targets.push({ ...data.targets[0], id: "later", context_order: "2026-12-07" });
  data.versions[0].amount_minor = "3000000";
  data.versions.push({ ...data.versions[0], id: "later-version", target_id: "later", amount_minor: "4000000" });
  expect(planRoutingRepair(data).allocations.map((a) => [a.targetId, a.amount])).toEqual([["target", "3000000"], ["later", "4000000"]]);
});
