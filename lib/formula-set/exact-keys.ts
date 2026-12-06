/**
 * Stage 42a B0 (S42a-11): which `materialMatch.exactKeys` lists apply to an item type (ComponentType code).
 *
 * PURE: type-only imports. A slot is listed only when it has at least one `materialMatch` formula AND every such
 * formula declares `exactKeys`. If any formula of the slot has no `exactKeys` the engine would still bill a subset
 * item through it (Stage 37 behaviour), so the slot is omitted and callers fall back to the old result.
 */
import type { FormulaSetBody } from "@/lib/summary/types";

export function exactKeySetsBySlot(body: FormulaSetBody | null | undefined): Map<string, string[][]> {
  const out = new Map<string, string[][]>();
  const omitted = new Set<string>();
  for (const f of body?.formulas ?? []) {
    if (!f.materialMatch) continue;
    const slot = f.slot;
    const keys = f.materialMatch.exactKeys;
    if (!Array.isArray(keys) || keys.length === 0) {
      omitted.add(slot);
      continue;
    }
    const list = out.get(slot) ?? [];
    list.push([...keys]);
    out.set(slot, list);
  }
  for (const slot of omitted) out.delete(slot);
  return out;
}
