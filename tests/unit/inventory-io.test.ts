import { test } from "node:test";
import assert from "node:assert/strict";
import {
  diffInventory,
  exportBody,
  hashDiff,
  parseImportFile,
  type CurrentItem,
  type ImportTypeInfo,
} from "../../lib/inventory-io";

const GLASS: ImportTypeInfo = {
  id: "t-glass",
  code: "GLASS",
  name: "Glass",
  fields: [
    { key: "glassType", label: "Glass type", type: "dropdown", required: true, basic: true, inventoryLinked: true },
    { key: "thickness", label: "Thickness", type: "dropdown", required: true, basic: true },
  ],
  fieldOptionsConfig: {
    glassType: { options: ["ID1", "ID6"] },
    thickness: { options: ["10", "10.38"] },
  },
};
const DOOR: ImportTypeInfo = {
  id: "t-door",
  code: "DOOR",
  name: "Door",
  fields: [{ key: "hardware", label: "Hardware", type: "dropdown", required: false, basic: true, inventoryLinked: true }],
  fieldOptionsConfig: { hardware: { options: ["Hinge"] } },
};
const ctx = { types: [GLASS, DOOR] };

function item(over: Partial<CurrentItem> & { code: string }): CurrentItem {
  return {
    id: `id-${over.code}`,
    name: over.code,
    measurementUnit: "m²",
    perUnitQuantity: 1,
    attributes: {},
    active: true,
    componentTypeId: "t-glass",
    soldInWholePacks: true,
    partKey: null,
    ...over,
  };
}

const NOW = new Date("2026-12-06T10:00:00Z");
const off = { deactivateMissing: false };
const on = { deactivateMissing: true };

test("export has no price key and no id, and is sorted by code", () => {
  const withPrices = { ...item({ code: "B" }), prices: [{ price: 5 }], price: 9 } as CurrentItem;
  const body = exportBody([withPrices, item({ code: "A" })], ctx.types, NOW);
  assert.deepEqual(body.items.map((i) => i.code), ["A", "B"]);
  const text = JSON.stringify(body);
  assert.ok(!/price/i.test(text));
  assert.ok(!text.includes('"id"'));
  assert.equal(body.formatVersion, 1);
});

test("round trip: export then import is an empty diff, even with a drifted Matches row", () => {
  const current = [
    item({ code: "A", attributes: { glassType: "ID1", thickness: "10" }, partKey: "glassType", perUnitQuantity: 2.5 }),
    item({ code: "B", componentTypeId: null, active: false }),
    // a stored row the live schema no longer offers must still round trip
    item({ code: "C", attributes: { gone: "x" } }),
    item({ code: "D", measurementUnit: "legacy-unit" }),
  ];
  const body = exportBody(current, ctx.types, NOW);
  const d = diffInventory(current, JSON.parse(JSON.stringify(body)).items, ctx, off);
  assert.deepEqual(d.errors, []);
  assert.equal(d.added.length + d.changed.length, 0);
  assert.equal(d.unchanged, 4);
  assert.equal(d.notInFile.length, 0);
});

test("added, changed (before and after), unchanged", () => {
  const current = [item({ code: "A", name: "Old" }), item({ code: "S" })];
  const d = diffInventory(
    current,
    [
      { code: "A", name: "New", measurementUnit: "m²", componentType: "GLASS" },
      { code: "S", name: "S", measurementUnit: "m²", componentType: "GLASS" },
      { code: "N", name: "New item", measurementUnit: "pieces", componentType: "DOOR", perUnitQuantity: "3" },
    ],
    ctx,
    off,
  );
  assert.deepEqual(d.errors, []);
  assert.equal(d.added.length, 1);
  assert.equal(d.added[0].code, "N");
  assert.equal(d.added[0].packSize, "3 pc");
  assert.equal(d.unchanged, 1);
  assert.equal(d.changed.length, 1);
  assert.deepEqual(d.changed[0].fields, [{ field: "Name", before: "Old", after: "New", risky: false }]);
  assert.equal(d.changed[0].risky, false);
  assert.deepEqual(d.writes.updates[0].patch, { name: "New" });
});

test("missing items: toggle off changes nothing, toggle on deactivates only active items of types in the file", () => {
  const current = [
    item({ code: "G1" }),
    item({ code: "G2" }),
    item({ code: "G3", active: false }),
    item({ code: "D1", componentTypeId: "t-door" }),
    item({ code: "X1", componentTypeId: null }),
  ];
  const file = [{ code: "G1", name: "G1", measurementUnit: "m²", componentType: "GLASS" }];
  const offD = diffInventory(current, file, ctx, off);
  assert.deepEqual(offD.notInFile.map((m) => m.code), ["G2"]);
  assert.deepEqual(offD.deactivated, []);
  assert.equal(offD.writes.deactivate.length, 0);
  const onD = diffInventory(current, file, ctx, on);
  assert.deepEqual(onD.deactivated.map((m) => m.code), ["G2"]);
  assert.deepEqual(onD.writes.deactivate, [{ id: "id-G2", code: "G2" }]);
  // Unassigned items are never deactivated, even when the file has a type-less row (Q-D88)
  const withNull = diffInventory(current, [...file, { code: "NEW", name: "n", measurementUnit: "m²" }], ctx, on);
  assert.deepEqual(withNull.deactivated.map((m) => m.code), ["G2"]);
  assert.ok(!withNull.notInFile.some((m) => m.code === "X1"));
});

test("price keys are ignored and counted once per item", () => {
  const d = diffInventory(
    [],
    [
      { code: "A", name: "A", measurementUnit: "m²", prices: [{ currency: "AED", price: 5 }], price: 4 },
      { code: "B", name: "B", measurementUnit: "m²", currency: "USD" },
      { code: "C", name: "C", measurementUnit: "m²" },
    ],
    ctx,
    off,
  );
  assert.equal(d.ignoredPriceFields, 2);
  assert.deepEqual(d.errors, []);
  assert.equal(d.added.length, 3);
  assert.ok(!JSON.stringify(d.writes).toLowerCase().includes("price"));
});

test("a duplicate code is an error on each row", () => {
  const d = diffInventory(
    [],
    [
      { code: "A", name: "A", measurementUnit: "m²" },
      { code: "D", name: "D", measurementUnit: "m²" },
      { code: "D", name: "D2", measurementUnit: "m²" },
    ],
    ctx,
    off,
  );
  assert.deepEqual(
    d.errors.map((e) => [e.row, e.code, e.message]),
    [
      [2, "D", "Code appears twice in the file (rows 2 and 3)."],
      [3, "D", "Code appears twice in the file (rows 2 and 3)."],
    ],
  );
});

test("every error kind is reported together, nothing is added for the bad rows", () => {
  const d = diffInventory(
    [],
    [
      { code: "T", name: "T", measurementUnit: "m²", componentType: "GLAZING" },
      { code: "P", name: "P", measurementUnit: "m²", componentType: "GLASS", partKey: "thickness" },
      { code: "U", name: "U", measurementUnit: "meter" },
      { code: "Q", name: "Q", measurementUnit: "m²", perUnitQuantity: "3,5" },
      { code: "Z", name: "Z", measurementUnit: "m²", perUnitQuantity: 0 },
      { code: "M", name: "M", measurementUnit: "m²", componentType: "GLASS", attributes: { glassType: "ID9" } },
      { code: "E", name: "  ", measurementUnit: "m²" },
      { code: "R", name: "R", measurementUnit: "m²", attributes: { glassType: "ID1" } },
      { code: "OK", name: "OK", measurementUnit: "m²" },
    ],
    ctx,
    off,
  );
  const byRow = new Map(d.errors.map((e) => [e.row, e.message] as const));
  assert.equal(byRow.get(1), "Component type GLAZING does not exist in this organization.");
  assert.equal(byRow.get(2), "Part thickness is not an Inventory field of Glass.");
  assert.match(byRow.get(3) ?? "", /^Unit "meter" is not a known unit\. Use one of: metres, pieces/);
  assert.equal(byRow.get(4), 'Pack size "3,5" is not a number.');
  assert.equal(byRow.get(5), "Pack size must be greater than 0.");
  assert.match(byRow.get(6) ?? "", /"ID9" is not a value this organization offers/);
  assert.equal(byRow.get(7), "Name is required.");
  assert.equal(byRow.get(8), "Matches rows need a component type.");
  assert.equal(d.errors.length, 8);
  assert.deepEqual(d.added.map((a) => a.code), ["OK"]);
});

test("each S42a-10 field is flagged risky and none blocks", () => {
  const base = item({ code: "A", attributes: { glassType: "ID1" }, componentTypeId: "t-glass" });
  const row = { code: "A", name: "A", measurementUnit: "m²", componentType: "GLASS", attributes: { glassType: "ID1" } };
  const cases: Array<[string, Record<string, unknown>]> = [
    ["Unit", { measurementUnit: "pieces" }],
    ["Pack size", { perUnitQuantity: 4 }],
    ["Sold in whole packs", { soldInWholePacks: false }],
    ["Matches", { attributes: { glassType: "ID6" } }],
    ["Active", { active: false }],
  ];
  for (const [field, over] of cases) {
    const d = diffInventory([base], [{ ...row, ...over }], ctx, off);
    assert.deepEqual(d.errors, [], field);
    assert.equal(d.changed[0].risky, true, field);
    assert.ok(d.changed[0].fields.some((f) => f.field === field && f.risky), field);
  }
  // a name or part change alone is not risky
  const plain = diffInventory([base], [{ ...row, name: "Other" }], ctx, off);
  assert.equal(plain.changed[0].risky, false);
  assert.equal(plain.riskyCount, 0);
  // reactivating is not risky; deactivation by the toggle is counted
  const reactivated = diffInventory([item({ code: "A", active: false })], [{ ...row, attributes: {} }], ctx, off);
  assert.equal(reactivated.changed[0].risky, false);
  const toggled = diffInventory([base, item({ code: "B" })], [row], ctx, on);
  assert.equal(toggled.riskyCount, 1);
});

test("hash is stable, the same for both switch values, and changes with the diff", () => {
  const current = [item({ code: "A" }), item({ code: "B" })];
  const fileA = [{ code: "A", name: "A2", measurementUnit: "m²", componentType: "GLASS" }];
  const h1 = hashDiff(diffInventory(current, fileA, ctx, off));
  assert.equal(h1, hashDiff(diffInventory(current, fileA, ctx, off)));
  assert.equal(h1, hashDiff(diffInventory(current, fileA, ctx, on)));
  // a change to the not-in-file set changes it
  assert.notEqual(h1, hashDiff(diffInventory([...current, item({ code: "C" })], fileA, ctx, on)));
  const fileB = [{ code: "A", name: "A3", measurementUnit: "m²", componentType: "GLASS" }];
  assert.notEqual(h1, hashDiff(diffInventory(current, fileB, ctx, off)));
  // an unrelated edit to an item the file does not touch does not change the hash
  const edited = [item({ code: "A" }), item({ code: "B", name: "renamed" })];
  assert.equal(h1, hashDiff(diffInventory(edited, fileA, ctx, off)));
  // but an edit to a listed item does
  const editedA = [item({ code: "A", measurementUnit: "pieces" }), item({ code: "B" })];
  assert.notEqual(h1, hashDiff(diffInventory(editedA, fileA, ctx, off)));
});

test("parseImportFile: version, shape and the 2000 item cap", () => {
  assert.equal(parseImportFile({ formatVersion: 1, items: [] }).ok, true);
  for (const bad of [null, [], "x", {}, { formatVersion: 2, items: [] }, { formatVersion: 1 }, { formatVersion: 1, items: {} }]) {
    assert.equal(parseImportFile(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(parseImportFile({ formatVersion: 1, items: new Array(2000).fill({}) }).ok, true);
  assert.equal(parseImportFile({ formatVersion: 1, items: new Array(2001).fill({}) }).ok, false);
});

test("error and field text carries no em or en dash", () => {
  const d = diffInventory(
    [item({ code: "A" })],
    [
      { code: "T", name: "T", measurementUnit: "x", componentType: "NOPE", partKey: "k", perUnitQuantity: "z" },
      { code: "A", name: "n", measurementUnit: "pieces", perUnitQuantity: 3 },
    ],
    ctx,
    off,
  );
  const text = JSON.stringify(d);
  assert.ok(!/[–—]/.test(text));
  assert.ok(d.errors.length > 0);
});
