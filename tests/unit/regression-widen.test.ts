/**
 * Stage 41 Batch 0: the serial re-run widening (tests/regression/fixtures/widen-serial.ts). Pure, no Playwright.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isSerialSource, idsByFile, widenFailed } from "../../tests/regression/fixtures/widen-serial";

const LIST = {
  suites: [
    {
      file: "api/serial.spec.ts",
      suites: [{ specs: [{ id: "s1" }, { id: "s2" }, { id: "s3" }] }],
    },
    { file: "api/plain.spec.ts", specs: [{ id: "p1" }, { id: "p2" }] },
  ],
};

test("isSerialSource sees mode serial and describe.serial", () => {
  assert.equal(isSerialSource(`test.describe.configure({ mode: "serial" });`), true);
  assert.equal(isSerialSource(`test.describe.serial("x", () => {});`), true);
  assert.equal(isSerialSource(`test("a", () => {});`), false);
});

test("isSerialSource ignores comments that mention serial mode", () => {
  assert.equal(isSerialSource(`// was test.describe.serial(...), mode: "serial"\n/* mode: "serial" */\ntest("a", () => {});`), false);
});

test("idsByFile groups nested specs under their file", () => {
  const m = idsByFile(LIST);
  assert.deepEqual(m.get("api/serial.spec.ts"), ["s1", "s2", "s3"]);
  assert.deepEqual(m.get("api/plain.spec.ts"), ["p1", "p2"]);
});

test("a failure in a serial file adds every test of that file", () => {
  const r = widenFailed(["s2"], idsByFile(LIST), new Set(["api/serial.spec.ts"]));
  assert.deepEqual(r.ids, ["s2", "s1", "s3"]);
  assert.deepEqual(r.widenedFiles, ["api/serial.spec.ts"]);
});

test("a failure in a non-serial file adds nothing", () => {
  const r = widenFailed(["p1"], idsByFile(LIST), new Set(["api/serial.spec.ts"]));
  assert.deepEqual(r.ids, ["p1"]);
  assert.deepEqual(r.widenedFiles, []);
});

test("no failures is a no-op; a fully failed serial file is not reported as widened", () => {
  assert.deepEqual(widenFailed([], idsByFile(LIST), new Set(["api/serial.spec.ts"])).ids, []);
  const r = widenFailed(["s1", "s2", "s3"], idsByFile(LIST), new Set(["api/serial.spec.ts"]));
  assert.deepEqual(r.widenedFiles, []);
});
