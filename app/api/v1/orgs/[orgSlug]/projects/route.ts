import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import {
  apiForbidden,
  apiBadRequest,
  apiConflict,
  apiServerError,
} from "@/lib/api-error";
import { listProjectsPaginated, createProject } from "@/lib/data/projects";
import { readJsonObject, parseOptionalDate } from "@/lib/api-body";
import { MAIN_CONTRACTOR_DETAIL_FIELDS, parseDetailFields } from "@/lib/company-details";
import { isSupportedCurrency, CURRENCY_ERROR_MESSAGE } from "@/lib/currency";
import { isFormulaPinError } from "@/lib/data/formula-pin";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";

// Never cached — reads session cookie and live DB data.
export const dynamic = "force-dynamic";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Convert a named date-range preset to { gte, lte } Date bounds.
 * All computation is server-side (UTC) — no timezone ambiguity from the client.
 */
function resolveDateRange(
  dateRange: string,
): { gte?: Date; lte?: Date } | null {
  const now = new Date();
  switch (dateRange) {
    case "today": {
      const start = new Date(now);
      start.setUTCHours(0, 0, 0, 0);
      const end = new Date(now);
      end.setUTCHours(23, 59, 59, 999);
      return { gte: start, lte: end };
    }
    case "week": {
      const start = new Date(now);
      start.setUTCDate(start.getUTCDate() - 7);
      return { gte: start };
    }
    case "month": {
      const start = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
      );
      return { gte: start };
    }
    case "last30": {
      const start = new Date(now);
      start.setUTCDate(start.getUTCDate() - 30);
      return { gte: start };
    }
    default:
      return null;
  }
}

// ─── GET /api/v1/orgs/[orgSlug]/projects ────────────────────────────────────

/**
 * List projects for the org with filtering, search, and pagination.
 *
 * Auth: any authenticated org member (no specific RBAC permission required).
 * Tenancy: enforced by getApiSession() (403 on cross-org).
 *
 * Query params:
 *   scope      "mine"|"all"  (default: "all")
 *   search     string        searches name + externalCompany.name (case-insensitive)
 *   dateRange  ""| "today"|"week"|"month"|"last30"  (default: "")
 *   page       number        1-based (default: 1)
 *   pageSize   number        1–100 (default: 20)
 *
 * Visibility rules (enforced in DAL from session — not URL params):
 *   scope=mine  → createdByUserId = session.userId (all user types)
 *   scope=all   → external user: externalCompanyId = session.externalCompanyId
 *               → internal user: full org scope
 *
 * Returns: { projects, total, page, pageSize }
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/projects",
  async (
  request: Request,
  { params }: { params: Promise<{ orgSlug: string }> },
) => {
  const { orgSlug } = await params;

  let session;
  try {
    session = await getApiSession(request, orgSlug);
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return apiAuthErrorResponse(err);
    }
    log.error("[GET /api/v1/orgs/[orgSlug]/projects]", { err });
    return apiServerError();
  }

  const url = new URL(request.url);
  const scope = url.searchParams.get("scope") === "mine" ? "mine" : "all";
  const search = url.searchParams.get("search") ?? "";
  const dateRangeKey = url.searchParams.get("dateRange") ?? "";
  const rawPage = parseInt(url.searchParams.get("page") ?? "1", 10);
  const rawPageSize = parseInt(url.searchParams.get("pageSize") ?? "20", 10);
  // externalCompanyId filter — only applied for internal users in the DAL.
  const externalCompanyId = url.searchParams.get("externalCompanyId") ?? "";

  const page = isNaN(rawPage) || rawPage < 1 ? 1 : rawPage;
  const pageSize =
    isNaN(rawPageSize) || rawPageSize < 1
      ? 20
      : rawPageSize > 100
        ? 100
        : rawPageSize;

  const dateRange = resolveDateRange(dateRangeKey);

  try {
    const { projects, total } = await listProjectsPaginated(session, {
      scope,
      search: search.trim() || undefined,
      dateFrom: dateRange?.gte,
      dateTo: dateRange?.lte,
      page,
      pageSize,
      externalCompanyId: externalCompanyId || undefined,
    });
    return NextResponse.json({ projects, total, page, pageSize });
  } catch (err) {
    log.error("[GET /api/v1/orgs/[orgSlug]/projects] listProjectsPaginated", { err });
    return apiServerError();
  }
});

// ─── POST /api/v1/orgs/[orgSlug]/projects ────────────────────────────────────

/**
 * Create a new project in the org.
 *
 * Auth: any authenticated org member (no specific RBAC permission required).
 * Body: { name, currency, externalCompanyId?, ...extendedFields }
 * Status: always created as DRAFT (Stage 31 S31-11) — a client-sent `status` is ignored.
 * Note: destinationCountry is derived server-side from the linked company's country (D19, Stage 14)
 *       and is not accepted from the client.
 *
 * Returns 201 with the created project on success.
 * Returns 400 on missing required fields, an unsupported currency, or an unparseable date.
 * Returns 409 on concurrent projectNumber collision (after a bounded server-side retry).
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/projects",
  async (
  request: Request,
  { params }: { params: Promise<{ orgSlug: string }> },
) => {
  const { orgSlug } = await params;

  let session;
  try {
    session = await getApiSession(request, orgSlug);
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return apiAuthErrorResponse(err);
    }
    log.error("[POST /api/v1/orgs/[orgSlug]/projects]", { err });
    return apiServerError();
  }

  const parsedBody = await readJsonObject(request);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.body;

  const name = typeof body.name === "string" ? body.name.trim() : null;
  // destinationCountry is derived server-side from the company's country (D19) — not parsed from body.
  const currency =
    typeof body.currency === "string"
      ? body.currency.trim().toUpperCase()
      : null;
  const projectLocation =
    typeof body.projectLocation === "string" && body.projectLocation.trim()
      ? body.projectLocation.trim()
      : null;
  const externalCompanyId =
    typeof body.externalCompanyId === "string" && body.externalCompanyId
      ? body.externalCompanyId
      : null;

  // Stage 14 Batch C — extended intake fields
  const parseStr = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : null;
  const submissionDate = parseOptionalDate(body.submissionDate, "submissionDate");
  if ("error" in submissionDate) return apiBadRequest(submissionDate.error);
  const projectDeadline = parseOptionalDate(body.projectDeadline, "projectDeadline");
  if ("error" in projectDeadline) return apiBadRequest(projectDeadline.error);

  // Stage 42b: main contractor contact and billing details (trim, blank = null, caps, email shape).
  const contractorDetails = parseDetailFields(body, MAIN_CONTRACTOR_DETAIL_FIELDS);
  if (!contractorDetails.ok) return apiBadRequest(contractorDetails.error);

  if (!name || !currency) {
    return apiBadRequest("name and currency are required");
  }
  if (!isSupportedCurrency(currency)) return apiBadRequest(CURRENCY_ERROR_MESSAGE);

  try {
    const project = await createProject(session, {
      name,
      currency,
      projectLocation,
      externalCompanyId,
      submissionDate: submissionDate.value,
      projectDeadline: projectDeadline.value,
      projectBudget: parseStr(body.projectBudget),
      mainContractorName: parseStr(body.mainContractorName),
      interiorContractorName: parseStr(body.interiorContractorName),
      mainConsultantName: parseStr(body.mainConsultantName),
      interiorConsultantName: parseStr(body.interiorConsultantName),
      endClientName: parseStr(body.endClientName),
      endClientPhone: parseStr(body.endClientPhone),
      endClientEmail: parseStr(body.endClientEmail),
      endClientAddressLine1: parseStr(body.endClientAddressLine1),
      endClientAddressLine2: parseStr(body.endClientAddressLine2),
      endClientCity: parseStr(body.endClientCity),
      endClientState: parseStr(body.endClientState),
      endClientGstNumber: parseStr(body.endClientGstNumber),
      ...contractorDetails.values,
    });
    return NextResponse.json({ project }, { status: 201 });
  } catch (err) {
    // Stage 23 B3 (13a / D-22): no active formula set, or the set is incompatible with the org's config.
    if (isFormulaPinError(err)) {
      return apiConflict(err.message);
    }
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: string }).code === "SEQUENCE_CONFLICT"
    ) {
      return apiConflict(
        "A project number conflict occurred — please try again.",
      );
    }
    // Hotfix 2026-10-05 HF-5: external user whose company was deleted.
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: string }).code === "NO_COMPANY"
    ) {
      return apiForbidden("Your account is not linked to a company");
    }
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: string }).code === "INVALID_EXTERNAL_COMPANY"
    ) {
      return apiBadRequest("Selected company is invalid.");
    }
    log.error("[POST /api/v1/orgs/[orgSlug]/projects] createProject", { err });
    return apiServerError();
  }
});
