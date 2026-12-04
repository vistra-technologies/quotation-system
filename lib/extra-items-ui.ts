/**
 * Pure logic behind the Summary "Other" section UI (Stage 40 Batch 5, M5; Q-D65, Q-D66). No React, no I/O,
 * client-safe. The server (`parseExtraItemsInput`) stays the authority; these helpers only mirror its rules so
 * Add and Save can be disabled with the M5 messages.
 */
import type { EnrichedExtraItem } from "@/lib/extra-items";

/** One row of GET .../extra-items/options (Q-D65): no price field exists on it. */
export interface PickerItem {
  code: string;
  name: string;
  unit: string;
  componentTypeId: string | null;
}

export const MAX_OTHER_ROWS = 50;
export const MAX_NAME_LENGTH = 120;

/** "4", "38.5", "0.125": above 0, at most 3 decimals (Q-D66, every unit). Separators are not accepted. */
export function parseQuantity(text: string): number | null {
  const t = text.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

export interface CustomForm {
  name: string;
  quantity: string;
  unit: string;
}

export interface CustomErrors {
  name: boolean;
  quantity: boolean;
  unit: boolean;
}

export function customErrors(f: CustomForm): CustomErrors {
  const name = f.name.trim();
  return { name: name.length < 1 || name.length > MAX_NAME_LENGTH, quantity: parseQuantity(f.quantity) === null, unit: f.unit === "" };
}

export function customValid(f: CustomForm): boolean {
  const e = customErrors(f);
  return !e.name && !e.quantity && !e.unit;
}

export interface PickerChip {
  /** "all", a ComponentType id, or "none" (items with no type, labelled "Shared" as in M5). */
  key: string;
  label: string;
  count: number;
}

/** Chips in M5 order: All, each type that has items (A to Z), then the no-type chip. */
export function pickerChips(items: PickerItem[], types: Array<{ id: string; name: string }>, sharedLabel: string, allLabel: string): PickerChip[] {
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.componentTypeId ?? "none", (counts.get(i.componentTypeId ?? "none") ?? 0) + 1);
  const chips: PickerChip[] = [{ key: "all", label: allLabel, count: items.length }];
  for (const t of [...types].sort((a, b) => a.name.localeCompare(b.name))) {
    const c = counts.get(t.id);
    if (c) chips.push({ key: t.id, label: t.name, count: c });
  }
  const none = counts.get("none");
  if (none) chips.push({ key: "none", label: sharedLabel, count: none });
  return chips;
}

/** Search on code or name (case-insensitive) within the selected chip. */
export function filterPicker(items: PickerItem[], q: string, chip: string): PickerItem[] {
  const needle = q.trim().toLowerCase();
  return items.filter((i) => {
    if (chip === "none" ? i.componentTypeId !== null : chip !== "all" && i.componentTypeId !== chip) return false;
    return needle === "" || `${i.code} ${i.name}`.toLowerCase().includes(needle);
  });
}

/** The PUT body rows from the stored list: enrichment fields (`itemName`, `itemUnit`) are dropped. */
export function toPutRows(rows: EnrichedExtraItem[]): unknown[] {
  return rows.map((r) =>
    r.kind === "INVENTORY"
      ? { id: r.id, kind: "INVENTORY", code: r.code, quantity: r.quantity }
      : { id: r.id, kind: "FREE", name: r.name, quantity: r.quantity, unit: r.unit },
  );
}

/** Display name and unit of a row (Inventory rows read them from the item). */
export function rowName(r: EnrichedExtraItem): string {
  return r.kind === "INVENTORY" ? r.itemName : r.name;
}
export function rowUnit(r: EnrichedExtraItem): string {
  return r.kind === "INVENTORY" ? r.itemUnit : r.unit;
}
