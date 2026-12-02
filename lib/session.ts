import { cache } from "react";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { setContext } from "@/lib/log-context";
import { prisma } from "@/lib/prisma";
import { logRejectedSession } from "@/lib/session-rejected";

/**
 * Typed shape returned by getSession().  The authoritative organizationId comes
 * from the better-auth session record — NOT from the proxy's x-org-id header.
 */
export type SessionData = {
  userId: string;
  organizationId: string;
  roleId: string;
  externalCompanyId: string | null;
  /** true when the role is not internal (Role.isInternalRole = false) or cannot be resolved (fail closed). */
  isExternal: boolean;
  username: string;
  name: string;
};

/**
 * Server-Component-safe session accessor.
 *
 * Reads the better-auth session cookie via the auth API.  Returns null when:
 * - No session cookie is present (not logged in), or
 * - The user's `active` flag is false (instant deactivation — no session purge needed), or
 * - The user's organization is suspended (Stage 29 S29-9), or
 * - The proxy's x-org-id header is absent or does not match the session's organizationId
 *   (cross-tenant session replay guard — fail-closed).
 *
 * Wrapped in React.cache() so multiple calls within one RSC render pass (e.g. from
 * both a layout and its child page) hit the DB only once.
 */
async function getSessionImpl(): Promise<SessionData | null> {
  // Capture once so we can both pass to auth and inspect for the org-id check below.
  const requestHeaders = await headers();

  const sessionData = await auth.api.getSession({
    headers: requestHeaders,
  });

  if (!sessionData) {
    await logRejectedSession(requestHeaders.get("cookie"));
    return null;
  }

  const { user } = sessionData;

  // Instant deactivation: treat inactive users as unauthenticated.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (!(user as any).active) {
    return null;
  }

  // Cast through any because TypeScript may not resolve the additionalFields
  // generic fully here; the shape is guaranteed by the betterAuth config in
  // lib/auth.ts (organizationId, username, roleId, externalCompanyId, active).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const u = user as any;

  // Cross-tenant session replay guard.
  //
  // proxy.ts sets x-org-id from the first URL path segment on every org-scoped
  // request (e.g. /acme-glass/dashboard → x-org-id: <acme-glass uuid>).
  // Apex requests (e.g. /, /login) have no org path segment and arrive without the header.
  //
  // Fail-closed on both cases:
  //   - Header absent  → no org context; reject (apex routes don't need auth).
  //   - Header present but mismatches session's organizationId → cross-org replay; reject.
  //
  // This closes the gap where a session cookie (shared across all orgs on the one host)
  // could be replayed against a different org's path and receive a 200 with the wrong data.
  const proxyOrgId = requestHeaders.get("x-org-id");
  if (!proxyOrgId || proxyOrgId !== (u.organizationId as string)) {
    return null;
  }

  // Stage 29 (S29-9): a suspended org's existing sessions yield no page data.  One extra read, folded
  // with the role lookup below so it is still a single round of queries per render.
  const [org, role] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: u.organizationId as string },
      select: { isSuspended: true },
    }),
    prisma.role.findFirst({
      where: { id: u.roleId as string, organizationId: u.organizationId as string },
      select: { isInternalRole: true },
    }),
  ]);
  if (!org || org.isSuspended) {
    return null;
  }

  // External is decided from the role, never from the company id. Missing role or a role
  // from another org => external (fail closed).
  setContext({ orgSlug: requestHeaders.get("x-org-slug") ?? undefined, userId: u.id as string, username: typeof u.username === "string" ? u.username : undefined }); // Stage 30 log identity; x-org-slug is set/sanitised by proxy.ts alongside x-org-id
  return {
    userId: u.id as string,
    organizationId: u.organizationId as string,
    roleId: u.roleId as string,
    externalCompanyId: (u.externalCompanyId as string | null | undefined) ?? null,
    isExternal: role ? !role.isInternalRole : true,
    username: u.username as string,
    name: u.name as string,
  };
}

/**
 * React.cache()-wrapped export — deduplicates repeated getSession() calls within
 * one server render pass.  Drop-in replacement for the previous plain export;
 * all existing callers continue to work without changes.
 */
export const getSession = cache(getSessionImpl);
