/**
 * Stage 41 Batch 0: the serial re-run widening (tests/regression/fixtures/widen-serial.ts). Pure, no Playwright.
 * Widening is per top-level serial describe (whole file only when the serial configuration is outside any describe).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { serialLines, isSerialSource, groupsByFile, serialGroupIndexes, widenFailed } from "../../tests/regression/fixtures/widen-serial";

// serial.spec.ts: describe A at line 10 (serial, 3 tests), describe B at line 40 (not serial, 2 tests), loop-made
// describes C1 and C2 both at line 60 (not serial), plain.spec.ts has no serial declaration.
const LIST = {
  suites: [
    {
      file: "api/serial.spec.ts",
      suites: [
        { line: 10, suites: [{ specs: [{ id: "a1" }, { id: "a2" }] }], specs: [{ id: "a3" }] },
        { line: 40, specs: [{ id: "b1" }, { id: "b2" }] },
        { line: 60, specs: [{ id: "c1" }] },
        { line: 60, specs: [{ id: "c2" }] },
      ],
    },
    { file: "api/plain.spec.ts", specs: [{ id: "p1", line: 5 }], suites: [{ line: 20, specs: [{ id: "p2" }] }] },
  ],
};

test("serialLines sees mode serial and describe.serial, with correct line numbers across block comments", () => {
  const src = `import x;\n/* a\n multi-line\n comment */\ntest.describe.configure({ mode: "serial" });\ntest.describe.serial("x", () => {});\n`;
  assert.deepEqual(serialLines(src), [5, 6]);
  assert.equal(isSerialSource(src), true);
  assert.equal(isSerialSource(`test("a", () => {});`), false);
});

test("serialLines ignores comments that mention serial mode", () => {
  assert.deepEqual(serialLines(`// was test.describe.serial(...), mode: "serial"\n/* mode: "serial" */\ntest("a", () => {});`), []);
});

test("groupsByFile gives top-level items sorted by line, a describe's nested tests included", () => {
  const g = groupsByFile(LIST).get("api/serial.spec.ts")!;
  assert.deepEqual(g.map((x) => [x.line, x.describe, [...x.ids].sort()]), [
    [10, true, ["a1", "a2", "a3"]],
    [40, true, ["b1", "b2"]],
    [60, true, ["c1"]],
    [60, true, ["c2"]],
  ]);
});

test("a serial declaration inside describe A (line 12) selects only A", () => {
  const g = groupsByFile(LIST).get("api/serial.spec.ts")!;
  assert.deepEqual([...(serialGroupIndexes(g, [12]) as Set<number>)], [0]);
});

test("a serial declaration outside any describe, or before the first one, selects the whole file", () => {
  const g = groupsByFile(LIST).get("api/plain.spec.ts")!;
  assert.equal(serialGroupIndexes(g, [1]), "file"); // before the first item
  assert.equal(serialGroupIndexes(g, [7]), "file"); // owned by the bare top-level test at line 5
});

test("a failure in a serial describe adds only that describe's other tests", () => {
  const by = groupsByFile(LIST);
  const r = widenFailed(["a2"], by, new Map([["api/serial.spec.ts", [12]]]));
  assert.deepEqual(r.ids.slice(0, 1), ["a2"]);
  assert.deepEqual([...r.ids].sort(), ["a1", "a2", "a3"]);
  assert.deepEqual(r.widened, ["api/serial.spec.ts:10"]);
});

test("a failure in a non-serial describe of a file that also has a serial one adds nothing", () => {
  const r = widenFailed(["b1"], groupsByFile(LIST), new Map([["api/serial.spec.ts", [12]]]));
  assert.deepEqual(r.ids, ["b1"]);
  assert.deepEqual(r.widened, []);
});

test("loop-generated describes on one line widen together", () => {
  const r = widenFailed(["c1"], groupsByFile(LIST), new Map([["api/serial.spec.ts", [61]]]));
  assert.deepEqual(r.ids, ["c1", "c2"]);
});

test("whole-file widening when the serial configuration is outside any describe", () => {
  const r = widenFailed(["p2"], groupsByFile(LIST), new Map([["api/plain.spec.ts", [1]]]));
  assert.deepEqual(r.ids, ["p2", "p1"]);
  assert.deepEqual(r.widened, ["api/plain.spec.ts"]);
});

test("no failures is a no-op; a fully failed serial block is not reported as widened", () => {
  const by = groupsByFile(LIST);
  const lines = new Map([["api/serial.spec.ts", [12]]]);
  assert.deepEqual(widenFailed([], by, lines).ids, []);
  assert.deepEqual(widenFailed(["a1", "a2", "a3"], by, lines).widened, []);
});
