import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import {
  apiForbidden,
  apiNotFound,
  apiBadRequest,
  apiConflict,
  apiServerError,
} from "@/lib/api-error";
import { requirePermission, PERMISSIONS, ForbiddenError } from "@/lib/rbac";
import {
  getExternalCompanyDetails,
  updateExternalCompany,
  deleteExternalCompany,
} from "@/lib/data/external-companies";
import { companyHasRecordsMessage, COMPANY_HAS_RECORDS_CODE } from "@/lib/company-records";
import { COMPANY_DETAIL_FIELDS, parseDetailFields } from "@/lib/company-details";
import { isSupportedCurrency, DEFAULT_CURRENCY_ERROR_MESSAGE } from "@/lib/currency";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";

// Never cached — reads session cookie and live DB data.
export const dynamic = "force-dynamic";

// ─── GET /api/v1/orgs/[orgSlug]/external-companies/[companyId] ───────────────

/**
 * Get a single external company by ID, scoped to the org.
 *
 * Auth: any authenticated org member — no RBAC permission required.
 * Returns the 4 base fields plus the 8 contact and billing details (Stage 42b S42b-4).
 * Internal users read any company in the org; an external user reads only their own company.
 * Tenancy: enforced by getApiSession() (403 on cross-org) and getExternalCompanyDetails()
 *          filtering on session.organizationId. A missing id, another org's company and (for an
 *          external user) another company all return null, surfaced as the same 404.
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/external-companies/[companyId]",
  async (
  request: Request,
  { params }: { params: Promise<{ orgSlug: string; companyId: string }> },
) => {
  const { orgSlug, companyId } = await params;

  let session;
  try {
    session = await getApiSession(request, orgSlug);
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return apiAuthErrorResponse(err);
    }
    log.error("[GET /api/v1/orgs/[orgSlug]/external-companies/[companyId]]", { err });
    return apiServerError();
  }

  try {
    const company = await getExternalCompanyDetails(session, companyId);
    if (!company) {
      return apiNotFound("External company not found");
    }
    return NextResponse.json({ company });
  } catch (err) {
    log.error("[GET /api/v1/orgs/[orgSlug]/external-companies/[companyId]] getExternalCompanyDetails", { err });
    return apiServerError();
  }
});

// ─── PATCH /api/v1/orgs/[orgSlug]/external-companies/[companyId] ─────────────

/**
 * Update an existing external company in the org.
 *
 * Auth: authenticated org member with MANAGE_USERS permission.
 * Body: { name, type, country, defaultCurrency } — all required. Optional detail fields (contactName,
 *   phone, email, addressLine1, addressLine2, city, state, taxNumber): key absent = unchanged;
 *   blank or null = cleared; string = trimmed and stored (max 200, email 254, email shape; 400 names the field).
 * Returns 200 on success, 404 if not found in org, 403 if lacking MANAGE_USERS.
 *
 * Stage 13 Batch 2.
 */
export const PATCH = withRoute(
  "PATCH /api/v1/orgs/[orgSlug]/external-companies/[companyId]",
  async (
  request: Request,
  { params }: { params: Promise<{ orgSlug: string; companyId: string }> },
) => {
  const { orgSlug, companyId } = await params;

  let session;
  try {
    session = await getApiSession(request, orgSlug);
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return apiAuthErrorResponse(err);
    }
    log.error("[PATCH /api/v1/orgs/[orgSlug]/external-companies/[companyId]]", { err });
    return apiServerError();
  }

  try {
    await requirePermission(session, PERMISSIONS.MANAGE_USERS);
  } catch (err) {
    if (err instanceof ForbiddenError) return apiForbidden(err.message);
    log.error("[PATCH /api/v1/orgs/[orgSlug]/external-companies/[companyId]] requirePermission", { err });
    return apiServerError();
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiBadRequest("Request body must be valid JSON");
  }

  const name = typeof body.name === "string" ? body.name.trim() : null;
  const type = typeof body.type === "string" ? body.type : null;
  const country = typeof body.country === "string" ? body.country : null;
  const defaultCurrency =
    typeof body.defaultCurrency === "string" ? body.defaultCurrency : null;

  if (!name || !type || !country || !defaultCurrency) {
    return apiBadRequest("name, type, country, and defaultCurrency are required");
  }

  if (type !== "DISTRIBUTOR" && type !== "ARCHITECTURAL_FIRM") {
    return apiBadRequest(
      'type must be "DISTRIBUTOR" or "ARCHITECTURAL_FIRM"',
    );
  }

  if (country !== "INDIA" && country !== "UAE") {
    return apiBadRequest('country must be "INDIA" or "UAE"');
  }

  if (!isSupportedCurrency(defaultCurrency)) {
    return apiBadRequest(DEFAULT_CURRENCY_ERROR_MESSAGE);
  }

  const details = parseDetailFields(body, COMPANY_DETAIL_FIELDS);
  if (!details.ok) return apiBadRequest(details.error);

  try {
    const updated = await updateExternalCompany(session, companyId, {
      name,
      type,
      country,
      defaultCurrency,
      ...details.values,
    });
    if (!updated) return apiNotFound("External company not found");
    return NextResponse.json({ success: true });
  } catch (err) {
    log.error("[PATCH /api/v1/orgs/[orgSlug]/external-companies/[companyId]] updateExternalCompany", { err });
    return apiServerError();
  }
});

// ─── DELETE /api/v1/orgs/[orgSlug]/external-companies/[companyId] ────────────

/**
 * Delete an external company from the org.
 *
 * Auth: authenticated org member with MANAGE_USERS permission.
 * Stage 31 S31-5: refused while the company still has users (active or deactivated), projects or
 *   inquiries — 409 { error, code: "COMPANY_HAS_RECORDS" } with the counts in the message. (The FKs
 *   are ON DELETE SET NULL, which would silently detach the records.)
 * Returns 200 on success, 404 if not found in org, 403 if lacking MANAGE_USERS.
 *
 * Stage 13 Batch 2.
 */
export const DELETE = withRoute(
  "DELETE /api/v1/orgs/[orgSlug]/external-companies/[companyId]",
  async (
  request: Request,
  { params }: { params: Promise<{ orgSlug: string; companyId: string }> },
) => {
  const { orgSlug, companyId } = await params;

  let session;
  try {
    session = await getApiSession(request, orgSlug);
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return apiAuthErrorResponse(err);
    }
    log.error("[DELETE /api/v1/orgs/[orgSlug]/external-companies/[companyId]]", { err });
    return apiServerError();
  }

  try {
    await requirePermission(session, PERMISSIONS.MANAGE_USERS);
  } catch (err) {
    if (err instanceof ForbiddenError) return apiForbidden(err.message);
    log.error("[DELETE /api/v1/orgs/[orgSlug]/external-companies/[companyId]] requirePermission", { err });
    return apiServerError();
  }

  try {
    const result = await deleteExternalCompany(session, companyId);
    if (!result.ok) {
      if (result.reason === "has_records") {
        return apiConflict(companyHasRecordsMessage(result.counts), {
          code: COMPANY_HAS_RECORDS_CODE,
        });
      }
      return apiNotFound("External company not found");
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    log.error("[DELETE /api/v1/orgs/[orgSlug]/external-companies/[companyId]] deleteExternalCompany", { err });
    return apiServerError();
  }
});
