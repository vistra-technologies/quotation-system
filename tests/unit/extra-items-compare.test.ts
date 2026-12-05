/**
 * Stage 41 Batch 1 (S41-3, L5, D3): the items-changed content comparison, the single-row quotation line operations
 * and the view flag. PURE: lib/extra-items.ts, lib/quotation/lines.ts, lib/quotation/view.ts, lib/quotation/totals.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildOtherLines,
  isOtherItemsChanged,
  lineForRow,
  refreshOtherLines,
  removeOtherLine,
  upsertOtherLine,
  type ExtraItem,
  type InventoryItemData,
} from "../../lib/extra-items";
import { editLinePrice } from "../../lib/quotation/line-edit";
import { repriceLines } from "../../lib/quotation/lines";
import { computeTotals } from "../../lib/quotation/totals";
import { serializeQuotation, type QuotationRow } from "../../lib/quotation/view";
import type { PriceInfo, QuotationLine } from "../../lib/quotation/types";

const R1 = "11111111-1111-4111-8111-111111111111";
const R2 = "22222222-2222-4222-8222-222222222222";
const R3 = "33333333-3333-4333-8333-333333333333";
const inv = (id: string, code: string, quantity: number): ExtraItem => ({ id, kind: "INVENTORY", code, quantity });
const free = (id: string, name: string, quantity: number, unit = "pieces"): ExtraItem => ({ id, kind: "FREE", name, quantity, unit });

// A pack item: 12 pieces per pack, sold in whole packs, so the line quantity (converted) differs from what was typed.
const INV = new Map<string, InventoryItemData>([["SCR", { name: "Screws", unit: "pieces", perUnitQuantity: 12, soldInWholePacks: true }]]);
const PRICES: ReadonlyMap<string, PriceInfo> = new Map([["SCR", { price: 10_00, minPrice: 8_00, allowAbove: false }]]);

function linesOf(items: ExtraItem[]): QuotationLine[] {
  return buildOtherLines(items, INV, PRICES);
}

// ─── isOtherItemsChanged ──────────────────────────────────────────────────────

test("compare: lines built from the rows are unchanged (also for a converted pack quantity)", () => {
  const items = [inv(R1, "SCR", 30), free(R2, "Delivery", 1)];
  const lines = linesOf(items);
  assert.equal(lines[0].quantity, 3, "selling quantity is whole packs of 12 (30 pieces = 3 packs)");
  assert.equal(lines[0].sourceQuantity, 30, "the typed quantity is kept next to it");
  assert.equal(isOtherItemsChanged(items, lines, true), false, "the legacy flag is not consulted");
});

test("compare: Summary add, edit and remove each make it changed", () => {
  const items = [inv(R1, "SCR", 30), free(R2, "Delivery", 1)];
  const lines = linesOf(items);
  assert.equal(isOtherItemsChanged([...items, free(R3, "New", 1)], lines, false), true, "add");
  assert.equal(isOtherItemsChanged([inv(R1, "SCR", 31), items[1]], lines, false), true, "quantity edit");
  assert.equal(isOtherItemsChanged([items[0], free(R2, "Delivery", 1, "metres")], lines, false), true, "unit edit");
  assert.equal(isOtherItemsChanged([items[0], free(R2, "Delivery 2", 1)], lines, false), true, "name edit");
  assert.equal(isOtherItemsChanged([items[0]], lines, false), true, "remove");
});

test("compare: a Summary edit that lands on the same value is not a change", () => {
  const items = [inv(R1, "SCR", 30)];
  assert.equal(isOtherItemsChanged([inv(R1, "SCR", 30)], linesOf(items), false), false);
});

test("compare: Refresh makes it unchanged again", () => {
  const before = [inv(R1, "SCR", 30)];
  const stale = linesOf(before);
  const after = [inv(R1, "SCR", 40), free(R2, "Fee", 2)];
  assert.equal(isOtherItemsChanged(after, stale, false), true);
  const refreshed = refreshOtherLines(after, stale, INV, PRICES, false);
  assert.equal(isOtherItemsChanged(after, refreshed, false), false);
});

test("compare: a quotation-page change of the same row leaves it unchanged (D3)", () => {
  // Summary changed R1 (30 -> 40), not pulled in; then the quotation page edits R1 (40 -> 45): both sides get 45.
  const lines = linesOf([inv(R1, "SCR", 30)]);
  const row = inv(R1, "SCR", 45);
  const next = upsertOtherLine(lines, lineForRow(row, lines[0], INV, PRICES));
  assert.equal(isOtherItemsChanged([row], next, false), false);
});

test("compare: Summary change to row A plus quotation-page change to row B leaves it changed", () => {
  const a0 = free(R1, "A", 1);
  const b0 = free(R2, "B", 1);
  const lines = linesOf([a0, b0]);
  const a1 = free(R1, "A", 5); // Summary edit, not pulled in
  const b1 = free(R2, "B", 9); // quotation-page edit: row and line both change
  const next = upsertOtherLine(lines, lineForRow(b1, lines[1], INV, PRICES));
  assert.equal(isOtherItemsChanged([a1, b1], next, false), true);
});

test("compare: a quotation-page add and remove keep both sides equal", () => {
  const lines = linesOf([free(R1, "A", 1)]);
  const added = free(R2, "B", 2);
  const withB = upsertOtherLine(lines, lineForRow(added, undefined, INV, PRICES));
  assert.equal(isOtherItemsChanged([free(R1, "A", 1), added], withB, false), false);
  const without = removeOtherLine(withB, R1);
  assert.equal(isOtherItemsChanged([added], without, false), false);
});

test("compare: a line with no sourceQuantity (pre Stage 41) falls back to the legacy flag", () => {
  const items = [inv(R1, "SCR", 30)];
  const legacyLines = linesOf(items).map((l) => {
    const { sourceQuantity, ...rest } = l;
    void sourceQuantity;
    return rest as QuotationLine;
  });
  assert.equal(isOtherItemsChanged(items, legacyLines, true), true);
  assert.equal(isOtherItemsChanged(items, legacyLines, false), false);
  // even a plainly different list uses the fallback while any line is legacy
  assert.equal(isOtherItemsChanged([], legacyLines, false), false);
});

test("compare: no Other lines and no rows is unchanged; material lines are ignored", () => {
  assert.equal(isOtherItemsChanged([], [], true), false);
  const material = { ...linesOf([free(R1, "A", 1)])[0], source: "MATERIAL" as const, key: "GL-1" };
  assert.equal(isOtherItemsChanged([], [material], true), false);
});

// ─── single-row line operations ───────────────────────────────────────────────

test("lineForRow: a new Inventory row takes the current price with the pack conversion (L6)", () => {
  const l = lineForRow(inv(R1, "SCR", 13), undefined, INV, PRICES);
  assert.equal(l.quantity, 2, "13 pieces round up to 2 packs of 12");
  assert.equal(l.unitPrice, "10.00");
  assert.equal(l.amount, "20.00");
  assert.equal(l.key, R1);
  assert.equal(l.source, "OTHER");
  assert.equal(l.sourceQuantity, 13);
});

test("lineForRow: an Inventory row with no price, and a custom row, are unpriced", () => {
  const noPrice = lineForRow(inv(R1, "SCR", 1), undefined, INV, new Map());
  assert.equal(noPrice.unitPrice, null);
  assert.equal(noPrice.amount, null);
  const custom = lineForRow(free(R2, "Fee", 2), undefined, INV, PRICES);
  assert.equal(custom.unitPrice, null);
  assert.equal(custom.code, "");
});

test("lineForRow: an edit keeps the typed price and the stored range, recomputes the amount", () => {
  const first = lineForRow(inv(R1, "SCR", 12), undefined, INV, PRICES); // 1 pack at 10.00
  const priced = editLinePrice([first], R1, 9_00);
  assert.equal(priced.ok, true);
  const typed = (priced as { ok: true; lines: QuotationLine[] }).lines[0];
  const edited = lineForRow(inv(R1, "SCR", 24), typed, INV, new Map([["SCR", { price: 99_00, minPrice: 1_00, allowAbove: true }]]));
  assert.equal(edited.unitPrice, "9.00", "the typed price survives");
  assert.equal(edited.defaultPrice, "10.00", "the stored range is kept, not the live one");
  assert.equal(edited.amount, "18.00", "2 packs at 9.00");
  assert.equal(edited.sourceQuantity, 24);
});

test("lineForRow: a typed price on a custom line survives a quantity edit", () => {
  const first = lineForRow(free(R2, "Fee", 1), undefined, INV, PRICES);
  const priced = (editLinePrice([first], R2, 50_00) as { ok: true; lines: QuotationLine[] }).lines[0];
  const edited = lineForRow(free(R2, "Fee", 3), priced, INV, PRICES);
  assert.equal(edited.unitPrice, "50.00");
  assert.equal(edited.amount, "150.00");
});

test("upsertOtherLine / removeOtherLine: replace in place, append when new, remove only the row's Other line", () => {
  const material: QuotationLine = { ...linesOf([free(R1, "A", 1)])[0], source: "MATERIAL", key: R2, code: "GL" };
  const a = lineForRow(free(R1, "A", 1), undefined, INV, PRICES);
  const lines = upsertOtherLine([material], a);
  assert.equal(lines.length, 2);
  const a2 = lineForRow(free(R1, "A", 4), a, INV, PRICES);
  const again = upsertOtherLine(lines, a2);
  assert.equal(again.length, 2);
  assert.equal(again[1].quantity, 4);
  assert.deepEqual(removeOtherLine(again, R1), [material]);
  assert.deepEqual(removeOtherLine(again, R2), again, "a material line with the same key is not an Other line of that row");
});

// ─── L6: totals and the S38-7 cap ─────────────────────────────────────────────

const noCharges = { extraCharges: [], discountType: "PERCENT" as const, discount: 0, taxHundredths: 0 };

test("L6: an unpriced add makes totals incomplete (null), a later price completes them", () => {
  const priced = lineForRow(free(R1, "A", 1), undefined, INV, PRICES);
  const base = [{ ...priced, unitPrice: "100.00", amount: "100.00" }];
  assert.equal(computeTotals({ lines: base, ...noCharges }).incomplete, false);
  const added = upsertOtherLine(base, lineForRow(free(R2, "B", 1), undefined, INV, PRICES));
  const t = computeTotals({ lines: added, ...noCharges });
  assert.equal(t.incomplete, true);
  assert.equal(t.subtotal, null);
  assert.equal(t.grandTotal, null);
  assert.equal(t.unpricedCount, 1);
  const done = (editLinePrice(added, R2, 20_00) as { ok: true; lines: QuotationLine[] }).lines;
  assert.equal(computeTotals({ lines: done, ...noCharges }).grandTotal, 120_00);
});

test("S38-7: removing a row that lowers the subtotal caps a stored fixed discount; the stored input is kept", () => {
  const a = { ...lineForRow(free(R1, "A", 1), undefined, INV, PRICES), unitPrice: "100.00", amount: "100.00" };
  const b = { ...lineForRow(free(R2, "B", 1), undefined, INV, PRICES), unitPrice: "60.00", amount: "60.00" };
  const fixed = { extraCharges: [], discountType: "FIXED" as const, discount: 120_00, taxHundredths: 0 };
  assert.equal(computeTotals({ lines: [a, b], ...fixed }).grandTotal, 40_00);
  const after = computeTotals({ lines: removeOtherLine([a, b], R2), ...fixed });
  assert.equal(after.discountAmount, 100_00, "capped at the new subtotal");
  assert.equal(after.grandTotal, 0);
  assert.equal(fixed.discount, 120_00, "the typed discount is unchanged");
});

// ─── Reset all prices keeps the key ───────────────────────────────────────────

test("repriceLines keeps sourceQuantity on an Other line (Reset must not silently turn the flag legacy)", () => {
  const lines = linesOf([inv(R1, "SCR", 30)]);
  const reset = repriceLines(lines, PRICES).lines;
  assert.equal(reset[0].sourceQuantity, 30);
  assert.equal(reset[0].key, R1);
  assert.equal(reset[0].source, "OTHER");
});

// ─── the view flag ────────────────────────────────────────────────────────────

function rowWith(lines: QuotationLine[], quantitiesAt: Date): QuotationRow {
  return {
    id: "q1", projectId: "p1", externalCompanyId: null, createdByUserId: null, quotationNumber: 1, status: "DRAFT", currency: "AED",
    lines, extraCharges: [], discount: "0", discountType: "PERCENT", discountAppliedAt: null, taxPercent: "0",
    subtotal: null, grandTotal: null, pricedAt: quantitiesAt, quantitiesAt, validUntil: new Date("2099-01-01T00:00:00Z"),
    createdAt: quantitiesAt, updatedAt: quantitiesAt,
  };
}

test("view: itemsChanged uses the content comparison, and the Stage 40 timestamp rule when no list is passed", () => {
  const T0 = new Date("2026-12-01T00:00:00Z");
  const T1 = new Date("2026-12-02T00:00:00Z");
  const items = [inv(R1, "SCR", 30)];
  const row = rowWith(linesOf(items), T0);
  const ctx = { projectCurrency: "AED", calcComputedAt: null, now: T1, showRange: true };
  // updatedAt is later than quantitiesAt (an edit on the quotation page bumps it) but the content matches: unchanged
  assert.equal(serializeQuotation(row, { ...ctx, extraItems: items, extraItemsUpdatedAt: T1 }).itemsChanged, false);
  assert.equal(serializeQuotation(row, { ...ctx, extraItems: [inv(R1, "SCR", 31)], extraItemsUpdatedAt: T1 }).itemsChanged, true);
  // no list passed: the old rule
  assert.equal(serializeQuotation(row, { ...ctx, extraItemsUpdatedAt: T1 }).itemsChanged, true);
  assert.equal(serializeQuotation(row, { ...ctx, extraItemsUpdatedAt: T0 }).itemsChanged, false);
});
