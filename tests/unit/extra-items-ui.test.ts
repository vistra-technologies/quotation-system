import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  customErrors,
  customValid,
  filterPicker,
  parseQuantity,
  pickerChips,
  toPutRows,
  type PickerItem,
} from "@/lib/extra-items-ui";
import { sectionsOf, lineKey } from "@/lib/quotation/present";
import { buildOtherPdfTable } from "@/lib/summary/pdf-rows";
import type { EnrichedExtraItem } from "@/lib/extra-items";

const items: PickerItem[] = [
  { code: "GL-10", name: "Clear glass 10 mm", unit: "m²", componentTypeId: "t-glass" },
  { code: "DR-HNG", name: "Hinge", unit: "pieces", componentTypeId: "t-door" },
  { code: "SIL-CLR", name: "Silicone clear", unit: "pieces", componentTypeId: null },
];

test("parseQuantity: above 0, at most 3 decimals, every unit (Q-D66)", () => {
  assert.equal(parseQuantity("4"), 4);
  assert.equal(parseQuantity("38.5"), 38.5);
  assert.equal(parseQuantity("0.125"), 0.125);
  assert.equal(parseQuantity("0"), null);
  assert.equal(parseQuantity(""), null);
  assert.equal(parseQuantity("1.2345"), null);
  assert.equal(parseQuantity("-1"), null);
  assert.equal(parseQuantity("1,5"), null);
  assert.equal(parseQuantity("abc"), null);
});

test("customErrors: name, quantity and unit rules; Add stays disabled until valid", () => {
  assert.deepEqual(customErrors({ name: "", quantity: "1", unit: "" }), { name: true, quantity: false, unit: true });
  assert.equal(customErrors({ name: "x".repeat(121), quantity: "1", unit: "m" }).name, true);
  assert.equal(customErrors({ name: "x".repeat(120), quantity: "0", unit: "m" }).quantity, true);
  assert.equal(customValid({ name: " Sticker ", quantity: "38.5", unit: "metres" }), true);
  assert.equal(customValid({ name: "  ", quantity: "1", unit: "metres" }), false);
});

test("pickerChips: All, types A to Z that have items, then Shared for no type", () => {
  const chips = pickerChips(items, [{ id: "t-glass", name: "Partition" }, { id: "t-door", name: "Door" }, { id: "t-empty", name: "Empty" }], "Shared", "All");
  assert.deepEqual(chips.map((c) => [c.key, c.label, c.count]), [["all", "All", 3], ["t-door", "Door", 1], ["t-glass", "Partition", 1], ["none", "Shared", 1]]);
});

test("filterPicker: search on code or name within the chip", () => {
  assert.deepEqual(filterPicker(items, "sil", "all").map((i) => i.code), ["SIL-CLR"]);
  assert.deepEqual(filterPicker(items, "HINGE", "all").map((i) => i.code), ["DR-HNG"]);
  assert.deepEqual(filterPicker(items, "", "none").map((i) => i.code), ["SIL-CLR"]);
  assert.deepEqual(filterPicker(items, "", "t-glass").map((i) => i.code), ["GL-10"]);
  assert.deepEqual(filterPicker(items, "hinge", "t-glass"), []);
});

test("toPutRows: enrichment fields are dropped and no price key exists", () => {
  const rows: EnrichedExtraItem[] = [
    { id: "a", kind: "INVENTORY", code: "GL-10", quantity: 2, itemName: "Clear glass", itemUnit: "m²" },
    { id: "b", kind: "FREE", name: "Sticker", quantity: 3, unit: "metres" },
  ];
  const out = toPutRows(rows) as Array<Record<string, unknown>>;
  assert.deepEqual(out[0], { id: "a", kind: "INVENTORY", code: "GL-10", quantity: 2 });
  assert.deepEqual(out[1], { id: "b", kind: "FREE", name: "Sticker", quantity: 3, unit: "metres" });
  assert.ok(out.every((r) => !("price" in r)));
});

test("sectionsOf: Other lines group by source (never by slot), come last, titled 'Other'", () => {
  const base = { name: "n", unit: "pieces", perUnitQuantity: 1, quantity: 1 };
  const lines = [
    { ...base, code: "A", slot: "OTHER" }, // a material line whose slot code is OTHER stays a material section
    { ...base, code: "", slot: "OTHER", source: "OTHER" as const, key: "row-1" },
    { ...base, code: "B", slot: "DOOR", source: "MATERIAL" as const },
    { ...base, code: "C", slot: "OTHER", source: "OTHER" as const, key: "row-2" },
  ];
  const sections = sectionsOf(lines, null, "Other");
  assert.deepEqual(sections.map((s) => [s.code, s.lines.map((l) => l.code)]), [["OTHER", ["A"]], ["DOOR", ["B"]], ["other", ["", "C"]]]);
  assert.equal(sections[2].title, "Other");
});

test("lineKey: Other lines use the Summary row id, material lines the code", () => {
  assert.equal(lineKey({ code: "", key: "row-1" }), "row-1");
  assert.equal(lineKey({ code: "GL-10" }), "GL-10");
});

test("buildOtherPdfTable: no price column, empty code for a custom row, null when empty", () => {
  assert.equal(buildOtherPdfTable([]), null);
  const t = buildOtherPdfTable([
    { code: "SIL-CLR", name: "Silicone", quantity: 4, unit: "pieces" },
    { code: "", name: "Sticker", quantity: 38.5, unit: "metres" },
  ])!;
  assert.deepEqual(t.head, ["Code", "Name", "Qty"]);
  assert.deepEqual(t.body, [["SIL-CLR", "Silicone", "4 pcs"], ["", "Sticker", "38.5 m"]]);
});

// Q-D25 (UI AC6): no em or en dash in the Other namespace, the new notice strings, or the new sources.
test("no U+2013 / U+2014 in the otherItems namespace, the summary notices or the new sources", () => {
  const root = path.join(__dirname, "../..");
  const messages = JSON.parse(readFileSync(path.join(root, "messages/en.json"), "utf8")) as Record<string, Record<string, string>>;
  const DASH = /[–—]/;
  const strs = [...Object.values(messages.otherItems), ...Object.values(messages.summaryNotice), messages.quotation.bannerItems, messages.quotation.pdfDisabledTooltip, messages.quotation.refreshBody];
  assert.ok(Object.keys(messages.otherItems).length > 30);
  assert.deepEqual(strs.filter((v) => DASH.test(v)), []);
  const files = [
    "app/[orgSlug]/projects/[projectId]/summary/other-section.tsx",
    "lib/extra-items-ui.ts",
  ];
  // PDF table titles (the KPI titles lost their em dash in this batch).
  const buildKpi = readFileSync(path.join(root, "lib/summary/pdf-rows.ts"), "utf8").match(/title: "[^"]*"/g) ?? [];
  assert.deepEqual(buildKpi.filter((t) => DASH.test(t)), []);
  assert.deepEqual(files.filter((f) => DASH.test(readFileSync(path.join(root, f), "utf8"))), []);
});
