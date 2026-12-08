import { createHash } from "node:crypto";

/**
 * Rendezvous (highest-random-weight) hashing (ADR-0005): every contact has a stable preference
 * order over pairs, so a recipient keeps seeing the same From domain across campaigns, and
 * adding/removing a pair only moves the contacts whose top choice changed (~1/N).
 * When the preferred pair is full for the day, the message overflows to the next pair.
 */
function score(contactId: string, pairId: string): bigint {
  return createHash("sha1").update(`${contactId}:${pairId}`).digest().readBigUInt64BE(0);
}

export function pairPreference(contactId: string, pairIds: readonly string[]): string[] {
  return [...pairIds]
    .map((id) => ({ id, s: score(contactId, id) }))
    .sort((a, b) => (a.s === b.s ? a.id.localeCompare(b.id) : a.s > b.s ? -1 : 1))
    .map((p) => p.id);
}

export interface Assignable {
  id: string;
  contactId: string;
}

export interface Assignment {
  /** pairId → message ids */
  byPair: Map<string, string[]>;
  /** messages with no capacity left on any eligible pair */
  unassigned: string[];
}

/** Assigns each message to its first-preference pair that still has capacity. */
export function assignPairs(
  items: readonly Assignable[],
  capacity: ReadonlyMap<string, number>,
): Assignment {
  const remaining = new Map(capacity);
  const pairIds = [...capacity.keys()];
  const byPair = new Map<string, string[]>();
  const unassigned: string[] = [];
  for (const item of items) {
    const pair = pairPreference(item.contactId, pairIds).find((p) => (remaining.get(p) ?? 0) > 0);
    if (!pair) {
      unassigned.push(item.id);
      continue;
    }
    remaining.set(pair, (remaining.get(pair) ?? 0) - 1);
    byPair.set(pair, [...(byPair.get(pair) ?? []), item.id]);
  }
  return { byPair, unassigned };
}
