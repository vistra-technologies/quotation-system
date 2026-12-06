import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiForbidden, apiServerError } from "@/lib/api-error";
import { requirePermission, PERMISSIONS, ForbiddenError } from "@/lib/rbac";
import { previewInventoryImport } from "@/lib/data/inventory-io";
import { readImportRequest } from "@/lib/inventory-import-request";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";

// Never cached: reads the session cookie and live DB data.
export const dynamic = "force-dynamic";

// ─── POST /api/v1/orgs/[orgSlug]/inventory/import/preview ────────────────────

/**
 * Diff an export file against the org's Inventory and return it; writes nothing (Stage 42a B1, S42a-4).
 * Body: `{ file, deactivateMissing? }`. 200 with the diff (row errors are listed with `canApply: false`);
 * 400 for a structural problem (not JSON, unknown formatVersion, over 2000 items or 2 MB). Auth: MANAGE_PRICING.
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/inventory/import/preview",
  async (request: Request, { params }: { params: Promise<{ orgSlug: string }> }) => {
    const { orgSlug } = await params;

    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[POST /api/v1/orgs/[orgSlug]/inventory/import/preview]", { err });
      return apiServerError();
    }

    try {
      await requirePermission(session, PERMISSIONS.MANAGE_PRICING);
    } catch (err) {
      if (err instanceof ForbiddenError) return apiForbidden(err.message);
      log.error("[POST /api/v1/orgs/[orgSlug]/inventory/import/preview] requirePermission", { err });
      return apiServerError();
    }

    const req = await readImportRequest(request);
    if (!req.ok) return req.response;

    try {
      const preview = await previewInventoryImport(session, req.file, { deactivateMissing: req.deactivateMissing });
      return NextResponse.json(preview);
    } catch (err) {
      log.error("[POST /api/v1/orgs/[orgSlug]/inventory/import/preview] previewInventoryImport", { err });
      return apiServerError();
    }
  },
);
