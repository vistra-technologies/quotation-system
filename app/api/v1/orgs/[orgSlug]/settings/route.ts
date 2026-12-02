import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiBadRequest, apiForbidden, apiNotFound, apiServerError } from "@/lib/api-error";
import { requirePermission, PERMISSIONS, ForbiddenError } from "@/lib/rbac";
import { CURRENCY_ERROR_MESSAGE, isSupportedCurrency } from "@/lib/currency";
import { getOrgSettings, updateOrgSettings } from "@/lib/data/org-settings";
import { MIN_MARGIN_ERROR_MESSAGES, parseMinMarginPct } from "@/lib/org-min-margin";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";

// Never cached: reads session cookie and live DB data.
export const dynamic = "force-dynamic";

// ─── GET /api/v1/orgs/[orgSlug]/settings ─────────────────────────────────────

/**
 * The org's settings (Stage 38, S38-7): `{ defaultCurrency, minMarginPct }` (the margin is a 2-dp string or null,
 * Stage 39 S39-D1).
 *
 * Auth: authenticated org member with MANAGE_ORG (403 otherwise). A suspended org is refused by
 * getApiSession (403 ORG_SUSPENDED). Every user can still read the default currency through `/me`
 * (`orgDefaultCurrency`).
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/settings",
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
    log.error("[GET /api/v1/orgs/[orgSlug]/settings]", { err });
    return apiServerError();
  }

  try {
    await requirePermission(session, PERMISSIONS.MANAGE_ORG);
  } catch (err) {
    if (err instanceof ForbiddenError) return apiForbidden(err.message);
    log.error("[GET /api/v1/orgs/[orgSlug]/settings] requirePermission", { err });
    return apiServerError();
  }

  try {
    const settings = await getOrgSettings(session);
    if (!settings) return apiNotFound("Organization not found");
    return NextResponse.json(settings);
  } catch (err) {
    log.error("[GET /api/v1/orgs/[orgSlug]/settings] getOrgSettings", { err });
    return apiServerError();
  }
});

// ─── PATCH /api/v1/orgs/[orgSlug]/settings ───────────────────────────────────

/**
 * Update the org's settings. Body: either or both of `defaultCurrency` (trimmed, upper-cased, INR|AED|USD) and
 * `minMarginPct` (0 to 99.99, at most 2 decimals; `null` clears it), S39-D2. A body with neither key is a 400.
 *
 * Auth: MANAGE_ORG. Returns 200 `{ defaultCurrency, minMarginPct }`; 400 on an invalid value or a bad body.
 * The target org is always the session org.
 */
export const PATCH = withRoute(
  "PATCH /api/v1/orgs/[orgSlug]/settings",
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
    log.error("[PATCH /api/v1/orgs/[orgSlug]/settings]", { err });
    return apiServerError();
  }

  try {
    await requirePermission(session, PERMISSIONS.MANAGE_ORG);
  } catch (err) {
    if (err instanceof ForbiddenError) return apiForbidden(err.message);
    log.error("[PATCH /api/v1/orgs/[orgSlug]/settings] requirePermission", { err });
    return apiServerError();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiBadRequest("Invalid JSON body");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return apiBadRequest("Request body must be a JSON object");
  }

  const input = body as Record<string, unknown>;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key);
  if (!has("defaultCurrency") && !has("minMarginPct")) {
    return apiBadRequest("Provide defaultCurrency and/or minMarginPct");
  }

  const patch: { defaultCurrency?: string; minMarginPct?: string | null } = {};
  if (has("defaultCurrency")) {
    const raw = input.defaultCurrency;
    const defaultCurrency = typeof raw === "string" ? raw.trim().toUpperCase() : raw;
    if (!isSupportedCurrency(defaultCurrency)) return apiBadRequest(CURRENCY_ERROR_MESSAGE);
    patch.defaultCurrency = defaultCurrency;
  }
  if (has("minMarginPct")) {
    const parsed = parseMinMarginPct(input.minMarginPct);
    if (!parsed.ok) return apiBadRequest(MIN_MARGIN_ERROR_MESSAGES[parsed.error]);
    patch.minMarginPct = parsed.value;
  }

  try {
    return NextResponse.json(await updateOrgSettings(session, patch));
  } catch (err) {
    log.error("[PATCH /api/v1/orgs/[orgSlug]/settings] updateOrgSettings", { err });
    return apiServerError();
  }
});
