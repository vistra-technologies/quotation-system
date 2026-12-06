import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addableCount,
  applyPick,
  applyPicks,
  comboFor,
  comboLabel,
  lastMatchKey,
  missingCount,
  pickStatus,
  withCombinationIssues,
} from "@/app/[orgSlug]/admin/catalog/catalog-model";
import type { FieldEntry } from "@/lib/types/field-entry";

const f = (key: string, over: Partial<FieldEntry> = {}): FieldEntry => ({
  key, label: key, type: "dropdown", required: false, basic: true, ...over,
});

test("pickStatus: exact match is added, case variant is replace for a code field and added for Matches", () => {
  assert.equal(pickStatus(["I LUF-01"], "I LUF-01", true), "added");
  assert.equal(pickStatus(["i luf-01"], "I LUF-01", true), "replace");
  assert.equal(pickStatus(["i luf-01"], "I LUF-01", false), "added");
  assert.equal(pickStatus(["I LUF-01"], " I LUF-02 ", true), "add");
});

test("applyPick appends, replaces a case variant in place, and leaves an added pick alone", () => {
  assert.deepEqual(applyPick(["a", "B"], "c", true), { list: ["a", "B", "c"], renames: [] });
  assert.deepEqual(applyPick(["x", "i10 pdl", "y"], "I10 PDL", true), { list: ["x", "I10 PDL", "y"], renames: [["i10 pdl", "I10 PDL"]] });
  assert.deepEqual(applyPick(["x"], "x", true), { list: ["x"], renames: [] });
  assert.deepEqual(applyPick(["tst1"], "TST1", false), { list: ["tst1"], renames: [] });
});

test("applyPicks (Add all) adds only the missing and counts case variants of a code field", () => {
  const list = ["I LUF-01", "i10 pdl"];
  const picks = ["I LUF-01", "I LUF-02", "I10 PDL"];
  assert.equal(addableCount(list, picks, true), 2);
  assert.equal(addableCount(list, picks, false), 1);
  const out = applyPicks(list, picks, true);
  assert.deepEqual(out.list, ["I LUF-01", "I10 PDL", "I LUF-02"]);
  assert.deepEqual(out.renames, [["i10 pdl", "I10 PDL"]]);
  assert.equal(addableCount(out.list, picks, true), 0);
});

test("lastMatchKey is the last match-linked choice field in schema order", () => {
  const fields = [f("glassType"), f("thickness", { dependsOn: "glassType" }), f("film")];
  assert.equal(lastMatchKey(fields, new Set(["glassType", "thickness"])), "thickness");
  assert.equal(lastMatchKey(fields, new Set()), null);
});

test("withCombinationIssues merges combination labels under the last Matches key and feeds missingCount", () => {
  const combos = [{ glassType: "TST2", thickness: "13" }, { glassType: "TST2", thickness: "15" }];
  assert.equal(comboLabel(combos[0]), "TST2, 13");
  const merged = withCombinationIssues({ profile: ["P1"] }, "thickness", combos);
  assert.deepEqual(merged.thickness, ["TST2, 13", "TST2, 15"]);
  assert.equal(missingCount(merged), 3);
  assert.equal(withCombinationIssues({ profile: ["P1"] }, null, combos).thickness, undefined);
  assert.deepEqual(withCombinationIssues({}, "thickness", []), {});
});

test("comboFor matches the chip by value and parent group", () => {
  const combos = [{ glassType: "TST2", thickness: "13" }, { glassType: "TST1", thickness: "13" }];
  const thickness = { key: "thickness", dependsOn: "glassType" };
  assert.deepEqual(comboFor(combos, thickness, "TST2", "13"), { glassType: "TST2", thickness: "13" });
  assert.equal(comboFor(combos, thickness, "TST3", "13"), null);
  assert.equal(comboFor(combos, thickness, "TST2", "10"), null);
});
