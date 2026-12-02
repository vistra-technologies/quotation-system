import { prisma } from "@/lib/prisma";

/**
 * Revoke one session by id, scoped to its owner (hotfix 2026-12-02, device recognition). A session id that
 * belongs to another user, or no longer exists, deletes nothing. Returns whether a row was deleted.
 * better-auth revocation is a row delete too, so this is equivalent to revokeSession for that row.
 */
export async function revokeOwnSessionById(userId: string, sessionId: string): Promise<boolean> {
  const { count } = await prisma.session.deleteMany({ where: { id: sessionId, userId } });
  return count > 0;
}
