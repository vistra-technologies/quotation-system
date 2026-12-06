import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeMatchRows, inventoryPicksOf, type PickItem } from "@/lib/inventory-picks";
import type { FieldEntry } from "@/lib/types/field-entry";

const f = (key: string, over: Partial<FieldEntry> = {}): FieldEntry => ({
  key, label: key, type: "dropdown", required: false, basic: true, ...over,
});

const FIELDS = [
  f("glassType", { inventoryLinked: true }),
  f("thickness", { dependsOn: "glassType", inventoryLinked: true }),
  f("profile", { inventoryLinked: true }),
  f("note", { type: "field", inventoryLinked: true }),
  f("plain"),
];
const it = (code: string, partKey: string | null, rows: Record<string, string> = {}, active = true): PickItem => ({
  code, partKey, active, rows,
});

test("code field: codes of active items with that partKey, numeric aware order", () => {
  const picks = inventoryPicksOf(
    FIELDS,
    [it("I LUF-10", "profile"), it("I LUF-02", "profile"), it("I LUF-01", "profile"), it("OTHER", null), it("X", "other")],
    new Set(["glassType", "thickness"]),
  );
  assert.deepEqual(picks.profile, ["I LUF-01", "I LUF-02", "I LUF-10"]);
});

test("inactive items never appear, a NULL partKey is ignored", () => {
  const picks = inventoryPicksOf(FIELDS, [it("A", "profile", {}, false), it("B", null), it("C", "profile")], new Set());
  assert.deepEqual(picks.profile, ["C"]);
});

test("Matches field: distinct row values over active items, no parent filter", () => {
  const picks = inventoryPicksOf(
    FIELDS,
    [
      it("P1", null, { glassType: "TST1", thickness: "10" }),
      it("P2", null, { glassType: "TST2", thickness: "10" }),
      it("P3", null, { glassType: "TST2", thickness: "13" }),
      it("P4", null, { glassType: "GONE", thickness: "99" }, false),
    ],
    new Set(["glassType", "thickness"]),
  );
  assert.deepEqual(picks.glassType, ["TST1", "TST2"]);
  assert.deepEqual(picks.thickness, ["10", "13"]);
});

test("non-linked and non-choice fields get no entry; a linked field with no items gets an empty list", () => {
  const picks = inventoryPicksOf(FIELDS, [], new Set());
  assert.equal("plain" in picks, false);
  assert.equal("note" in picks, false);
  assert.deepEqual(picks.profile, []);
});

test("dedupeMatchRows keeps one entry per distinct active and rows pair", () => {
  const out = dedupeMatchRows([
    { active: true, rows: { a: "1", b: "2" } },
    { active: true, rows: { b: "2", a: "1" } },
    { active: false, rows: { a: "1", b: "2" } },
    { active: true, rows: { a: "1" } },
  ]);
  assert.equal(out.length, 3);
});
