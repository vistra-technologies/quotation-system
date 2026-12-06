/**
 * Stage 42a B2 (S42a-11, S42a-12): the "Not billed" note of the Inventory drawer. PURE and client-safe.
 *
 * An item is not billed through the active formula set when it has at least one Matches row and its row key set
 * equals none of the `exactKeys` lists of its type (order irrelevant, the same equality as
 * `inventoryCombinationIssues`). No lists for the type (the slot has a formula without exactKeys, or no formula) or
 * no assigned set means no note. With several lists the closest one (fewest missing plus not used) is named.
 */
export interface BillGap {
  /** The list the item is closest to. */
  ex: string[];
  /** Keys the list needs that the item has no row for. */
  missing: string[];
  /** Row keys the list does not use. */
  extra: string[];
}

export function billGap(rowKeys: ReadonlyArray<string>, exactKeyLists: ReadonlyArray<ReadonlyArray<string>> | null | undefined): BillGap | null {
  const keys = [...new Set(rowKeys.filter((k) => k !== ""))];
  if (keys.length === 0 || !exactKeyLists || exactKeyLists.length === 0) return null;
  let best: BillGap | null = null;
  for (const list of exactKeyLists) {
    const missing = list.filter((k) => !keys.includes(k));
    const extra = keys.filter((k) => !list.includes(k));
    if (missing.length === 0 && extra.length === 0) return null;
    if (!best || missing.length + extra.length < best.missing.length + best.extra.length) {
      best = { ex: [...list], missing, extra };
    }
  }
  return best;
}
