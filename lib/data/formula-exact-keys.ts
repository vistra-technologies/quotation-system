/**
 * Stage 42a B0 (S42a-11): the one shared read of the org's active formula set for `exactKeys`.
 * Reused by the Catalog combination check (and by B2's drawer note). An org with no assigned set gets an empty map,
 * which means "no exactKeys check" (today's result).
 *
 * B2 (D1): `loadActiveFormulaSetInfo` is the same single read plus the set's name and version, for the Inventory
 * page's "Not billed" note. `loadActiveExactKeys` delegates to it.
 */
import { prisma } from "@/lib/prisma";
import { exactKeySetsBySlot } from "@/lib/formula-set/exact-keys";
import type { FormulaSetBody } from "@/lib/summary/types";

export interface ActiveFormulaSetInfo {
  name: string;
  version: number;
  exactKeys: Map<string, string[][]>;
}

/** The org's active formula set (name, version, exactKeys by slot), or null when no set is assigned. */
export async function loadActiveFormulaSetInfo(organizationId: string): Promise<ActiveFormulaSetInfo | null> {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { activeFormulaSet: { select: { name: true, version: true, body: true } } },
  });
  const set = org?.activeFormulaSet;
  if (!set) return null;
  const body = set.body as unknown as FormulaSetBody | undefined;
  return { name: set.name, version: set.version, exactKeys: exactKeySetsBySlot(body ?? null) };
}

export async function loadActiveExactKeys(organizationId: string): Promise<Map<string, string[][]>> {
  const info = await loadActiveFormulaSetInfo(organizationId);
  return info?.exactKeys ?? new Map();
}
