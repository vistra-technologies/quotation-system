/**
 * Unit AC1 (Stage 40 Batch 4): pure functions in lib/extra-items.ts, lib/quotation/lines.ts
 * (repriceLines with Other lines), lib/quotation/meta.ts (isItemsChanged), and
 * lib/quotation/totals.ts (totals include Other lines).
 *
 * Tests:
 *   - parseExtraItemsInput: array rules, UUID id, duplicate id, INVENTORY / FREE shape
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
import { parseExtraItemsInput, buildOtherLines, refreshOtherLines, type ExtraItem, type InventoryItemData } from "../../lib/extra-items";
import { repriceLines } from "../../lib/quotation/lines";
import { computeTotals } from "../../lib/quotation/totals";
import { isItemsChanged } from "../../lib/quotation/meta";
import type { PriceInfo, QuotationLine } from "../../lib/quotation/types";

// ─── parseExtraItemsInput ─────────────────────────────────────────────────────

test("parseExtraItemsInput: empty array returns []", () => {
  const r = parseExtraItemsInput([]);
  assert.deepEqual(r, []);
});

test("parseExtraItemsInput: >50 rows returns error string", () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({ kind: "FREE", name: `Item ${i}`, quantity: 1, unit: "pieces" }));
  const r = parseExtraItemsInput(rows);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("at most 50"));
});

test("parseExtraItemsInput: price field on any row returns error", () => {
  const r = parseExtraItemsInput([{ kind: "FREE", name: "x", quantity: 1, unit: "pieces", price: "1.00" }]);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("price"));
});

test("parseExtraItemsInput: unknown kind returns error", () => {
  const r = parseExtraItemsInput([{ kind: "CUSTOM", name: "x", quantity: 1 }]);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("kind"));
});

test("parseExtraItemsInput: non-UUID row id returns error", () => {
  const r = parseExtraItemsInput([{ id: "not-a-uuid", kind: "FREE", name: "x", quantity: 1, unit: "pieces" }]);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("UUID"), `expected UUID error, got: ${r}`);
});

test("parseExtraItemsInput: duplicate row ids return error", () => {
  const uuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const r = parseExtraItemsInput([
    { id: uuid, kind: "FREE", name: "first", quantity: 1, unit: "pieces" },
    { id: uuid, kind: "FREE", name: "second", quantity: 1, unit: "pieces" },
  ]);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("duplicate"), `expected duplicate error, got: ${r}`);
});

test("parseExtraItemsInput: UUID id is accepted and preserved", () => {
  const uuid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const r = parseExtraItemsInput([{ id: uuid, kind: "FREE", name: "x", quantity: 1, unit: "pieces" }]);
  assert.ok(Array.isArray(r));
  assert.equal((r as ExtraItem[])[0].id, uuid);
});

test("parseExtraItemsInput: absent id is replaced with a server-assigned UUID", () => {
  const r = parseExtraItemsInput([{ kind: "FREE", name: "x", quantity: 1, unit: "pieces" }]);
  assert.ok(Array.isArray(r));
  const id = (r as ExtraItem[])[0].id;
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
});

test("parseExtraItemsInput: duplicate INVENTORY codes return error", () => {
  const r = parseExtraItemsInput([
    { kind: "INVENTORY", code: "GL-10", quantity: 1 },
    { kind: "INVENTORY", code: "GL-10", quantity: 2 },
  ]);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("duplicate"), `expected duplicate code error, got: ${r}`);
});

test("parseExtraItemsInput: FREE missing unit returns error", () => {
  const r = parseExtraItemsInput([{ kind: "FREE", name: "x", quantity: 1 }]);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("unit"), `expected unit error, got: ${r}`);
});

test("parseExtraItemsInput: FREE unknown unit returns error", () => {
  const r = parseExtraItemsInput([{ kind: "FREE", name: "x", quantity: 1, unit: "lightyears" }]);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("unit"), `expected unit error, got: ${r}`);
});

test("parseExtraItemsInput: INVENTORY zero quantity returns error", () => {
  const r = parseExtraItemsInput([{ kind: "INVENTORY", code: "GL-10", quantity: 0 }]);
  assert.equal(typeof r, "string");
  assert.ok((r as string).includes("quantity"), `expected quantity error, got: ${r}`);
});

test("parseExtraItemsInput: valid INVENTORY and FREE rows both returned", () => {
  const uuid = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const r = parseExtraItemsInput([
    { id: uuid, kind: "INVENTORY", code: "GL-10", quantity: 2.5 },
    { kind: "FREE", name: "Delivery", quantity: 1, unit: "pieces" },
  ]);
  assert.ok(Array.isArray(r));
  const items = r as ExtraItem[];
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, "INVENTORY");
  assert.equal(items[0].id, uuid);
  assert.equal(items[1].kind, "FREE");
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
