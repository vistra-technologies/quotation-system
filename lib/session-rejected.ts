import { getCookiePrefix } from "@/lib/cookie-prefix";
import { prisma } from "@/lib/prisma";
import { log } from "@/lib/logger";
import { setContext } from "@/lib/log-context";
import { readCookie } from "@/lib/device-cookie";

/**
 * Hotfix 2026-12-02: a sudden logout used to leave no trace. When a request carries a session_token cookie
 * but better-auth resolves no session, log `sessionRejected` with a reason.
 *
 * Reasons: `not_found` (no row: revoked, never existed, or purged; better-auth DELETES revoked rows, so
 * "revoked" cannot be told apart) and `expired` (row found, expiresAt in the past; userId is then known).
 * Never logs the token. Only called from the two session checks, only when a cookie is present, so a
 * visitor with no cookie costs nothing. Fails quietly: logging must never break a request.
 */
export function sessionTokenFromCookieHeader(
  header: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const prefix = getCookiePrefix(env);
  for (const name of [`__Secure-${prefix}.session_token`, `${prefix}.session_token`]) {
    const raw = readCookie(header, name);
    if (!raw) continue;
    let value = raw;
    try {
      value = decodeURIComponent(raw);
    } catch {
      // keep the raw value
    }
    // The cookie value is `<token>.<signature>`; the row is read by the unsigned token part only.
    const token = value.split(".")[0];
    return token || null;
  }
  return null;
}

export type RejectedReason = "not_found" | "expired";

export function classifyRejectedSession(
  row: { expiresAt: Date; userId: string } | null,
  now: Date = new Date(),
): { reason: RejectedReason; userId?: string } {
  if (!row) return { reason: "not_found" };
  if (row.expiresAt.getTime() < now.getTime()) return { reason: "expired", userId: row.userId };
  // A row exists and is live: the signature did not verify (forged or foreign secret). Nothing to trust.
  return { reason: "not_found" };
}

export async function logRejectedSession(cookieHeader: string | null | undefined): Promise<void> {
  try {
    const token = sessionTokenFromCookieHeader(cookieHeader);
    if (!token) return;
    const row = await prisma.session.findUnique({ where: { token }, select: { expiresAt: true, userId: true } });
    const { reason, userId } = classifyRejectedSession(row);
    if (userId) setContext({ userId });
    log.warn("sessionRejected", { reason });
  } catch {
    // never let diagnostics fail a request
  }
}
