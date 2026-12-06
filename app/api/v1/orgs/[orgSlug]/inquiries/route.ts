import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import {
  apiForbidden,
  apiBadRequest,
  apiConflict,
  apiServerError,
} from "@/lib/api-error";
import { listInquiriesPaginated, createInquiry } from "@/lib/data/inquiries";
import { readJsonObject, parseOptionalDate } from "@/lib/api-body";
import { MAIN_CONTRACTOR_DETAIL_FIELDS, parseDetailFields } from "@/lib/company-details";
import { isSupportedCurrency, CURRENCY_ERROR_MESSAGE } from "@/lib/currency";
import {
  INVALID_QUICK_ESTIMATE,
  QuickEstimateError,
  parseQuickEstimateInput,
  type ParsedQuickEstimate,
} from "@/lib/quick-estimate/inquiry-estimate";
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

// ─── GET /api/v1/orgs/[orgSlug]/inquiries ────────────────────────────────────

/**
 * List inquiries for the org with filtering, search, and pagination.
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
 * Returns: { inquiries, total, page, pageSize }
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/inquiries",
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
    log.error("[GET /api/v1/orgs/[orgSlug]/inquiries]", { err });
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
    const { inquiries, total } = await listInquiriesPaginated(session, {
      scope,
      search: search.trim() || undefined,
      dateFrom: dateRange?.gte,
      dateTo: dateRange?.lte,
      page,
      pageSize,
      externalCompanyId: externalCompanyId || undefined,
    });
    return NextResponse.json({ inquiries, total, page, pageSize });
  } catch (err) {
    log.error("[GET /api/v1/orgs/[orgSlug]/inquiries] listInquiriesPaginated", { err });
    return apiServerError();
  }
});

// ─── POST /api/v1/orgs/[orgSlug]/inquiries ───────────────────────────────────

/**
 * Create a new inquiry in the org.
 *
 * Auth: any authenticated org member (no specific RBAC permission required).
 * Body: { name, currency, externalCompanyId?, projectLocation?, ...extendedFields, quickEstimate? }
 *
 * quickEstimate (Stage 33 S33-17, optional): { currency?, discountMode?, discountValue?, taxPct?, lines[1..100] },
 * values only. The server stamps v, currency (= the inquiry currency), updatedAt and updatedByName. A currency
 * that differs from the inquiry's, or any out-of-range value, is 400 INVALID_QUICK_ESTIMATE (nothing is clamped).
 *
 * destinationCountry is derived server-side from ExternalCompany.country (D19) — not accepted from the body.
 *
 * Returns 201 with the created inquiry on success.
 * Returns 400 on missing required fields, an unsupported currency, an unparseable date, or invalid external company.
 * Returns 409 on concurrent inquiryNumber collision (after a bounded server-side retry).
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/inquiries",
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
    log.error("[POST /api/v1/orgs/[orgSlug]/inquiries]", { err });
    return apiServerError();
  }

  const parsedBody = await readJsonObject(request);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.body;

  const name = typeof body.name === "string" ? body.name.trim() : null;
  // destinationCountry intentionally NOT parsed — derived from company at DAL level (D19)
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

  // Stage 14 — extended intake fields
  // Dates: the action sends ISO date strings ("YYYY-MM-DD"); parse to Date with UTC midnight.
  const parseStr = (v: unknown): string | null =>
    typeof v === "string" && v.trim() ? v.trim() : null;

  const submissionDate = parseOptionalDate(body.submissionDate, "submissionDate");
  if ("error" in submissionDate) return apiBadRequest(submissionDate.error);
  const projectDeadline = parseOptionalDate(body.projectDeadline, "projectDeadline");
  if ("error" in projectDeadline) return apiBadRequest(projectDeadline.error);
  const projectBudget = parseStr(body.projectBudget);
  const mainContractorName = parseStr(body.mainContractorName);
  const interiorContractorName = parseStr(body.interiorContractorName);
  const mainConsultantName = parseStr(body.mainConsultantName);
  const interiorConsultantName = parseStr(body.interiorConsultantName);
  const endClientName = parseStr(body.endClientName);
  const endClientPhone = parseStr(body.endClientPhone);
  const endClientEmail = parseStr(body.endClientEmail);
  const endClientAddressLine1 = parseStr(body.endClientAddressLine1);
  const endClientAddressLine2 = parseStr(body.endClientAddressLine2);
  const endClientCity = parseStr(body.endClientCity);
  const endClientState = parseStr(body.endClientState);
  const endClientGstNumber = parseStr(body.endClientGstNumber);
  // Stage 42b: main contractor contact and billing details (trim, blank = null, caps, email shape).
  const contractorDetails = parseDetailFields(body, MAIN_CONTRACTOR_DETAIL_FIELDS);
  if (!contractorDetails.ok) return apiBadRequest(contractorDetails.error);

  if (!name || !currency) {
    return apiBadRequest("name and currency are required");
  }
  if (!isSupportedCurrency(currency)) return apiBadRequest(CURRENCY_ERROR_MESSAGE);

  // Stage 33 S33-17: optional saved Quick Estimate. Absent or null = none.
  let quickEstimate: ParsedQuickEstimate | null = null;
  if (body.quickEstimate !== undefined && body.quickEstimate !== null) {
    const parsed = parseQuickEstimateInput(body.quickEstimate);
    if (!parsed.ok) return apiBadRequest(parsed.error, INVALID_QUICK_ESTIMATE);
    quickEstimate = parsed.value;
  }

  try {
    const inquiry = await createInquiry(session, {
      quickEstimate,
      name,
      currency,
      projectLocation,
      externalCompanyId,
      submissionDate: submissionDate.value,
      projectDeadline: projectDeadline.value,
      projectBudget,
      mainContractorName,
      interiorContractorName,
      mainConsultantName,
      interiorConsultantName,
      endClientName,
      endClientPhone,
      endClientEmail,
      endClientAddressLine1,
      endClientAddressLine2,
      endClientCity,
      endClientState,
      endClientGstNumber,
      ...contractorDetails.values,
    });
    return NextResponse.json({ inquiry }, { status: 201 });
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: string }).code === "SEQUENCE_CONFLICT"
    ) {
      return apiConflict(
        "An inquiry number conflict occurred — please try again.",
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
    if (err instanceof QuickEstimateError) {
      return apiBadRequest(err.message, INVALID_QUICK_ESTIMATE);
    }
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: string }).code === "INVALID_EXTERNAL_COMPANY"
    ) {
      return apiBadRequest("Selected company is invalid.");
    }
    log.error("[POST /api/v1/orgs/[orgSlug]/inquiries] createInquiry", { err });
    return apiServerError();
  }
});
