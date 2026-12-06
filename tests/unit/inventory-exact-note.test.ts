/** Stage 42a B2: the "Not billed" gap (S42a-11/12) and the import dialog helpers. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { billGap } from "../../lib/inventory-exact-note";
import { checkImportFile, exportFileName, importErrorState, CLIENT_MAX_BYTES, CLIENT_MAX_ITEMS } from "../../lib/inventory-import-ui";
import { MAX_IMPORT_BYTES, MAX_IMPORT_ITEMS } from "../../lib/inventory-io";

const EX = [["glassType", "thickness"]];

test("billGap: equal key set (any order) is billed", () => {
  assert.equal(billGap(["thickness", "glassType"], EX), null);
});
test("billGap: a subset reports what is missing", () => {
  assert.deepEqual(billGap(["glassType"], EX), { ex: ["glassType", "thickness"], missing: ["thickness"], extra: [] });
});
test("billGap: a superset reports what is not used", () => {
  assert.deepEqual(billGap(["glassType", "thickness", "film"], EX), { ex: ["glassType", "thickness"], missing: [], extra: ["film"] });
});
test("billGap: missing and not used together", () => {
  assert.deepEqual(billGap(["glassType", "film"], EX), { ex: ["glassType", "thickness"], missing: ["thickness"], extra: ["film"] });
});
test("billGap: several lists, equal to any is billed", () => {
  assert.equal(billGap(["a"], [["a", "b"], ["a"]]), null);
});
test("billGap: several lists name the closest", () => {
  const g = billGap(["a", "b", "x"], [["a", "c", "d"], ["a", "b", "c"]]);
  assert.deepEqual(g?.ex, ["a", "b", "c"]);
  assert.deepEqual(g?.missing, ["c"]);
  assert.deepEqual(g?.extra, ["x"]);
});
test("billGap: no rows, no lists or no set give no note", () => {
  assert.equal(billGap([], EX), null);
  assert.equal(billGap(["a"], []), null);
  assert.equal(billGap(["a"], undefined), null);
  assert.equal(billGap(["a"], null), null);
  assert.equal(billGap([""], EX), null, "a blank pending row is not a row");
});

test("client limits mirror the server constants", () => {
  assert.equal(CLIENT_MAX_BYTES, MAX_IMPORT_BYTES);
  assert.equal(CLIENT_MAX_ITEMS, MAX_IMPORT_ITEMS);
});
test("checkImportFile: ok, not JSON, not an object, too large, too many", () => {
  assert.equal(checkImportFile('{"formatVersion":1,"items":[]}', 30).kind, "ok");
  assert.equal(checkImportFile("nope", 4).kind, "notExport");
  assert.equal(checkImportFile("[]", 2).kind, "notExport");
  assert.equal(checkImportFile("{}", CLIENT_MAX_BYTES + 1).kind, "tooLarge");
  const big = JSON.stringify({ formatVersion: 1, items: Array.from({ length: 2001 }, () => ({})) });
  assert.deepEqual(checkImportFile(big, big.length), { kind: "tooMany", count: 2001 });
});
test("importErrorState: codes decide, IMPORT_BAD_FILE is never the 2 MB text", () => {
  assert.equal(importErrorState(400, { code: "IMPORT_TOO_LARGE" }), "tooLarge");
  assert.equal(importErrorState(400, { code: "IMPORT_BAD_FILE" }), "badFile");
  assert.equal(importErrorState(400, { error: "x" }), "failed");
  assert.equal(importErrorState(409, { code: "IMPORT_STALE" }), "stale");
  assert.equal(importErrorState(409, {}), "failed");
  assert.equal(importErrorState(422, { errors: [] }), "rowErrors");
  assert.equal(importErrorState(500, null), "failed");
});
test("exportFileName: header first, computed fallback", () => {
  assert.equal(exportFileName('attachment; filename="inventory-acme-2026-12-06.json"', "acme", new Date()), "inventory-acme-2026-12-06.json");
  assert.equal(exportFileName(null, "acme", new Date("2026-12-06T10:00:00Z")), "inventory-acme-2026-12-06.json");
});
