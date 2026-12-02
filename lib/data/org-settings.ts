import { prisma } from "@/lib/prisma";
import type { SessionData } from "@/lib/session";

const SETTINGS_SELECT = { defaultCurrency: true, minMarginPct: true } as const;

/** The API shape: the margin is a 2-dp string (Decimal#toFixed, no float math) or null. */
function toSettings(row: { defaultCurrency: string; minMarginPct: { toFixed(dp: number): string } | null }) {
  return { defaultCurrency: row.defaultCurrency, minMarginPct: row.minMarginPct ? row.minMarginPct.toFixed(2) : null };
}

/** The session org's settings (Stage 38, margin added Stage 39). Scoped by session.organizationId, never a client id. */
export async function getOrgSettings(session: SessionData) {
  const row = await prisma.organization.findUnique({
    where: { id: session.organizationId },
    select: SETTINGS_SELECT,
  });
  return row ? toSettings(row) : null;
}

/**
 * Update the session org's settings. Only the keys present are written (`minMarginPct: null` clears it).
 * The caller validated the values (isSupportedCurrency, parseMinMarginPct).
 */
export async function updateOrgSettings(
  session: SessionData,
  patch: { defaultCurrency?: string; minMarginPct?: string | null },
) {
  const row = await prisma.organization.update({
    where: { id: session.organizationId },
    data: {
      ...(patch.defaultCurrency !== undefined ? { defaultCurrency: patch.defaultCurrency } : {}),
      ...(patch.minMarginPct !== undefined ? { minMarginPct: patch.minMarginPct } : {}),
    },
    select: SETTINGS_SELECT,
  });
  return toSettings(row);
}
