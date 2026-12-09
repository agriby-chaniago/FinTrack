// Operator-only metadata repair. No financial table is written by this module.
import { randomUUID } from "node:crypto";
import { allocateOldestFirst, primaryAccountIdFor, targetDestination } from "../src/server/domain/transfer-routing.ts";

export type RoutingSnapshot = {
  owners: string[];
  reserveId: string | null;
  accounts: { id: string; is_active: boolean }[];
  sources: string[];
  targets: { id: string; source_account_id: string; destination_account_id: string; context_order: string; created_at: string }[];
  versions: { id: string; target_id: string; amount_minor: string; basis: Record<string, unknown>; is_actionable: boolean; superseded_by_id: string | null; created_at: string }[];
  allocations: { entry_id: string; target_id: string; magnitude_minor: string; sign: number }[];
  entries: { id: string; kind: string; event_class: string; effective_business_date: string; recorded_at: string; correction_role: string | null; corrects_entry_id: string | null }[];
  legs: { entry_id: string; account_id: string; physical_effect_minor: string; external_effect_minor: string }[];
};
export type RoutingRepairPlan = {
  ownerId: string;
  primaryId: string;
  versions: { id: string; previousId: string; targetId: string; amount: string; basis: Record<string, unknown> }[];
  allocations: { id: string; entryId: string; targetId: string; amount: string }[];
};

/** Single consistent snapshot, with every monetary value serialized as a string. */
export const routingSnapshotSql = `with owner_scope as (select id from fintrack.app_owner), data as (
  select jsonb_build_object(
    'owners', coalesce((select jsonb_agg(id order by id) from owner_scope), '[]'),
    'reserveId', (select reserve_account_id from fintrack.owner_setting where owner_id in (select id from owner_scope)),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'is_active', is_active) order by id) from fintrack.account where owner_id in (select id from owner_scope)), '[]'),
    'sources', coalesce((select jsonb_agg(account_id order by account_id) from (
      select account_id from fintrack.daily_income_rule where owner_id in (select id from owner_scope)
      union select account_id from fintrack.monthly_income_rule where owner_id in (select id from owner_scope)
    ) sources), '[]'),
    'targets', coalesce((select jsonb_agg(to_jsonb(t) order by id) from fintrack.transfer_target t where owner_id in (select id from owner_scope)), '[]'),
    'versions', coalesce((select jsonb_agg(to_jsonb(v) || jsonb_build_object('amount_minor', amount_minor::text) order by id) from fintrack.transfer_target_version v where owner_id in (select id from owner_scope)), '[]'),
    'allocations', coalesce((select jsonb_agg(to_jsonb(a) || jsonb_build_object('magnitude_minor', magnitude_minor::text) order by id) from fintrack.transfer_allocation a where owner_id in (select id from owner_scope)), '[]'),
    'entries', coalesce((select jsonb_agg(to_jsonb(e) order by id) from fintrack.ledger_entry e where owner_id in (select id from owner_scope)), '[]'),
    'legs', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('physical_effect_minor', physical_effect_minor::text, 'external_effect_minor', external_effect_minor::text) order by id) from fintrack.ledger_leg l where owner_id in (select id from owner_scope)), '[]')
  ) as snapshot
) select snapshot, md5(snapshot::text) as fingerprint,
  md5(jsonb_build_array(snapshot->'entries', snapshot->'legs')::text) as financial_fingerprint from data`;

export function planRoutingRepair(snapshot: RoutingSnapshot): RoutingRepairPlan {
  if (snapshot.owners.length !== 1 || !snapshot.reserveId) throw new Error("Expected one confirmed owner");
  const ownerId = snapshot.owners[0];
  const primaryId = primaryAccountIdFor(ownerId, snapshot.reserveId);
  if (!snapshot.accounts.some((a) => a.id === primaryId && a.is_active)) throw new Error("Active split primary account not found");
  const plan: RoutingRepairPlan = { ownerId, primaryId, versions: [], allocations: [] };
  const linked = new Map<string, bigint>();
  for (const a of snapshot.allocations) linked.set(a.target_id, (linked.get(a.target_id) ?? 0n) + BigInt(a.sign) * BigInt(a.magnitude_minor));
  const targets = snapshot.targets.filter((t) => snapshot.sources.includes(t.source_account_id) && [primaryId, snapshot.reserveId].includes(t.destination_account_id))
    .sort((a, b) => a.context_order.localeCompare(b.context_order) || Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id))
    .flatMap((target) => {
      const version = snapshot.versions.find((v) => v.target_id === target.id && !v.superseded_by_id);
      const total = linked.get(target.id) ?? 0n;
      const remaining = version ? BigInt(version.amount_minor) - (total > 0n ? total : 0n) : 0n;
      if (!version?.is_actionable || remaining <= 0n) return [];
      if (target.destination_account_id !== primaryId && targetDestination(version.basis) !== primaryId) {
        plan.versions.push({ id: randomUUID(), previousId: version.id, targetId: target.id, amount: version.amount_minor, basis: { ...version.basis, transferDestinationAccountId: primaryId } });
      }
      return [{ ...target, remaining }];
    });
  const reversed = new Set(snapshot.entries.filter((e) => e.correction_role === "REVERSAL").map((e) => e.corrects_entry_id));
  const entries = snapshot.entries.filter((e) => e.kind === "TRANSFER" && e.event_class === "PERSONAL_TRANSFER" && e.correction_role !== "REVERSAL" && !reversed.has(e.id) && !snapshot.allocations.some((a) => a.entry_id === e.id))
    .sort((a, b) => a.effective_business_date.localeCompare(b.effective_business_date) || Date.parse(a.recorded_at) - Date.parse(b.recorded_at) || a.id.localeCompare(b.id));
  for (const entry of entries) {
    const legs = snapshot.legs.filter((l) => l.entry_id === entry.id);
    const sourceIds = [...new Set(legs.filter((l) => BigInt(l.physical_effect_minor) < 0n).map((l) => l.account_id))];
    const destinationIds = [...new Set(legs.filter((l) => BigInt(l.physical_effect_minor) > 0n).map((l) => l.account_id))];
    if (sourceIds.length !== 1 || destinationIds.length !== 1 || destinationIds[0] !== primaryId || !snapshot.sources.includes(sourceIds[0])) continue;
    const personal = legs.filter((l) => l.account_id === primaryId).reduce((sum, l) => sum + BigInt(l.physical_effect_minor) - BigInt(l.external_effect_minor), 0n);
    if (personal <= 0n) continue;
    const eligible = targets.filter((t) => t.source_account_id === sourceIds[0] && snapshot.versions
      .filter((v) => v.target_id === t.id && Date.parse(v.created_at) <= Date.parse(entry.recorded_at))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0]?.is_actionable);
    for (const allocation of allocateOldestFirst(eligible, personal).allocations) {
      plan.allocations.push({ id: randomUUID(), entryId: entry.id, targetId: allocation.targetId, amount: allocation.amount.toString() });
      targets.find((t) => t.id === allocation.targetId)!.remaining -= allocation.amount;
    }
  }
  return plan;
}

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Advisory lock + snapshot guard prevents stale plans and duplicate application. */
export function routingRepairSql(plan: RoutingRepairPlan, fingerprint: string, financialFingerprint: string): string {
  if (!/^[a-f0-9]{32}$/.test(fingerprint) || !/^[a-f0-9]{32}$/.test(financialFingerprint)) throw new Error("Invalid snapshot fingerprint");
  const statements = ["begin;", "set local lock_timeout = '5s';", "set local statement_timeout = '60s';", `select pg_advisory_xact_lock(hashtextextended(${literal(`fintrack.ledger:${plan.ownerId}`)}, 0));`,
    `do $guard$ begin if (select fingerprint from (${routingSnapshotSql}) checked) <> ${literal(fingerprint)} then raise exception 'Routing repair snapshot is stale'; end if; end $guard$;`];
  for (const version of plan.versions) {
    statements.push(
      `update fintrack.transfer_target_version set superseded_by_id = ${literal(version.id)}::uuid where owner_id = ${literal(plan.ownerId)}::uuid and id = ${literal(version.previousId)}::uuid and superseded_by_id is null;`,
      `insert into fintrack.transfer_target_version (id, owner_id, target_id, amount_minor, basis, is_actionable, supersedes_id) values (${literal(version.id)}::uuid, ${literal(plan.ownerId)}::uuid, ${literal(version.targetId)}::uuid, ${literal(version.amount)}::bigint, ${literal(JSON.stringify(version.basis))}::jsonb, true, ${literal(version.previousId)}::uuid);`,
    );
  }
  for (const allocation of plan.allocations) statements.push(
    `insert into fintrack.transfer_allocation (id, owner_id, entry_id, target_id, magnitude_minor, sign) values (${literal(allocation.id)}::uuid, ${literal(plan.ownerId)}::uuid, ${literal(allocation.entryId)}::uuid, ${literal(allocation.targetId)}::uuid, ${literal(allocation.amount)}::bigint, 1);`,
  );
  statements.push(`do $guard$ begin if (select financial_fingerprint from (${routingSnapshotSql}) checked) <> ${literal(financialFingerprint)} then raise exception 'Financial history changed'; end if; end $guard$;`, "commit;");
  return statements.join("\n");
}
