/**
 * Stage 42a B3: the "From Inventory" picks the Catalog editor offers (M2 / Q-D87).
 *
 * PURE: type-only imports, no Prisma (same discipline as `lib/inventory-link.ts`).
 * Source rule (G7), per `inventoryLinked` dropdown/radio field of one ComponentType:
 *   - code field (not a Matches row key): the codes of ACTIVE items whose `partKey` is the field key;
 *   - Matches field (key in `matchKeys`): the distinct `rows[key]` values over ACTIVE items.
 * No parent filter (Q-D87): the same picks are offered under every parent value. Codes only, no names.
 */
import type { FieldEntry } from "@/lib/types/field-entry";
import type { MatchRowItem } from "@/lib/inventory-link";

const CHOICE_TYPES = new Set(["dropdown", "radio"]);

/** An item as the picks see it: its code, Part key, Matches rows and whether it is active. */
export interface PickItem {
  code: string;
  partKey: string | null;
  active: boolean;
  rows: Readonly<Record<string, string>>;
}

function byNumericAware(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Picks per linked choice field key. A field with no linked flag, or of another input type, gets no entry. */
export function inventoryPicksOf(
  fields: ReadonlyArray<Pick<FieldEntry, "key" | "type" | "inventoryLinked">>,
  items: ReadonlyArray<PickItem>,
  matchKeys: ReadonlySet<string>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const active = items.filter((i) => i.active);
  for (const f of fields) {
    if (f.inventoryLinked !== true || !CHOICE_TYPES.has(f.type)) continue;
    const found = new Set<string>();
    if (matchKeys.has(f.key)) {
      for (const it of active) {
        const v = it.rows[f.key];
        if (typeof v === "string" && v.trim() !== "") found.add(v.trim());
      }
    } else {
      for (const it of active) if (it.partKey === f.key && it.code.trim() !== "") found.add(it.code);
    }
    out[f.key] = [...found].sort(byNumericAware);
  }
  return out;
}

/** The distinct (active, rows) pairs, so the payload stays small however many items share a combination. */
export function dedupeMatchRows(items: ReadonlyArray<MatchRowItem>): MatchRowItem[] {
  const seen = new Set<string>();
  const out: MatchRowItem[] = [];
  for (const it of items) {
    const key = JSON.stringify([it.active, Object.entries(it.rows).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ active: it.active, rows: { ...it.rows } });
  }
  return out;
}
