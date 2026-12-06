/**
 * Stage 42a B0 (S42a-11): the one shared read of the org's active formula set for `exactKeys`.
 * Reused by the Catalog combination check (and by B2's drawer note). An org with no assigned set gets an empty map,
 * which means "no exactKeys check" (today's result).
 */
import { prisma } from "@/lib/prisma";
import { exactKeySetsBySlot } from "@/lib/formula-set/exact-keys";
import type { FormulaSetBody } from "@/lib/summary/types";

export async function loadActiveExactKeys(organizationId: string): Promise<Map<string, string[][]>> {
  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { activeFormulaSet: { select: { body: true } } },
  });
  const body = org?.activeFormulaSet?.body as unknown as FormulaSetBody | undefined;
  return exactKeySetsBySlot(body ?? null);
}
