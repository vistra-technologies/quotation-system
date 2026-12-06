import { test } from "node:test";
import assert from "node:assert/strict";
import { exactKeySetsBySlot } from "@/lib/formula-set/exact-keys";
import type { FormulaDef, FormulaSetBody } from "@/lib/summary/types";

const mm = (id: string, slot: string, exactKeys?: string[]): FormulaDef => ({
  id, slot, grain: "CELL", materialMatch: exactKeys ? { itemType: slot, exactKeys } : { itemType: slot }, unit: "m²", quantity: "1",
});
const body = (formulas: FormulaDef[]): FormulaSetBody => ({ schemaVersion: 2, slots: {}, formulas });

test("no body, v1 body and a body without materialMatch give an empty map", () => {
  assert.equal(exactKeySetsBySlot(null).size, 0);
  assert.equal(exactKeySetsBySlot(undefined).size, 0);
  assert.equal(exactKeySetsBySlot({ slots: {} }).size, 0);
  const code: FormulaDef = { id: "c", slot: "GLASS", grain: "CELL", materialCode: "X", unit: "pieces", quantity: "1" };
  assert.equal(exactKeySetsBySlot(body([code])).size, 0);
});

test("every materialMatch formula of the slot declares exactKeys: all lists are returned", () => {
  const m = exactKeySetsBySlot(body([mm("a", "GLASS", ["glassType", "thickness"]), mm("b", "GLASS", ["glassType"])]));
  assert.deepEqual(m.get("GLASS"), [["glassType", "thickness"], ["glassType"]]);
});

test("a slot with one exactKeys-less materialMatch formula is omitted, whatever the order", () => {
  assert.equal(exactKeySetsBySlot(body([mm("a", "GLASS", ["glassType"]), mm("b", "GLASS")])).has("GLASS"), false);
  assert.equal(exactKeySetsBySlot(body([mm("b", "GLASS"), mm("a", "GLASS", ["glassType"])])).has("GLASS"), false);
});

test("two slots are independent", () => {
  const m = exactKeySetsBySlot(body([mm("a", "GLASS", ["glassType"]), mm("d", "DOOR", ["doorType"]), mm("e", "DOOR")]));
  assert.deepEqual([...m.keys()], ["GLASS"]);
});
