import { test } from "node:test";
import assert from "node:assert/strict";
import { getCookiePrefix } from "../../lib/cookie-prefix";

test("defaults to qs (production name unchanged) when COOKIE_PREFIX is unset", () => {
  assert.equal(getCookiePrefix({}), "qs");
});

test("uses COOKIE_PREFIX when set (staging: qs-stg), trimmed", () => {
  assert.equal(getCookiePrefix({ COOKIE_PREFIX: "qs-stg" }), "qs-stg");
  assert.equal(getCookiePrefix({ COOKIE_PREFIX: "  qs-stg " }), "qs-stg");
});

test("an empty or whitespace value falls back to qs, never an empty prefix", () => {
  assert.equal(getCookiePrefix({ COOKIE_PREFIX: "" }), "qs");
  assert.equal(getCookiePrefix({ COOKIE_PREFIX: "   " }), "qs");
});
