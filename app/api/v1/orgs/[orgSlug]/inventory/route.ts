import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { isMeasurementUnit, MEASUREMENT_UNIT_LIST } from "@/lib/units";
import {
  apiBadRequest,
  apiForbidden,
  apiConflict,
  apiUnprocessable,
  apiServerError,
} from "@/lib/api-error";
import { requirePermission, PERMISSIONS, ForbiddenError } from "@/lib/rbac";
import {
  listAllInventoryItems,
  createInventoryItem,
  DuplicateInventoryCodeError,
  InvalidComponentTypeError,
  InvalidPartKeyError,
  InvalidAttributesError,
} from "@/lib/data/catalog";
import { loadActiveFormulaSetInfo } from "@/lib/data/formula-exact-keys";
import { serializeItemWithPrices } from "@/lib/item-price";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";

// Never cached — reads session cookie and live DB data.
export const dynamic = "force-dynamic";

// ─── GET /api/v1/orgs/[orgSlug]/inventory ────────────────────────────────────

/**
 * List ALL InventoryItems for the org (active + inactive), with their prices.
 * Ordered category → code, then prices by currency within each item.
 *
 * Auth: authenticated org member with MANAGE_PRICING permission.
 *
 * Unlike component-types (where the list is open to all authenticated users
 * for the project configurator), inventory reads are fully gated at MANAGE_PRICING —
 * per the stage-12.md RBAC table: catalog/** reads and writes both require
 * MANAGE_PRICING.
 *
 * Returns all items (including inactive) so the management page can display
 * and edit inactive items (Stage 25 Batch 8). Formula-engine code uses
 * loadInventoryMap() (lib/data/inventory.ts) which also loads ALL items
 * (active + inactive) so it can emit INACTIVE_ITEM problems for inactive codes.
 *
 * Tenancy: enforced by getApiSession() (403 on cross-org) and listAllInventoryItems()
 *          filtering on session.organizationId.
 *
 * Stage 25 Batch 6 (S25-4): route moved from /catalog to /inventory.
 * Stage 25 Batch 8: switched from listInventoryItems (active-only) to
 * listAllInventoryItems so the management page shows inactive items for editing.
 * Old path /api/v1/orgs/[orgSlug]/catalog returns 404 (no redirect, S25-5).
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/inventory",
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
    log.error("[GET /api/v1/orgs/[orgSlug]/inventory]", { err });
    return apiServerError();
  }

  try {
    await requirePermission(session, PERMISSIONS.MANAGE_PRICING);
  } catch (err) {
    if (err instanceof ForbiddenError) return apiForbidden(err.message);
    log.error("[GET /api/v1/orgs/[orgSlug]/inventory] requirePermission", { err });
    return apiServerError();
  }

  try {
    const [items, setInfo] = await Promise.all([listAllInventoryItems(session), loadActiveFormulaSetInfo(session.organizationId)]);
    // Stage 42a B2 (D1): the active set's name, version and exactKeys (type code -> key lists) for the drawer's "Not billed" note; null = no set.
    const formulaSet = setInfo ? { name: setInfo.name, version: setInfo.version, exactKeys: Object.fromEntries(setInfo.exactKeys) } : null;
    return NextResponse.json({ items: items.map(serializeItemWithPrices), formulaSet });
  } catch (err) {
    log.error("[GET /api/v1/orgs/[orgSlug]/inventory] listAllInventoryItems", { err });
    return apiServerError();
  }
});

// ─── POST /api/v1/orgs/[orgSlug]/inventory ───────────────────────────────────

/**
 * Create a new InventoryItem for the org.
 *
 * Auth: authenticated org member with MANAGE_PRICING permission.
 *
 * Required body fields: code (string), name (string), measurementUnit (string).
 * Optional body fields: perUnitQuantity (number > 0), active (boolean), attributes (object: the Matches rows, fieldKey -> value, checked against
 * the item's component type: unknown key, value not offered, empty, non-canonical, checkbox not Yes/No, no
 * component type -> 400),
 * soldInWholePacks (boolean, default true), partKey (string | null; must be an inventory-linked field
 * key of the item's component type, "" is treated as null).
 *
 * Returns 201 with { item } on success.
 * Returns 400 on missing/invalid required fields or an invalid partKey.
 * Returns 409 if an item with the same code already exists in the org (duplicate code).
 *
 * Stage 25 Batch 7.
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/inventory",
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
    log.error("[POST /api/v1/orgs/[orgSlug]/inventory]", { err });
    return apiServerError();
  }

  try {
    await requirePermission(session, PERMISSIONS.MANAGE_PRICING);
  } catch (err) {
    if (err instanceof ForbiddenError) return apiForbidden(err.message);
    log.error("[POST /api/v1/orgs/[orgSlug]/inventory] requirePermission", { err });
    return apiServerError();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiBadRequest("Invalid JSON body");
  }

  if (typeof body !== "object" || body === null) {
    return apiBadRequest("Request body must be a JSON object");
  }
  const b = body as Record<string, unknown>;

  const code = b.code;
  const name = b.name;
  const measurementUnit = b.measurementUnit;
  // H-17: accept componentTypeId (FK) instead of category string.
  const componentTypeId = b.componentTypeId;
  const perUnitQuantity = b.perUnitQuantity;
  const active = b.active;
  const attributes = b.attributes;
  const soldInWholePacks = b.soldInWholePacks;
  const partKeyRaw = b.partKey;

  if (typeof code !== "string" || code.trim() === "") {
    return apiBadRequest("code is required and must be a non-empty string");
  }
  if (typeof name !== "string" || name.trim() === "") {
    return apiBadRequest("name is required and must be a non-empty string");
  }
  // Hotfix 2026-09-28 U-1: must be a unit the formula engine can match.
  if (!isMeasurementUnit(measurementUnit)) {
    return apiBadRequest(`measurementUnit is required and must be ${MEASUREMENT_UNIT_LIST}`);
  }
  // H-17: componentTypeId must be a string or null (not undefined-as-invalid).
  if (componentTypeId !== undefined && componentTypeId !== null && typeof componentTypeId !== "string") {
    return apiBadRequest("componentTypeId must be a string or null");
  }
  if (perUnitQuantity !== undefined) {
    if (typeof perUnitQuantity !== "number" || perUnitQuantity <= 0) {
      return apiBadRequest("perUnitQuantity must be a positive number");
    }
  }
  if (active !== undefined && typeof active !== "boolean") {
    return apiBadRequest("active must be a boolean");
  }
  if (attributes !== undefined && (typeof attributes !== "object" || attributes === null || Array.isArray(attributes))) {
    return apiBadRequest("attributes must be an object");
  }

  if (soldInWholePacks !== undefined && typeof soldInWholePacks !== "boolean") {
    return apiBadRequest("soldInWholePacks must be a boolean");
  }
  if (partKeyRaw !== undefined && partKeyRaw !== null && typeof partKeyRaw !== "string") {
    return apiBadRequest("partKey must be a string or null");
  }
  // Stage 37 Q-D21: blank means Other (null).
  const partKey = typeof partKeyRaw === "string" ? partKeyRaw.trim() || null : (partKeyRaw as null | undefined);

  try {
    const item = await createInventoryItem(session, {
      code,
      name,
      measurementUnit,
      componentTypeId: componentTypeId as string | null | undefined,
      perUnitQuantity: perUnitQuantity as number | undefined,
      active: active as boolean | undefined,
      attributes: attributes as object | undefined,
      soldInWholePacks: soldInWholePacks as boolean | undefined,
      partKey,
    });
    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    if (err instanceof DuplicateInventoryCodeError) {
      return apiConflict(err.message);
    }
    if (err instanceof InvalidComponentTypeError) {
      return apiUnprocessable(err.message);
    }
    if (err instanceof InvalidPartKeyError) {
      return apiBadRequest(err.message);
    }
    // Stage 37 S37-2: the Matches rows failed the save checks; the first error is the response text.
    if (err instanceof InvalidAttributesError) {
      return apiBadRequest(err.errors.join("; "));
    }
    log.error("[POST /api/v1/orgs/[orgSlug]/inventory] createInventoryItem", { err });
    return apiServerError();
  }
});
