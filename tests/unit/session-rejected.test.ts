import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRejectedSession, sessionTokenFromCookieHeader } from "../../lib/session-rejected";

test("token is read by the prefix-derived name, secure or plain, and the signature is dropped", () => {
  assert.equal(sessionTokenFromCookieHeader("a=1; __Secure-qs.session_token=tok123.sig%3D; b=2", {}), "tok123");
  assert.equal(sessionTokenFromCookieHeader("qs.session_token=tok9.sig", {}), "tok9");
  assert.equal(sessionTokenFromCookieHeader("__Secure-qs-stg.session_token=stgtok.sig", { COOKIE_PREFIX: "qs-stg" }), "stgtok");
});

test("a cookie of another prefix, or none, yields no token (no DB read, no log)", () => {
  assert.equal(sessionTokenFromCookieHeader("__Secure-qs.session_token=tok.sig", { COOKIE_PREFIX: "qs-stg" }), null);
  assert.equal(sessionTokenFromCookieHeader("a=1", {}), null);
  assert.equal(sessionTokenFromCookieHeader(null, {}), null);
});

test("classification: no row is not_found; an expired row is expired with its userId; a live row is not_found without userId", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  assert.deepEqual(classifyRejectedSession(null, now), { reason: "not_found" });
  assert.deepEqual(classifyRejectedSession({ expiresAt: new Date("2026-12-01T00:00:00Z"), userId: "u1" }, now), { reason: "expired", userId: "u1" });
  assert.deepEqual(classifyRejectedSession({ expiresAt: new Date("2026-12-09T00:00:00Z"), userId: "u1" }, now), { reason: "not_found" });
});
