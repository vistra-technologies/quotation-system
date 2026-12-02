import { test } from "node:test";
import assert from "node:assert/strict";
import { deviceCookieName, previousDeviceSessionId, readCookie } from "../../lib/device-cookie";

test("device cookie name follows the session cookie shape and the prefix, so staging and production differ", () => {
  assert.equal(deviceCookieName(true, {}), "__Secure-qs.device");
  assert.equal(deviceCookieName(false, {}), "qs.device");
  assert.equal(deviceCookieName(true, { COOKIE_PREFIX: "qs-stg" }), "__Secure-qs-stg.device");
});

test("readCookie finds one cookie by exact name and tolerates a missing header", () => {
  const h = "a=1; __Secure-qs.device=abc_DEF-1; __Secure-qs-stg.device=zzz";
  assert.equal(readCookie(h, "__Secure-qs.device"), "abc_DEF-1");
  assert.equal(readCookie(h, "__Secure-qs-stg.device"), "zzz");
  assert.equal(readCookie(h, "qs.device"), null);
  assert.equal(readCookie(null, "x"), null);
  assert.equal(readCookie("", "x"), null);
});

test("previousDeviceSessionId: a plausible id other than the current session is returned", () => {
  assert.equal(previousDeviceSessionId("sess_Old-123", "sess_new"), "sess_Old-123");
});

test("previousDeviceSessionId: ignores the current session, empty, garbage and oversized values", () => {
  assert.equal(previousDeviceSessionId("same", "same"), null);
  assert.equal(previousDeviceSessionId("", "cur"), null);
  assert.equal(previousDeviceSessionId(null, "cur"), null);
  assert.equal(previousDeviceSessionId(undefined, "cur"), null);
  assert.equal(previousDeviceSessionId("a b", "cur"), null);
  assert.equal(previousDeviceSessionId("x'; DROP TABLE session;--", "cur"), null);
  assert.equal(previousDeviceSessionId("a".repeat(129), "cur"), null);
});
