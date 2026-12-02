/**
 * Cookie name prefix for the better-auth session cookie (and the device cookie).
 *
 * Production sets no COOKIE_PREFIX, so its name stays `qs` (`__Secure-qs.session_token`) and no user is
 * logged out by the change. The staging Preview sets `qs-stg`, so test and production cookies, which are
 * both scoped to `.easeetool.com`, no longer overwrite each other (hotfix 2026-12-02).
 *
 * Pure: takes the env as a parameter so it is unit-testable. An empty or whitespace value falls back to
 * `qs` (never an empty prefix, which would make better-auth use its own default name).
 */
export const DEFAULT_COOKIE_PREFIX = "qs";

export function getCookiePrefix(env: Record<string, string | undefined> = process.env): string {
  const raw = env.COOKIE_PREFIX?.trim();
  return raw ? raw : DEFAULT_COOKIE_PREFIX;
}
