import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import {
  apiNotFound,
  apiConflict,
  apiBadRequest,
  apiServerError,
} from "@/lib/api-error";
import {
  getInquiryById,
  dismissInquiry,
  updateInquiry,
} from "@/lib/data/inquiries";
import { parseJsonObjectText, parseOptionalDate } from "@/lib/api-body";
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

// ─── GET /api/v1/orgs/[orgSlug]/inquiries/[inquiryId] ────────────────────────

/**
 * Get a single inquiry by ID, scoped to the org.
 *
 * Auth: any authenticated org member (no specific RBAC permission required).
 * Tenancy: enforced by getApiSession() (403 on cross-org) and getInquiryById()
 *          filtering on session.organizationId — returns null for inquiries that
 *          belong to a different org, surfaced as 404.
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]",
  async (
  request: Request,
  { params }: { params: Promise<{ orgSlug: string; inquiryId: string }> },
) => {
  const { orgSlug, inquiryId } = await params;

  let session;
  try {
    session = await getApiSession(request, orgSlug);
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return apiAuthErrorResponse(err);
    }
    log.error("[GET /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]]", { err });
    return apiServerError();
  }

  try {
    const inquiry = await getInquiryById(session, inquiryId);
    if (!inquiry) {
      return apiNotFound("Inquiry not found");
    }
    return NextResponse.json({ inquiry });
  } catch (err) {
    log.error("[GET /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]] getInquiryById", { err });
    return apiServerError();
  }
});

// ─── PATCH /api/v1/orgs/[orgSlug]/inquiries/[inquiryId] ──────────────────────

/**
 * Two operations share this PATCH endpoint, discriminated by body presence:
 *
 * 1. Dismiss (no body, or body without editable fields):
 *    Sets status → DISMISSED. Any authenticated org member may call this.
 *    Returns 404 if not found; 409 if already DISMISSED or CONVERTED.
 *
 * 2. Update (body contains one or more of: name, currency, projectLocation):
 *    Note: destinationCountry is derived server-side from the linked company's country (D19, Stage 14)
 *    and is not accepted from the client.
 *    Updates the supplied editable fields. Only allowed while status === "NEW";
 *    returns 409 otherwise. `externalCompanyId` is silently excluded from the
 *    update payload even if the client sends it (locked for the life of the record).
 *    Stage 33 S33-17: `quickEstimate` is an update field too. Absent keeps it, an object replaces the whole
 *    estimate (server-stamped v/currency/updatedAt/updatedByName), null clears it. Invalid values or a currency
 *    that differs from the effective inquiry currency are 400 INVALID_QUICK_ESTIMATE; the NEW-only 409 applies.
 *
 * Auth: any authenticated org member (no specific RBAC permission required).
 * Tenancy: enforced by getApiSession() (403 on cross-org) and DAL findFirst on
 *          (id, organizationId).
 */
export const PATCH = withRoute(
  "PATCH /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]",
  async (
  request: Request,
  { params }: { params: Promise<{ orgSlug: string; inquiryId: string }> },
) => {
  const { orgSlug, inquiryId } = await params;

  let session;
  try {
    session = await getApiSession(request, orgSlug);
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return apiAuthErrorResponse(err);
    }
    log.error("[PATCH /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]]", { err });
    return apiServerError();
  }

  // Discriminate: parse the body to detect whether this is an update or dismiss.
  // The dismiss action sends no body; the update action sends a JSON object with
  // one or more editable fields. internalFetch always sets Content-Type:
  // application/json, so we can't use that header to discriminate — read the body
  // text instead.
  let bodyText = "";
  try {
    bodyText = await request.text();
  } catch {
    // ignore — treat as empty
  }

  // destinationCountry excluded from UPDATE_FIELDS — locked at create time (D19)
  const UPDATE_FIELDS = [
    "name", "currency", "projectLocation",
    // Stage 14 extended intake fields
    "submissionDate", "projectDeadline", "projectBudget",
    "mainContractorName", "interiorContractorName", "mainConsultantName", "interiorConsultantName",
    "endClientName", "endClientPhone", "endClientEmail",
    "endClientAddressLine1", "endClientAddressLine2", "endClientCity", "endClientState",
    "endClientGstNumber",
    // Stage 42b: a body holding only a main-contractor detail must be an update, not a dismiss.
    ...MAIN_CONTRACTOR_DETAIL_FIELDS,
    // Stage 33 S33-17: without this a body holding only quickEstimate would fall through to DISMISS.
    "quickEstimate",
  ] as const;

  // An empty body is the dismiss action; any non-empty body must be a JSON object (Stage 31 S31-10).
  let parsedBody: Record<string, unknown> | null = null;
  if (bodyText) {
    const parsed = parseJsonObjectText(bodyText);
    if (!parsed.ok) return parsed.response;
    parsedBody = parsed.body;
  }

  const isUpdate =
    parsedBody !== null &&
    UPDATE_FIELDS.some((f) => f in (parsedBody as Record<string, unknown>));

  // ── Update path ──────────────────────────────────────────────────────────────
  if (isUpdate) {
    // Silently strip externalCompanyId and destinationCountry (both locked for life of record).
    const body = parsedBody as Record<string, unknown>;
    const name = body.name as string | undefined;
    // destinationCountry intentionally excluded (D19)
    const currency = body.currency as string | undefined;
    const projectLocation = body.projectLocation as string | null | undefined;

    // Basic validation: if a field is present it must be a non-empty string
    // (except projectLocation which may be null/empty = clear).
    if (name !== undefined && (typeof name !== "string" || !name.trim())) {
      return apiBadRequest("name must be a non-empty string.");
    }
    if (currency !== undefined && (typeof currency !== "string" || !currency.trim())) {
      return apiBadRequest("currency must be a non-empty string.");
    }
    if (currency !== undefined && !isSupportedCurrency(currency.trim().toUpperCase())) {
      return apiBadRequest(CURRENCY_ERROR_MESSAGE);
    }

    // Stage 14 — extended intake field helpers
    // Stage 31 S31-10: an unparseable date is a 400 naming the field; absent stays "leave unchanged".
    const dates: Record<"submissionDate" | "projectDeadline", Date | null | undefined> = {
      submissionDate: undefined,
      projectDeadline: undefined,
    };
    for (const field of ["submissionDate", "projectDeadline"] as const) {
      if (body[field] === undefined) continue;
      const d = parseOptionalDate(body[field], field);
      if ("error" in d) return apiBadRequest(d.error);
      dates[field] = d.value;
    }
    const parseStr = (v: unknown): string | null | undefined =>
      v === undefined ? undefined :
      typeof v === "string" && v.trim() ? v.trim() : null;

    // Stage 42b: absent key = unchanged, blank or null = cleared (unlike the legacy parseStr above).
    const contractorDetails = parseDetailFields(body, MAIN_CONTRACTOR_DETAIL_FIELDS);
    if (!contractorDetails.ok) return apiBadRequest(contractorDetails.error);

    // Stage 33 S33-17: absent = keep, an object replaces, null clears.
    let quickEstimate: ParsedQuickEstimate | null | undefined;
    if (body.quickEstimate === null) {
      quickEstimate = null;
    } else if (body.quickEstimate !== undefined) {
      const parsed = parseQuickEstimateInput(body.quickEstimate);
      if (!parsed.ok) return apiBadRequest(parsed.error, INVALID_QUICK_ESTIMATE);
      quickEstimate = parsed.value;
    }

    try {
      const inquiry = await updateInquiry(session, inquiryId, {
        quickEstimate,
        name: name?.trim(),
        currency: currency?.trim().toUpperCase(),
        projectLocation:
          projectLocation !== undefined
            ? (typeof projectLocation === "string" && projectLocation.trim()
              ? projectLocation.trim()
              : null)
            : undefined,
        // Stage 14 extended intake fields
        submissionDate: dates.submissionDate,
        projectDeadline: dates.projectDeadline,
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
      return NextResponse.json({ inquiry });
    } catch (err) {
      if (err instanceof QuickEstimateError) {
        return apiBadRequest(err.message, INVALID_QUICK_ESTIMATE);
      }
      if (typeof err === "object" && err !== null && "code" in err) {
        const code = (err as { code: string }).code;
        if (code === "NOT_FOUND") return apiNotFound("Inquiry not found.");
        if (code === "NOT_EDITABLE")
          return apiConflict("Only NEW inquiries can be edited.");
      }
      log.error("[PATCH /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]] updateInquiry", { err });
      return apiServerError();
    }
  }

  // ── Dismiss path (existing behavior) ─────────────────────────────────────────
  try {
    const inquiry = await dismissInquiry(session, inquiryId);
    return NextResponse.json({ inquiry });
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err
    ) {
      const code = (err as { code: string }).code;
      if (code === "NOT_FOUND") {
        return apiNotFound("Inquiry not found");
      }
      if (code === "ALREADY_CLOSED") {
        return apiConflict("Inquiry is already closed.");
      }
    }
    log.error("[PATCH /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]] dismissInquiry", { err });
    return apiServerError();
  }
});
