import { getCookiePrefix } from "@/lib/cookie-prefix";

/**
 * Device recognition (hotfix 2026-12-02). At sign-in the server sets a long-lived httpOnly cookie whose
 * value is the id (never the token) of the session just created for this browser. At the next sign-in from
 * the same browser, that session is the user's own stale one and is revoked silently, so the "log out the
 * other session" dialog only appears for other browsers or PCs. No migration: the cookie is the memory.
 * Pure helpers only; the route does the I/O.
 */

/** About one year, in seconds. */
export const DEVICE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** Same shape as the session cookie: `[__Secure-]<prefix>.device`, so staging and production never share one. */
export function deviceCookieName(secure: boolean, env: Record<string, string | undefined> = process.env): string {
  return `${secure ? "__Secure-" : ""}${getCookiePrefix(env)}.device`;
}

/** Value of one cookie from a Cookie header, or null. First match wins; values are not decoded. */
export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/**
 * The session id to revoke for this sign-in, or null. A value that is empty, absurdly long, contains
 * anything but id characters, or equals the current session is ignored. Ownership is NOT decided here:
 * the revoke query is scoped to the signed-in user's id, so another user's session is never touched.
 */
export function previousDeviceSessionId(cookieValue: string | null | undefined, currentSessionId: string): string | null {
  if (!cookieValue || cookieValue.length > 128) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(cookieValue)) return null;
  if (cookieValue === currentSessionId) return null;
  return cookieValue;
}
