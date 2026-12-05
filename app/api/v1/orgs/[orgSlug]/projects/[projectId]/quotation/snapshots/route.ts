import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiServerError } from "@/lib/api-error";
import { exportQuotationSnapshot, listQuotationSnapshots } from "@/lib/data/quotation-snapshots";
import { log } from "@/lib/logger";
import { PERMISSIONS } from "@/lib/rbac";
import { quotationGate } from "@/lib/quotation-api";
import { exportResponse, listResponse } from "@/lib/quotation-snapshots-api";
import { withRoute } from "@/lib/with-route";

// Never cached: reads session cookie and live DB data.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgSlug: string; projectId: string }> };

// ─── GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots ────────────────────────────────

/**
 * The quotation's history, newest first (Stage 41, Q-D76, D7, D10): `{ snapshots: [{ id, revision, quotationNumber,
 * number, createdAt, createdByName, currency, grandTotal, validUntil }] }`. List columns only: the body is never selected.
 *
 * Auth: QUOTE + the project ownership filter. 404 project (foreign or unknown), 404 `NO_QUOTATION`.
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId } = await params;
    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots]", { err });
      return apiServerError();
    }
    const denied = await quotationGate(session, PERMISSIONS.QUOTE, "GET quotation/snapshots");
    if (denied) return denied;
    try {
      return listResponse(await listQuotationSnapshots(session, projectId));
    } catch (err) {
      log.error("[GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots] listQuotationSnapshots", { err });
      return apiServerError();
    }
  },
);

// ─── POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots ──────────────────────────────

/**
 * Save the copy for a PDF export (Stage 41, Q-D76, S41-5, S41-6). NO request body is read: the server builds the copy
 * from the stored quotation, the project header and the calculation, so a client cannot supply content. Same content as
 * the latest copy returns it with 200 and writes nothing; otherwise revision max + 1 is written and returned with 201
 * (`{ snapshot: { ...list columns, body } }`, the body the PDF is built from).
 *
 * Auth: QUOTE + ownership. 404 project / `NO_QUOTATION`; 422 `INCOMPLETE` while any line is unpriced (the PDF button's gate).
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId } = await params;
    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots]", { err });
      return apiServerError();
    }
    const denied = await quotationGate(session, PERMISSIONS.QUOTE, "POST quotation/snapshots");
    if (denied) return denied;
    try {
      return exportResponse(await exportQuotationSnapshot(session, projectId));
    } catch (err) {
      log.error("[POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots] exportQuotationSnapshot", { err });
      return apiServerError();
    }
  },
);
