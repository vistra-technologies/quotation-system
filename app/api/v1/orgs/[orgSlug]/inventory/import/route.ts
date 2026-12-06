import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiBadRequest, apiConflict, apiForbidden, apiServerError } from "@/lib/api-error";
import { requirePermission, PERMISSIONS, ForbiddenError } from "@/lib/rbac";
import { applyInventoryImport, ImportRowErrorsError, StaleImportError } from "@/lib/data/inventory-io";
import { readImportRequest } from "@/lib/inventory-import-request";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";

// Never cached: reads the session cookie and live DB data.
export const dynamic = "force-dynamic";
// One transaction over up to 2000 items (Stage 42a B1).
export const maxDuration = 60;

// ─── POST /api/v1/orgs/[orgSlug]/inventory/import ────────────────────────────

/**
 * Apply an export file in one transaction (Stage 42a B1, S42a-5). Body: `{ file, deactivateMissing?, hash }` where
 * `hash` is the one the preview returned. The diff is recomputed inside the transaction: a different hash is 409
 * `IMPORT_STALE` (run the preview again); any row error is 422 with `errors[]` and nothing is written. Creates,
 * updates and deactivates Inventory rows only: never an `ItemPrice` row, never a delete. Auth: MANAGE_PRICING.
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/inventory/import",
  async (request: Request, { params }: { params: Promise<{ orgSlug: string }> }) => {
    const { orgSlug } = await params;

    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[POST /api/v1/orgs/[orgSlug]/inventory/import]", { err });
      return apiServerError();
    }

    try {
      await requirePermission(session, PERMISSIONS.MANAGE_PRICING);
    } catch (err) {
      if (err instanceof ForbiddenError) return apiForbidden(err.message);
      log.error("[POST /api/v1/orgs/[orgSlug]/inventory/import] requirePermission", { err });
      return apiServerError();
    }

    const req = await readImportRequest(request);
    if (!req.ok) return req.response;
    if (!req.hash) return apiBadRequest("hash is required: apply the diff returned by the preview");

    try {
      const result = await applyInventoryImport(
        session,
        req.file,
        { deactivateMissing: req.deactivateMissing },
        req.hash,
      );
      return NextResponse.json(result);
    } catch (err) {
      if (err instanceof StaleImportError) return apiConflict(err.message, { code: "IMPORT_STALE" });
      if (err instanceof ImportRowErrorsError) {
        return NextResponse.json({ error: err.message, errors: err.errors }, { status: 422 });
      }
      log.error("[POST /api/v1/orgs/[orgSlug]/inventory/import] applyInventoryImport", { err });
      return apiServerError();
    }
  },
);
