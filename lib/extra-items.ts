/**
 * Other-section item types, validation and quotation-line builders (Stage 40 Batch 4, S40-D4/D5/D7/D8). PURE.
 * No Prisma dependency. ExtraItem is the shape stored in Project.extraItems JSONB.
 *
 * Q-D48: no price field on any row (the user sets prices via the existing PATCH .../quotation/lines path).
 * S40-D4: at most 50 rows; INVENTORY rows require an active org item; FREE rows require a valid unit.
 * S40-D7: Refresh carries over typed prices by stable key (INVENTORY by code, FREE by id).
 */
import { centsToFixed } from "@/lib/money";
import { isMeasurementUnit, MEASUREMENT_UNIT_LIST } from "@/lib/units";
import { itemQuantity } from "@/lib/materials/resolve";
import { amountCents, buildLine, carryOverLine, lineCents, withNullPrice } from "@/lib/quotation/lines";
import type { PriceInfo, QuotationLine } from "@/lib/quotation/types";

// ─── Stored types ────────────────────────────────────────────────────────────

export interface ExtraItemInventory {
  id: string;
  kind: "INVENTORY";
  code: string;
  quantity: number;
}

export interface ExtraItemFree {
  id: string;
  kind: "FREE";
  name: string;
  quantity: number;
  unit: string;
}

export type ExtraItem = ExtraItemInventory | ExtraItemFree;

/** GET response shape: INVENTORY rows include name and unit from the InventoryItem. */
export type EnrichedExtraItem =
  | (ExtraItemInventory & { itemName: string; itemUnit: string })
  | ExtraItemFree;

// ─── Validation ──────────────────────────────────────────────────────────────

const MAX_ROWS = 50;
const MAX_NAME_LENGTH = 120;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns ExtraItem[] or an error string (400). */
export function parseExtraItemsInput(raw: unknown[]): ExtraItem[] | string {
  if (!Array.isArray(raw)) return "extraItems must be an array";
  if (raw.length > MAX_ROWS) return `extraItems must have at most ${MAX_ROWS} rows`;

  const inventoryCodes = new Set<string>();
  const rowIds = new Set<string>();
  const out: ExtraItem[] = [];

  for (let i = 0; i < raw.length; i++) {
    const r = raw[i] as Record<string, unknown>;
    if (typeof r !== "object" || r === null || Array.isArray(r)) {
      return `extraItems[${i}]: must be an object`;
    }
    // Q-D48: price key is never allowed
    if ("price" in r) {
      return `extraItems[${i}]: field 'price' is not allowed on Other items (Q-D48)`;
    }
    if (r.kind !== "INVENTORY" && r.kind !== "FREE") {
      return `extraItems[${i}]: kind must be "INVENTORY" or "FREE"`;
    }

    // S40-D4: id must be UUID-shaped when provided; otherwise the server assigns one.
    // A non-UUID id is refused (not silently replaced) to prevent collisions with other ids.
    let id: string;
    if (r.id !== undefined && r.id !== null) {
      if (typeof r.id !== "string" || !UUID_RE.test(r.id)) {
        return `extraItems[${i}]: id must be a UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)`;
      }
      id = r.id;
    } else {
      id = crypto.randomUUID();
    }
    if (rowIds.has(id)) {
      return `extraItems[${i}]: duplicate row id "${id}"`;
    }
    rowIds.add(id);

    if (r.kind === "INVENTORY") {
      if (typeof r.code !== "string" || r.code.trim() === "") {
        return `extraItems[${i}]: INVENTORY row requires a non-empty code`;
      }
      const code = r.code.trim();
      if (inventoryCodes.has(code)) {
        return `extraItems[${i}]: duplicate INVENTORY code "${code}"`;
      }
      inventoryCodes.add(code);
      if (typeof r.quantity !== "number" || r.quantity <= 0) {
        return `extraItems[${i}]: quantity must be a positive number`;
      }
      if (!hasAtMost3Decimals(r.quantity)) {
        return `extraItems[${i}]: quantity must have at most 3 decimal places`;
      }
      out.push({ id, kind: "INVENTORY", code, quantity: r.quantity as number });
    } else {
      // FREE
      if (typeof r.name !== "string" || r.name.trim() === "") {
        return `extraItems[${i}]: FREE row requires a non-empty name`;
      }
      const name = r.name.trim();
      if (name.length > MAX_NAME_LENGTH) {
        return `extraItems[${i}]: name must be at most ${MAX_NAME_LENGTH} characters`;
      }
      if (typeof r.quantity !== "number" || r.quantity <= 0) {
        return `extraItems[${i}]: quantity must be a positive number`;
      }
      if (!hasAtMost3Decimals(r.quantity)) {
        return `extraItems[${i}]: quantity must have at most 3 decimal places`;
      }
      if (!isMeasurementUnit(r.unit)) {
        return `extraItems[${i}]: unit must be one of ${MEASUREMENT_UNIT_LIST}`;
      }
      out.push({ id, kind: "FREE", name, quantity: r.quantity as number, unit: r.unit });
    }
  }

  return out;
}

function hasAtMost3Decimals(n: number): boolean {
  const s = String(n);
  const dot = s.indexOf(".");
  if (dot < 0) return true;
  return s.length - dot - 1 <= 3;
}

/** Cast stored JSONB to ExtraItem[] without validating (the data was written by parseExtraItemsInput). */
export function parseStoredExtraItems(raw: unknown): ExtraItem[] {
  if (!Array.isArray(raw)) return [];
  return raw as ExtraItem[];
}

/** INVENTORY rows only, as { code, name: code } for the missingPrices check. */
export function extractInventoryOtherCodes(raw: unknown[]): Array<{ code: string; name: string }> {
  const items = parseStoredExtraItems(raw);
  return items.filter((e): e is ExtraItemInventory => e.kind === "INVENTORY").map((e) => ({ code: e.code, name: e.code }));
}

// ─── Quotation-line builders ──────────────────────────────────────────────────

export type InventoryItemData = {
  name: string;
  unit: string;
  perUnitQuantity: number;
  soldInWholePacks: boolean;
};

function inventorySrc(row: ExtraItemInventory, item: InventoryItemData | undefined) {
  if (item) {
    return {
      code: row.code,
      name: item.name,
      slot: "OTHER",
      unit: item.unit,
      perUnitQuantity: item.perUnitQuantity,
      quantity: itemQuantity(row.quantity, item.perUnitQuantity, item.soldInWholePacks, item.unit),
    };
  }
  // Defensive: item was deactivated after the PUT
  return {
    code: row.code,
    name: row.code,
    slot: "OTHER",
    unit: "pieces",
    perUnitQuantity: 1,
    quantity: row.quantity,
  };
}

function freeSrc(row: ExtraItemFree) {
  return {
    code: "",
    name: row.name,
    slot: "OTHER",
    unit: row.unit,
    perUnitQuantity: 1,
    quantity: row.quantity,
  };
}

/**
 * Build Other-section quotation lines from extra items (S40-D4/D5, Batch 4).
 * INVENTORY rows use itemQuantity rounding (same as material-list); FREE rows use the raw quantity.
 * Both get source:"OTHER" and key: row.id (stable key for PATCH .../quotation/lines, S40-D6).
 */
export function buildOtherLines(
  items: ExtraItem[],
  inventory: Map<string, InventoryItemData>,
  prices: ReadonlyMap<string, PriceInfo>,
): QuotationLine[] {
  return items.map((row) => {
    if (row.kind === "INVENTORY") {
      const src = inventorySrc(row, inventory.get(row.code));
      const p = prices.get(row.code);
      return { ...buildLine(src, p), key: row.id, source: "OTHER" as const };
    } else {
      const src = freeSrc(row);
      return { ...buildLine(src, undefined), key: row.id, source: "OTHER" as const };
    }
  });
}

/**
 * Refresh Other-section lines (S40-D7): match INVENTORY rows by code, FREE rows by id (key).
 * A null-priced INVENTORY line that now has a price takes it; a fully priced line keeps its stored price.
 * A FREE line keeps its typed price (carry-over via key match).
 */
export function refreshOtherLines(
  items: ExtraItem[],
  existingLines: ReadonlyArray<QuotationLine>,
  inventory: Map<string, InventoryItemData>,
  prices: ReadonlyMap<string, PriceInfo>,
  currencyChanged: boolean,
): QuotationLine[] {
  // Build carry-over maps only when currency is unchanged
  const keptByCode = new Map<string, QuotationLine>();
  const keptByKey = new Map<string, QuotationLine>();
  if (!currencyChanged) {
    for (const l of existingLines) {
      if (l.source !== "OTHER") continue;
      if (l.code !== "" && !keptByCode.has(l.code)) keptByCode.set(l.code, l);
      if (l.key && l.code === "" && !keptByKey.has(l.key)) keptByKey.set(l.key, l);
    }
  }

  return items.map((row) => {
    if (row.kind === "INVENTORY") {
      const src = inventorySrc(row, inventory.get(row.code));
      const kept = keptByCode.get(row.code);
      const p = prices.get(row.code);
      return { ...carryOverLine(src, kept, p), key: row.id, source: "OTHER" as const };
    } else {
      const src = freeSrc(row);
      const kept = keptByKey.get(row.id);
      // FREE lines are always null-ranged; carry over typed unitPrice if present
      if (kept && kept.unitPrice !== null && !currencyChanged) {
        const unitCents = lineCents(kept.unitPrice);
        const amount = centsToFixed(amountCents(src.quantity, unitCents));
        return { ...withNullPrice(src), unitPrice: kept.unitPrice, amount, key: row.id, source: "OTHER" as const };
      }
      return { ...buildLine(src, undefined), key: row.id, source: "OTHER" as const };
    }
  });
}
