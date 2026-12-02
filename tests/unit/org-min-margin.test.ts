import { test } from "node:test";
import assert from "node:assert/strict";
import { MIN_MARGIN_ERROR_MESSAGES, parseMinMarginPct } from "../../lib/org-min-margin";

/** Stage 39 Batch 3 (S39-D1, AC5): the one pure margin validator used by the settings route and the form. */

const ok = (raw: unknown) => {
  const r = parseMinMarginPct(raw);
  assert.ok(r.ok, `expected ${JSON.stringify(raw)} to be accepted`);
  return r.ok ? r.value : undefined;
};
const err = (raw: unknown) => {
  const r = parseMinMarginPct(raw);
  assert.ok(!r.ok, `expected ${JSON.stringify(raw)} to be rejected`);
  return r.ok ? undefined : r.error;
};

test("null clears; numbers and numeric strings normalise to 2 dp", () => {
  assert.equal(ok(null), null);
  assert.equal(ok(20), "20.00");
  assert.equal(ok("20"), "20.00");
  assert.equal(ok(22.5), "22.50");
  assert.equal(ok("22.5"), "22.50");
  assert.equal(ok("22.37"), "22.37");
  assert.equal(ok(" 7.05 "), "7.05");
  assert.equal(ok("007"), "7.00");
});

test("0 is a value, distinct from null", () => {
  assert.equal(ok(0), "0.00");
  assert.equal(ok("0"), "0.00");
  assert.equal(ok("0.00"), "0.00");
  assert.notEqual(ok(0), null);
});

test("boundaries: 99.99 accepted, 100 and above are range errors", () => {
  assert.equal(ok(99.99), "99.99");
  assert.equal(ok("99.99"), "99.99");
  assert.equal(err(100), "range");
  assert.equal(err(120), "range");
  assert.equal(err("100.00"), "range");
});

test("more than 2 decimals is a decimals error, not rounded", () => {
  assert.equal(err(12.345), "decimals");
  assert.equal(err("22.375"), "decimals");
  assert.equal(err("1.000"), "decimals");
});

test("negatives, non numbers, comma, exponent, empty and other types are format errors", () => {
  for (const raw of [-1, "-1", "-0", "abc", "1,5", "22,5 percent", "1e2", 1e-7, "", "   ", ".5", "5.", "+5", true, false, {}, [], undefined, NaN, Infinity]) {
    assert.equal(err(raw), "format", JSON.stringify(raw));
  }
});

test("every error code has user-facing text without dashes", () => {
  for (const msg of Object.values(MIN_MARGIN_ERROR_MESSAGES)) {
    assert.ok(msg.length > 0);
    assert.ok(!/[–—]/.test(msg));
  }
});
