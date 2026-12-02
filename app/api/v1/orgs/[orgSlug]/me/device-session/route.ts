import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiUnauthorized } from "@/lib/api-error";
import { revokeOwnSessionById } from "@/lib/data/device-session";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";
import {
  DEVICE_COOKIE_MAX_AGE,
  deviceCookieName,
  previousDeviceSessionId,
  readCookie,
} from "@/lib/device-cookie";

// Never cached: reads the session cookie and writes.
export const dynamic = "force-dynamic";

// ─── POST /api/v1/orgs/[orgSlug]/me/device-session ───────────────────────────

/**
 * Device recognition for the login dialog (hotfix 2026-12-02). Called by the login form right after a
 * successful sign-in, before it lists sessions.
 *
 * Reads the httpOnly `<prefix>.device` cookie, which holds the id of the session created for this browser
 * at its previous sign-in. If that session belongs to the SAME user and is not the current one, it is
 * revoked silently (so the "log out the other session" dialog does not fire for the user's own stale
 * session). The cookie is then re-set to the current session id. A missing, garbage, foreign-user or
 * already-gone value changes nothing but the cookie; another user's session is never touched (the delete
 * is scoped to the caller's userId).
 *
 * Auth: any authenticated org member, no permission gate (same as GET /me). 401 no session, 403 other org,
 * 404 unknown org. Body: none. Response: `{ revokedPrevious: boolean }`. The cookie holds a session id,
 * never the token.
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/me/device-session",
  async (request: Request, { params }: { params: Promise<{ orgSlug: string }> }) => {
    const { orgSlug } = await params;

    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      throw err;
    }

    // getApiSession returns the user, not the session row: resolve this request's own session id.
    const current = await auth.api.getSession({ headers: request.headers });
    const currentSessionId = current?.session.id;
    if (!currentSessionId) return apiUnauthorized("Not authenticated");

    const secure = new URL(request.url).protocol === "https:";
    const name = deviceCookieName(secure);
    const previousId = previousDeviceSessionId(readCookie(request.headers.get("cookie"), name), currentSessionId);

    let revokedPrevious = false;
    if (previousId) {
      // Scoped to the caller: a cookie naming someone else's session deletes nothing.
      revokedPrevious = await revokeOwnSessionById(session.userId, previousId);
    }
    log.info("deviceSession", { revokedPrevious });

    const response = NextResponse.json({ revokedPrevious });
    response.cookies.set(name, currentSessionId, {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      maxAge: DEVICE_COOKIE_MAX_AGE,
      // Same scope as the session cookie, so one browser has one device cookie across org subdomains.
      ...(process.env.CROSS_SUBDOMAIN_COOKIES_ENABLED === "true" ? { domain: ".easeetool.com" } : {}),
    });
    return response;
  },
);
