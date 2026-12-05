/**
 * Unit AC1 (Stage 40 Batch 4): pure functions in lib/extra-items.ts, lib/quotation/lines.ts
 * (repriceLines with Other lines), lib/quotation/meta.ts (isItemsChanged), and
 * lib/quotation/totals.ts (totals include Other lines).
 *
 * Tests:
 *   - parseNewRow / parseRowPatch / addRow / editRow / removeRow (Stage 41, D1): the row rules of both route families
 *   - buildOtherLines: INVENTORY pack conversion; FREE line shape (code "", null price)
 *   - refreshOtherLines: carry-over by code (INVENTORY) and by key (FREE); null-to-priced;
 *     no-range-to-range; currency-change drops carry-over
 *   - repriceLines: Other INVENTORY line keeps key and source (CRITICAL fix); FREE Other line
 *     (no price) is left untouched
 *   - computeTotals: Other-section priced lines are summed in linesTotal; a null-priced Other
 *     line makes totals incomplete
 *   - isItemsChanged: null-to-false, equal-to-false, after-to-true
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { addRow, buildOtherLines, editRow, parseNewRow, parseRowPatch, refreshOtherLines, removeRow, type ExtraItem, type InventoryItemData } from "../../lib/extra-items";
import { repriceLines } from "../../lib/quotation/lines";
import { computeTotals } from "../../lib/quotation/totals";
import { isItemsChanged } from "../../lib/quotation/meta";
import type { PriceInfo, QuotationLine } from "../../lib/quotation/types";

// ─── parseNewRow ──────────────────────────────────────────────────────────────

const U1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const U2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const U3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const inv = (id: string, code: string, quantity = 1): ExtraItem => ({ id, kind: "INVENTORY", code, quantity });
const free = (id: string, name: string, quantity = 1, unit = "pieces"): ExtraItem => ({ id, kind: "FREE", name, quantity, unit });

function err(r: { ok: boolean }): string {
  assert.equal(r.ok, false);
  return (r as { ok: false; error: string }).error;
}

test("parseNewRow: price key is refused on both families (Q-D48)", () => {
  assert.match(err(parseNewRow({ kind: "FREE", name: "x", quantity: 1, unit: "pieces", price: "1.00" }, true)), /price/);
  assert.match(err(parseNewRow({ kind: "FREE", name: "x", quantity: 1, unit: "pieces", price: "1.00" }, false)), /price/);
});

test("parseNewRow: unitPrice is refused on the Summary family and ignored on the quotation family", () => {
  const body = { kind: "FREE", name: "x", quantity: 1, unit: "pieces", unitPrice: "5.00" };
  assert.match(err(parseNewRow(body, false)), /unitPrice/);
  const r = parseNewRow(body, true);
  assert.equal(r.ok, true);
  // the stored row never carries a price key
  assert.deepEqual(Object.keys((r as { ok: true; value: ExtraItem }).value).sort(), ["id", "kind", "name", "quantity", "unit"]);
});

test("parseNewRow: unknown kind, non-object body", () => {
  assert.match(err(parseNewRow({ kind: "CUSTOM", name: "x", quantity: 1 }, false)), /kind/);
  assert.match(err(parseNewRow([], false)), /object/);
  assert.match(err(parseNewRow(null, false)), /object/);
});

test("parseNewRow: non-UUID id is refused, UUID id kept, absent id server-assigned", () => {
  assert.match(err(parseNewRow({ id: "not-a-uuid", kind: "FREE", name: "x", quantity: 1, unit: "pieces" }, false)), /UUID/);
  const kept = parseNewRow({ id: U1, kind: "FREE", name: "x", quantity: 1, unit: "pieces" }, false);
  assert.equal((kept as { ok: true; value: ExtraItem }).value.id, U1);
  const auto = parseNewRow({ kind: "FREE", name: "x", quantity: 1, unit: "pieces" }, false);
  assert.match((auto as { ok: true; value: ExtraItem }).value.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
});

test("parseNewRow: FREE rules (name 1 to 120 trimmed, unit from lib/units, quantity above 0 with at most 3 decimals)", () => {
  assert.match(err(parseNewRow({ kind: "FREE", quantity: 1, unit: "pieces" }, false)), /name/);
  assert.match(err(parseNewRow({ kind: "FREE", name: "   ", quantity: 1, unit: "pieces" }, false)), /name/);
  assert.match(err(parseNewRow({ kind: "FREE", name: "x".repeat(121), quantity: 1, unit: "pieces" }, false)), /120/);
  assert.match(err(parseNewRow({ kind: "FREE", name: "x", quantity: 1 }, false)), /unit/);
  assert.match(err(parseNewRow({ kind: "FREE", name: "x", quantity: 1, unit: "lightyears" }, false)), /unit/);
  assert.match(err(parseNewRow({ kind: "FREE", name: "x", quantity: 0, unit: "pieces" }, false)), /quantity/);
  assert.match(err(parseNewRow({ kind: "FREE", name: "x", quantity: 1.0001, unit: "pieces" }, false)), /3 decimal/);
  const ok = parseNewRow({ kind: "FREE", name: "  Delivery  ", quantity: 0.125, unit: "pieces" }, false);
  assert.deepEqual({ ...(ok as { ok: true; value: ExtraItem }).value, id: "x" }, { id: "x", kind: "FREE", name: "Delivery", quantity: 0.125, unit: "pieces" });
});

test("parseNewRow: INVENTORY rules (code required and trimmed, quantity above 0)", () => {
  assert.match(err(parseNewRow({ kind: "INVENTORY", quantity: 1 }, false)), /code/);
  assert.match(err(parseNewRow({ kind: "INVENTORY", code: "  ", quantity: 1 }, false)), /code/);
  assert.match(err(parseNewRow({ kind: "INVENTORY", code: "GL-10", quantity: 0 }, false)), /quantity/);
  const ok = parseNewRow({ kind: "INVENTORY", code: " GL-10 ", quantity: 2.5 }, false);
  const v = (ok as { ok: true; value: ExtraItem }).value;
  assert.equal(v.kind, "INVENTORY");
  assert.equal((v as { code: string }).code, "GL-10");
});

// ─── parseRowPatch ────────────────────────────────────────────────────────────

test("parseRowPatch: needs at least one field, unknown keys refused", () => {
  assert.match(err(parseRowPatch({}, false, false)), /at least one/);
  assert.match(err(parseRowPatch({ code: "X" }, false, false)), /Unknown field: code/);
  assert.match(err(parseRowPatch({ kind: "FREE" }, false, false)), /Unknown field: kind/);
  assert.match(err(parseRowPatch({ price: 1 }, false, false)), /price/);
});

test("parseRowPatch: unitPrice alone is a valid patch on the quotation family only", () => {
  assert.equal(parseRowPatch({ unitPrice: "5.00" }, true, true).ok, true);
  assert.match(err(parseRowPatch({ unitPrice: "5.00" }, false, true)), /unitPrice/);
});

test("parseRowPatch: validates each present field", () => {
  assert.match(err(parseRowPatch({ quantity: -1 }, false, false)), /quantity/);
  assert.match(err(parseRowPatch({ name: "" }, false, false)), /name/);
  assert.match(err(parseRowPatch({ unit: "lightyears" }, false, false)), /unit/);
  const ok = parseRowPatch({ quantity: 3, name: " New ", unit: "metres" }, false, false);
  assert.deepEqual((ok as { ok: true; value: unknown }).value, { quantity: 3, name: "New", unit: "metres" });
});

// ─── list operations (addRow, editRow, removeRow) ─────────────────────────────

test("addRow: appends; 51st row refused; same Inventory code refused (D4); duplicate id refused", () => {
  const list = [inv(U1, "GL-10")];
  const a = addRow(list, free(U2, "Delivery"));
  assert.equal(a.ok, true);
  assert.equal((a as { items: ExtraItem[] }).items.length, 2);
  assert.deepEqual(list.length, 1, "input list is not mutated");
  const dup = addRow(list, inv(U2, "GL-10", 5));
  assert.equal((dup as { reason: string }).reason, "duplicateCode");
  const dupId = addRow(list, free(U1, "Other"));
  assert.equal((dupId as { reason: string }).reason, "duplicateId");
  const full = Array.from({ length: 50 }, (_, i) => free(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, `n${i}`));
  assert.equal((addRow(full, free(U3, "x")) as { reason: string }).reason, "full");
  assert.equal(addRow(full.slice(1), free(U3, "x")).ok, true);
});

test("addRow: two custom rows may share a name; the code rule is Inventory only", () => {
  assert.equal(addRow([free(U1, "Same")], free(U2, "Same")).ok, true);
});

test("editRow: Inventory takes quantity only; custom takes name, quantity and unit; others untouched", () => {
  const list = [inv(U1, "GL-10", 2), free(U2, "Delivery", 1, "pieces")];
  const q = editRow(list, U1, { quantity: 7 }) as { ok: true; items: ExtraItem[]; row: ExtraItem };
  assert.deepEqual(q.items[0], inv(U1, "GL-10", 7));
  assert.deepEqual(q.items[1], list[1]);
  assert.equal(editRow(list, U1, { name: "x" }).ok, false);
  assert.equal(editRow(list, U1, { unit: "metres" }).ok, false);
  const f = editRow(list, U2, { name: "Fee", unit: "set" }) as { ok: true; items: ExtraItem[] };
  assert.deepEqual(f.items[1], free(U2, "Fee", 1, "set"));
  assert.equal((editRow(list, U3, { quantity: 1 }) as { reason: string }).reason, "rowNotFound");
});

test("removeRow: drops the row; a missing row is rowNotFound", () => {
  const list = [inv(U1, "GL-10"), free(U2, "Delivery")];
  const r = removeRow(list, U1) as { ok: true; items: ExtraItem[]; row: null };
  assert.deepEqual(r.items, [list[1]]);
  assert.equal(r.row, null);
  assert.equal((removeRow(list, U3) as { reason: string }).reason, "rowNotFound");
});

// ─── buildOtherLines ─────────────────────────────────────────────────────────

function makeInventoryData(overrides: Partial<InventoryItemData> = {}): InventoryItemData {
  return { name: "Glass Panel", unit: "m2", perUnitQuantity: 1, soldInWholePacks: false, ...overrides };
}

function makePrice(overrides: Partial<PriceInfo> = {}): PriceInfo {
  return { price: 100_00, minPrice: 80_00, allowAbove: false, ...overrides };
}

test("buildOtherLines: INVENTORY line is priced at Inventory max; key = row.id; source = OTHER", () => {
  const rowId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const items: ExtraItem[] = [{ id: rowId, kind: "INVENTORY", code: "GL-10", quantity: 2 }];
  const inventory = new Map([["GL-10", makeInventoryData({ perUnitQuantity: 1, soldInWholePacks: false })]]);
  const prices: ReadonlyMap<string, PriceInfo> = new Map([["GL-10", makePrice({ price: 200_00 })]]);

  const lines = buildOtherLines(items, inventory, prices);
  assert.equal(lines.length, 1);
  const l = lines[0];
  assert.equal(l.code, "GL-10");
  assert.equal(l.source, "OTHER");
  assert.equal(l.key, rowId);
  assert.equal(l.unitPrice, "200.00");
  assert.equal(l.amount, "400.00");
});

test("buildOtherLines: INVENTORY line with soldInWholePacks rounds up packs", () => {
  const rowId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  // 7 units needed, pack of 5: rounds up to 2 packs (7/5 = 1.4, ceil = 2); a raw pass-through would give 7
  const items: ExtraItem[] = [{ id: rowId, kind: "INVENTORY", code: "GL-10", quantity: 7 }];
  const inventory = new Map([["GL-10", makeInventoryData({ perUnitQuantity: 5, soldInWholePacks: true })]]);
  const prices: ReadonlyMap<string, PriceInfo> = new Map([["GL-10", makePrice({ price: 500_00 })]]);

  const lines = buildOtherLines(items, inventory, prices);
  const l = lines[0];
  // quantity in packs: ceil(7/5) = 2 packs
  assert.equal(l.quantity, 2);
  assert.equal(l.unitPrice, "500.00");
  assert.equal(l.amount, "1000.00");
});

test("buildOtherLines: FREE line has code empty string; null price and amount; key = row.id; source = OTHER", () => {
  const rowId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const items: ExtraItem[] = [{ id: rowId, kind: "FREE", name: "Delivery fee", quantity: 1, unit: "pieces" }];
  const inventory = new Map<string, InventoryItemData>();
  const prices: ReadonlyMap<string, PriceInfo> = new Map();

  const lines = buildOtherLines(items, inventory, prices);
  assert.equal(lines.length, 1);
  const l = lines[0];
  assert.equal(l.code, "");
  assert.equal(l.name, "Delivery fee");
  assert.equal(l.source, "OTHER");
  assert.equal(l.key, rowId);
  assert.equal(l.unitPrice, null);
  assert.equal(l.amount, null);
});

test("buildOtherLines: INVENTORY line with no price becomes null-priced; source = OTHER preserved", () => {
  const rowId = "11111111-2222-4333-8444-555555555555";
  const items: ExtraItem[] = [{ id: rowId, kind: "INVENTORY", code: "GL-UNPRICED", quantity: 1 }];
  const inventory = new Map([["GL-UNPRICED", makeInventoryData()]]);
  const prices: ReadonlyMap<string, PriceInfo> = new Map(); // no price

  const lines = buildOtherLines(items, inventory, prices);
  const l = lines[0];
  assert.equal(l.unitPrice, null);
  assert.equal(l.source, "OTHER");
  assert.equal(l.key, rowId);
});

// ─── refreshOtherLines ───────────────────────────────────────────────────────

function makeOtherLine(overrides: Partial<QuotationLine>): QuotationLine {
  return {
    code: "GL-10",
    name: "Glass Panel",
    slot: "OTHER",
    unit: "m2",
    perUnitQuantity: 1,
    quantity: 2,
    defaultPrice: "200.00",
    minPrice: "160.00",
    allowAbove: false,
    unitPrice: "200.00",
    amount: "400.00",
    key: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    source: "OTHER",
    ...overrides,
  };
}

test("refreshOtherLines: INVENTORY Other line carries over typed price by code", () => {
  const rowId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const items: ExtraItem[] = [{ id: rowId, kind: "INVENTORY", code: "GL-10", quantity: 3 }]; // new quantity
  const existing: QuotationLine[] = [makeOtherLine({ unitPrice: "180.00", amount: "360.00" })];
  const inventory = new Map([["GL-10", makeInventoryData({ perUnitQuantity: 1, soldInWholePacks: false })]]);
  const prices: ReadonlyMap<string, PriceInfo> = new Map([["GL-10", makePrice({ price: 200_00 })]]);

  const lines = refreshOtherLines(items, existing, inventory, prices, false);
  assert.equal(lines.length, 1);
  // Kept typed price (180.00), new quantity (3), new amount (540.00)
  assert.equal(lines[0].unitPrice, "180.00");
  assert.equal(lines[0].amount, "540.00");
  assert.equal(lines[0].source, "OTHER");
  assert.equal(lines[0].key, rowId);
});

test("refreshOtherLines: null-priced INVENTORY Other line takes new price on Refresh", () => {
  const rowId = "aaa00000-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const items: ExtraItem[] = [{ id: rowId, kind: "INVENTORY", code: "GL-10", quantity: 2 }];
  const existing: QuotationLine[] = [makeOtherLine({ unitPrice: null, amount: null, defaultPrice: null, minPrice: null, allowAbove: null })];
  const inventory = new Map([["GL-10", makeInventoryData({ perUnitQuantity: 1, soldInWholePacks: false })]]);
  const prices: ReadonlyMap<string, PriceInfo> = new Map([["GL-10", makePrice({ price: 150_00 })]]);

  const lines = refreshOtherLines(items, existing, inventory, prices, false);
  assert.equal(lines[0].unitPrice, "150.00");
  assert.equal(lines[0].source, "OTHER");
});

test("refreshOtherLines: null-ranged INVENTORY Other line takes new range when price appears (S40-D7)", () => {
  const rowId = "bbb00000-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const items: ExtraItem[] = [{ id: rowId, kind: "INVENTORY", code: "GL-10", quantity: 2 }];
  // Typed price but no range (the item had no Inventory price when last refreshed)
  const existing: QuotationLine[] = [makeOtherLine({ unitPrice: "90.00", defaultPrice: null, minPrice: null, allowAbove: null })];
  const inventory = new Map([["GL-10", makeInventoryData({ perUnitQuantity: 1, soldInWholePacks: false })]]);
  const prices: ReadonlyMap<string, PriceInfo> = new Map([["GL-10", makePrice({ price: 200_00, minPrice: 160_00 })]]);

  const lines = refreshOtherLines(items, existing, inventory, prices, false);
  // Keeps the typed 90.00 but takes the new range from Inventory
  assert.equal(lines[0].unitPrice, "90.00");
  assert.equal(lines[0].defaultPrice, "200.00");
  assert.equal(lines[0].minPrice, "160.00");
  assert.equal(lines[0].source, "OTHER");
});

test("refreshOtherLines: FREE Other line carries over typed price by key", () => {
  const freeId = "ccc00000-cccc-4ccc-8ccc-cccccccccccc";
  const items: ExtraItem[] = [{ id: freeId, kind: "FREE", name: "Delivery", quantity: 1, unit: "pieces" }];
  const existing: QuotationLine[] = [
    makeOtherLine({ code: "", key: freeId, name: "Delivery", unitPrice: "250.00", amount: "250.00", defaultPrice: null, minPrice: null, allowAbove: null }),
  ];
  const inventory = new Map<string, InventoryItemData>();
  const prices: ReadonlyMap<string, PriceInfo> = new Map();

  const lines = refreshOtherLines(items, existing, inventory, prices, false);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].unitPrice, "250.00");
  assert.equal(lines[0].source, "OTHER");
  assert.equal(lines[0].key, freeId);
});

test("refreshOtherLines: currency change drops all carry-over (new prices only)", () => {
  const rowId = "ddd00000-dddd-4ddd-8ddd-dddddddddddd";
  const freeId = "eee00000-eeee-4eee-8eee-eeeeeeeeeeee";
  const items: ExtraItem[] = [
    { id: rowId, kind: "INVENTORY", code: "GL-10", quantity: 2 },
    { id: freeId, kind: "FREE", name: "Delivery", quantity: 1, unit: "pieces" },
  ];
  const existing: QuotationLine[] = [
    makeOtherLine({ unitPrice: "180.00" }),
    makeOtherLine({ code: "", key: freeId, unitPrice: "250.00", defaultPrice: null, minPrice: null, allowAbove: null }),
  ];
  const inventory = new Map([["GL-10", makeInventoryData({ perUnitQuantity: 1, soldInWholePacks: false })]]);
  const prices: ReadonlyMap<string, PriceInfo> = new Map([["GL-10", makePrice({ price: 200_00 })]]);

  const lines = refreshOtherLines(items, existing, inventory, prices, true /* currencyChanged */);
  // INVENTORY takes the new Inventory price (200.00), no carry-over
  assert.equal(lines[0].unitPrice, "200.00");
  // FREE gets no carry-over: null-priced
  assert.equal(lines[1].unitPrice, null);
});

// ─── repriceLines with Other lines (CRITICAL fix) ───────────────────────────

test("repriceLines: INVENTORY Other line keeps key and source after Reset all", () => {
  const rowId = "fff00000-ffff-4fff-8fff-ffffffffffff";
  const lines: QuotationLine[] = [
    makeOtherLine({ code: "GL-10", key: rowId, source: "OTHER", unitPrice: "180.00", amount: "360.00" }),
  ];
  const prices: ReadonlyMap<string, PriceInfo> = new Map([["GL-10", makePrice({ price: 200_00 })]]);

  const result = repriceLines(lines, prices);
  assert.equal(result.ok, true);
  const l = result.lines[0];
  assert.equal(l.key, rowId, "key must be the row id, not the item code");
  assert.equal(l.source, "OTHER", "source must stay OTHER after Reset all");
  assert.equal(l.unitPrice, "200.00", "unit price reset to Inventory max");
});

test("repriceLines: FREE Other line (no price, source OTHER) is left untouched when no Inventory price", () => {
  const freeId = "aaa10000-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const lines: QuotationLine[] = [
    makeOtherLine({ code: "", key: freeId, source: "OTHER", unitPrice: "100.00", amount: "100.00", defaultPrice: null, minPrice: null, allowAbove: null }),
  ];
  const prices: ReadonlyMap<string, PriceInfo> = new Map(); // no price for ""

  const result = repriceLines(lines, prices);
  const l = result.lines[0];
  assert.equal(l.key, freeId, "FREE Other key preserved");
  assert.equal(l.source, "OTHER", "FREE Other source preserved");
  assert.equal(l.unitPrice, "100.00", "typed price left untouched");
});

test("repriceLines: material line (no source/key) stays a material line after Reset all", () => {
  const lines: QuotationLine[] = [{
    code: "GL-10", name: "Glass", slot: "GLASS", unit: "m2", perUnitQuantity: 1, quantity: 2,
    defaultPrice: "200.00", minPrice: "160.00", allowAbove: false,
    unitPrice: "180.00", amount: "360.00",
    key: "GL-10", source: "MATERIAL",
  }];
  const prices: ReadonlyMap<string, PriceInfo> = new Map([["GL-10", makePrice({ price: 200_00 })]]);

  const result = repriceLines(lines, prices);
  const l = result.lines[0];
  assert.equal(l.source, "MATERIAL");
  assert.equal(l.key, "GL-10");
  assert.equal(l.unitPrice, "200.00");
});

// ─── computeTotals includes Other lines ─────────────────────────────────────

test("computeTotals: priced Other lines are included in linesTotal", () => {
  const materialLine: QuotationLine = {
    code: "GL-10", name: "Glass", slot: "GLASS", unit: "m2", perUnitQuantity: 1, quantity: 2,
    defaultPrice: "200.00", minPrice: "160.00", allowAbove: false, unitPrice: "200.00", amount: "400.00",
    key: "GL-10", source: "MATERIAL",
  };
  const otherLine: QuotationLine = {
    code: "", name: "Delivery", slot: "OTHER", unit: "pieces", perUnitQuantity: 1, quantity: 1,
    defaultPrice: null, minPrice: null, allowAbove: null, unitPrice: "150.00", amount: "150.00",
    key: "11111111-1111-4111-8111-111111111111", source: "OTHER",
  };
  const totals = computeTotals({
    lines: [materialLine, otherLine],
    extraCharges: [],
    discountType: "PERCENT",
    discount: 0,
    taxHundredths: 0,
  });
  assert.equal(totals.incomplete, false);
  assert.equal(totals.linesTotal, 400_00 + 150_00); // 55000 cents
  assert.equal(totals.grandTotal, 400_00 + 150_00);
});

test("computeTotals: a null-priced Other line makes totals incomplete", () => {
  const materialLine: QuotationLine = {
    code: "GL-10", name: "Glass", slot: "GLASS", unit: "m2", perUnitQuantity: 1, quantity: 2,
    defaultPrice: "200.00", minPrice: "160.00", allowAbove: false, unitPrice: "200.00", amount: "400.00",
    key: "GL-10", source: "MATERIAL",
  };
  const nullOtherLine: QuotationLine = {
    code: "", name: "Delivery", slot: "OTHER", unit: "pieces", perUnitQuantity: 1, quantity: 1,
    defaultPrice: null, minPrice: null, allowAbove: null, unitPrice: null, amount: null,
    key: "22222222-2222-4222-8222-222222222222", source: "OTHER",
  };
  const totals = computeTotals({
    lines: [materialLine, nullOtherLine],
    extraCharges: [],
    discountType: "PERCENT",
    discount: 0,
    taxHundredths: 0,
  });
  assert.equal(totals.incomplete, true);
  assert.equal(totals.unpricedCount, 1);
  assert.equal(totals.linesTotal, null);
});

// ─── isItemsChanged ─────────────────────────────────────────────────────────

test("isItemsChanged: null extraItemsUpdatedAt returns false", () => {
  const quantitiesAt = new Date("2026-12-01T10:00:00Z");
  assert.equal(isItemsChanged(null, quantitiesAt), false);
});

test("isItemsChanged: extraItemsUpdatedAt equal to quantitiesAt returns false", () => {
  const t = new Date("2026-12-01T10:00:00Z");
  assert.equal(isItemsChanged(t, t), false);
});

test("isItemsChanged: extraItemsUpdatedAt before quantitiesAt returns false", () => {
  const before = new Date("2026-12-01T09:00:00Z");
  const after = new Date("2026-12-01T10:00:00Z");
  assert.equal(isItemsChanged(before, after), false);
});

test("isItemsChanged: extraItemsUpdatedAt after quantitiesAt returns true", () => {
  const after = new Date("2026-12-01T11:00:00Z");
  const before = new Date("2026-12-01T10:00:00Z");
  assert.equal(isItemsChanged(after, before), true);
});
