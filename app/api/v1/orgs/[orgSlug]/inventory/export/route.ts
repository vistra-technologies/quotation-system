import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiForbidden, apiServerError } from "@/lib/api-error";
import { requirePermission, PERMISSIONS, ForbiddenError } from "@/lib/rbac";
import { exportInventory } from "@/lib/data/inventory-io";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";

// Never cached: reads the session cookie and live DB data.
export const dynamic = "force-dynamic";

// ─── GET /api/v1/orgs/[orgSlug]/inventory/export ─────────────────────────────

/**
 * Download the org's Inventory as a JSON file (Stage 42a B1, S42a-1): every item, active and inactive, keyed by
 * code. No prices, no ids. Auth: MANAGE_PRICING.
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/inventory/export",
  async (request: Request, { params }: { params: Promise<{ orgSlug: string }> }) => {
    const { orgSlug } = await params;

    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[GET /api/v1/orgs/[orgSlug]/inventory/export]", { err });
      return apiServerError();
    }

    try {
      await requirePermission(session, PERMISSIONS.MANAGE_PRICING);
    } catch (err) {
      if (err instanceof ForbiddenError) return apiForbidden(err.message);
      log.error("[GET /api/v1/orgs/[orgSlug]/inventory/export] requirePermission", { err });
      return apiServerError();
    }

    try {
      const body = await exportInventory(session);
      const day = body.exportedAt.slice(0, 10);
      return new NextResponse(JSON.stringify(body, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="inventory-${orgSlug}-${day}.json"`,
        },
      });
    } catch (err) {
      log.error("[GET /api/v1/orgs/[orgSlug]/inventory/export] exportInventory", { err });
      return apiServerError();
    }
  },
);
