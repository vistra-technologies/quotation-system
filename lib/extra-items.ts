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

export const MAX_ROWS = 50;
const MAX_NAME_LENGTH = 120;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = <T>(error: string): ParseResult<T> => ({ ok: false, error });

/** null when `q` is a valid quantity: a number above 0 with at most 3 decimals (Q-D66, every unit). */
function quantityError(q: unknown): string | null {
  if (typeof q !== "number" || !Number.isFinite(q) || q <= 0) return "quantity must be a positive number";
  if (!hasAtMost3Decimals(q)) return "quantity must have at most 3 decimal places";
  return null;
}

function nameError(n: unknown): string | null {
  if (typeof n !== "string" || n.trim() === "") return "name must be a non-empty text";
  if (n.trim().length > MAX_NAME_LENGTH) return `name must be at most ${MAX_NAME_LENGTH} characters`;
  return null;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw);
}

/**
 * POST body of one new Other row (both route families, Stage 41 D1). `id` is optional (a UUID, else the server
 * assigns one). Q-D48: a `price` key is refused; `unitPrice` is read by the quotation route only (`allowUnitPrice`),
 * on the Summary family it is refused like `price`, so no price can ever reach `extraItems`.
 */
export function parseNewRow(raw: unknown, allowUnitPrice: boolean): ParseResult<ExtraItem> {
  if (!isRecord(raw)) return fail("Body must be a JSON object");
  if ("price" in raw) return fail("field 'price' is not allowed on Other items (Q-D48)");
  if ("unitPrice" in raw && !allowUnitPrice) return fail("field 'unitPrice' is not allowed here (Q-D48)");
  if (raw.kind !== "INVENTORY" && raw.kind !== "FREE") return fail('kind must be "INVENTORY" or "FREE"');

  let id: string;
  if (raw.id !== undefined && raw.id !== null) {
    // A non-UUID id is refused (not silently replaced) to prevent collisions with other ids.
    if (typeof raw.id !== "string" || !UUID_RE.test(raw.id)) return fail("id must be a UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)");
    id = raw.id;
  } else {
    id = crypto.randomUUID();
  }

  const qErr = quantityError(raw.quantity);
  if (raw.kind === "INVENTORY") {
    if (typeof raw.code !== "string" || raw.code.trim() === "") return fail("INVENTORY row requires a non-empty code");
    if (qErr) return fail(qErr);
    return { ok: true, value: { id, kind: "INVENTORY", code: raw.code.trim(), quantity: raw.quantity as number } };
  }
  const nErr = nameError(raw.name);
  if (nErr) return fail(`FREE row: ${nErr}`);
  if (qErr) return fail(qErr);
  if (!isMeasurementUnit(raw.unit)) return fail(`unit must be one of ${MEASUREMENT_UNIT_LIST}`);
  return { ok: true, value: { id, kind: "FREE", name: (raw.name as string).trim(), quantity: raw.quantity as number, unit: raw.unit } };
}

/** The fields a PATCH may change. An Inventory row accepts `quantity` only (checked against the row in `applyPatch`). */
export interface RowPatch {
  quantity?: number;
  name?: string;
  unit?: string;
}

/**
 * PATCH body of one Other row. At least one of quantity, name, unit (or, on the quotation family, `unitPrice`:
 * `hasUnitPrice`) must be present; unknown keys are refused so a typo cannot silently change nothing.
 */
export function parseRowPatch(raw: unknown, allowUnitPrice: boolean, hasUnitPrice: boolean): ParseResult<RowPatch> {
  if (!isRecord(raw)) return fail("Body must be a JSON object");
  if ("price" in raw) return fail("field 'price' is not allowed on Other items (Q-D48)");
  if ("unitPrice" in raw && !allowUnitPrice) return fail("field 'unitPrice' is not allowed here (Q-D48)");
  const unknownKey = Object.keys(raw).find((k) => !["quantity", "name", "unit", "unitPrice"].includes(k));
  if (unknownKey) return fail(`Unknown field: ${unknownKey}`);
  const patch: RowPatch = {};
  if (raw.quantity !== undefined) {
    const e = quantityError(raw.quantity);
    if (e) return fail(e);
    patch.quantity = raw.quantity as number;
  }
  if (raw.name !== undefined) {
    const e = nameError(raw.name);
    if (e) return fail(e);
    patch.name = (raw.name as string).trim();
  }
  if (raw.unit !== undefined) {
    if (!isMeasurementUnit(raw.unit)) return fail(`unit must be one of ${MEASUREMENT_UNIT_LIST}`);
    patch.unit = raw.unit;
  }
  if (Object.keys(patch).length === 0 && !hasUnitPrice) return fail("Send at least one field to change");
  return { ok: true, value: patch };
}

function hasAtMost3Decimals(n: number): boolean {
  const s = String(n);
  const dot = s.indexOf(".");
  if (dot < 0) return true;
  return s.length - dot - 1 <= 3;
}

/** Cast stored JSONB to ExtraItem[] without validating (the data was written by the row parsers). */
export function parseStoredExtraItems(raw: unknown): ExtraItem[] {
  if (!Array.isArray(raw)) return [];
  return raw as ExtraItem[];
}

// ─── Pure list operations (Stage 41, S41-2) ──────────────────────────────────

export type ListOpFailure = "full" | "duplicateCode" | "duplicateId" | "rowNotFound" | "invalidPatch";
export type ListOpResult = { ok: true; items: ExtraItem[]; row: ExtraItem | null } | { ok: false; reason: ListOpFailure; error: string };

/** Append one row: at most 50 rows, an Inventory code at most once (D4), a row id at most once. */
export function addRow(items: ReadonlyArray<ExtraItem>, row: ExtraItem): ListOpResult {
  if (items.length >= MAX_ROWS) return { ok: false, reason: "full", error: `Other can hold at most ${MAX_ROWS} items` };
  if (items.some((e) => e.id === row.id)) return { ok: false, reason: "duplicateId", error: `duplicate row id "${row.id}"` };
  if (row.kind === "INVENTORY" && items.some((e) => e.kind === "INVENTORY" && e.code === row.code)) {
    return { ok: false, reason: "duplicateCode", error: `Item code ${row.code} is already in Other.` };
  }
  return { ok: true, items: [...items, row], row };
}

/** Change one row in place (code and kind never change; an Inventory row takes a quantity only). */
export function editRow(items: ReadonlyArray<ExtraItem>, rowId: string, patch: RowPatch): ListOpResult {
  const i = items.findIndex((e) => e.id === rowId);
  if (i < 0) return { ok: false, reason: "rowNotFound", error: "Row not found" };
  const cur = items[i];
  let next: ExtraItem;
  if (cur.kind === "INVENTORY") {
    if (patch.name !== undefined || patch.unit !== undefined) {
      return { ok: false, reason: "invalidPatch", error: "An Inventory row can change its quantity only" };
    }
    next = { ...cur, quantity: patch.quantity ?? cur.quantity };
  } else {
    next = { ...cur, name: patch.name ?? cur.name, quantity: patch.quantity ?? cur.quantity, unit: patch.unit ?? cur.unit };
  }
  return { ok: true, items: items.map((e, j) => (j === i ? next : e)), row: next };
}

/** Drop one row. */
export function removeRow(items: ReadonlyArray<ExtraItem>, rowId: string): ListOpResult {
  if (!items.some((e) => e.id === rowId)) return { ok: false, reason: "rowNotFound", error: "Row not found" };
  return { ok: true, items: items.filter((e) => e.id !== rowId), row: null };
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
  // Defensive: item was deactivated after the row was added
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
      return { ...buildLine(src, p), key: row.id, source: "OTHER" as const, sourceQuantity: row.quantity };
    } else {
      const src = freeSrc(row);
      return { ...buildLine(src, undefined), key: row.id, source: "OTHER" as const, sourceQuantity: row.quantity };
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
      return { ...carryOverLine(src, kept, p), key: row.id, source: "OTHER" as const, sourceQuantity: row.quantity };
    } else {
      const src = freeSrc(row);
      const kept = keptByKey.get(row.id);
      // FREE lines are always null-ranged; carry over typed unitPrice if present
      if (kept && kept.unitPrice !== null && !currencyChanged) {
        const unitCents = lineCents(kept.unitPrice);
        const amount = centsToFixed(amountCents(src.quantity, unitCents));
        return { ...withNullPrice(src), unitPrice: kept.unitPrice, amount, key: row.id, source: "OTHER" as const, sourceQuantity: row.quantity };
      }
      return { ...buildLine(src, undefined), key: row.id, source: "OTHER" as const, sourceQuantity: row.quantity };
    }
  });
}

// ─── Single-row quotation line operations (Stage 41, S41-1) ───────────────────

/**
 * The line of ONE row, built like Refresh does (S40-D7): an existing line keeps its typed price and stored range and
 * takes the new quantity; no line yet means priced at the current Inventory price in the quotation currency (L6), or
 * null-priced. The caller passes prices loaded in the QUOTATION currency.
 */
export function lineForRow(
  row: ExtraItem,
  existing: QuotationLine | undefined,
  inventory: Map<string, InventoryItemData>,
  prices: ReadonlyMap<string, PriceInfo>,
): QuotationLine {
  return refreshOtherLines([row], existing ? [existing] : [], inventory, prices, false)[0];
}

/** True for the Other line of row `rowId`. */
export function isOtherLineOf(line: Pick<QuotationLine, "source" | "key">, rowId: string): boolean {
  return line.source === "OTHER" && line.key === rowId;
}

/** Replace the row's Other line in place, or append it after the last line when there is none. */
export function upsertOtherLine(lines: ReadonlyArray<QuotationLine>, line: QuotationLine): QuotationLine[] {
  const i = lines.findIndex((l) => isOtherLineOf(l, line.key ?? ""));
  return i < 0 ? [...lines, line] : lines.map((l, j) => (j === i ? line : l));
}

/** Drop the row's Other line. */
export function removeOtherLine(lines: ReadonlyArray<QuotationLine>, rowId: string): QuotationLine[] {
  return lines.filter((l) => !isOtherLineOf(l, rowId));
}

// ─── Items changed: content comparison (Stage 41, S41-3, L5) ──────────────────

/**
 * True when the quotation's Other lines differ from the project's rows: a row without a line, a line without a row,
 * or a different kind, code (Inventory) or name and unit (custom), or the quantity as typed on the Summary
 * (`sourceQuantity`). A quotation holding any Other line WITHOUT `sourceQuantity` (written before Stage 41) cannot be
 * compared: it returns `legacyFlag`, the Stage 40 rule (`extraItemsUpdatedAt > quantitiesAt`), until the next Refresh
 * writes the key.
 */
export function isOtherItemsChanged(
  items: ReadonlyArray<ExtraItem>,
  lines: ReadonlyArray<QuotationLine>,
  legacyFlag: boolean,
): boolean {
  const other = lines.filter((l) => l.source === "OTHER");
  if (other.some((l) => l.sourceQuantity === undefined)) return legacyFlag;
  if (other.length !== items.length) return true;
  const byKey = new Map<string, QuotationLine>();
  for (const l of other) byKey.set(l.key ?? "", l);
  if (byKey.size !== other.length) return true;
  for (const row of items) {
    const l = byKey.get(row.id);
    if (!l) return true;
    if (l.sourceQuantity !== row.quantity) return true;
    if (row.kind === "INVENTORY") {
      if (l.code !== row.code) return true;
    } else if (l.code !== "" || l.name !== row.name || l.unit !== row.unit) {
      return true;
    }
  }
  return false;
}
