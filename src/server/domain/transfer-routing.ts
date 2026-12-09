import { createHash } from "node:crypto";

/** Stable identity established by the original account split; never rename this namespace. */
export function primaryAccountIdFor(ownerId: string, reserveId: string): string {
  const bytes = createHash("sha256").update(`fintrack:reserve-primary:v1:${ownerId}:${reserveId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function targetDestination(basis: unknown): string | null {
  if (!basis || typeof basis !== "object" || !("transferDestinationAccountId" in basis)) return null;
  return typeof basis.transferDestinationAccountId === "string" ? basis.transferDestinationAccountId : null;
}

/** Input order is the target's chronological order. Money always stays in minor units. */
export function allocateOldestFirst(targets: readonly { id: string; remaining: bigint }[], personal: bigint) {
  let left = personal;
  const allocations: { targetId: string; amount: bigint }[] = [];
  for (const target of targets) {
    const amount = target.remaining < left ? target.remaining : left;
    if (amount > 0n) allocations.push({ targetId: target.id, amount });
    left -= amount;
    if (left === 0n) break;
  }
  return { allocations, left };
}
