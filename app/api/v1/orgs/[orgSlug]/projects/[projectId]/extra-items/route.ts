import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiBadRequest, apiConflict, apiNotFound, apiServerError } from "@/lib/api-error";
import { getExtraItems, setExtraItems } from "@/lib/data/extra-items";
import { parseExtraItemsInput } from "@/lib/extra-items";
import { readJsonObject } from "@/lib/api-body";
import { log } from "@/lib/logger";
import { withRoute } from "@/lib/with-route";

// Never cached: reads session cookie and live DB data.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgSlug: string; projectId: string }> };

// ─── GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items ──────────────

/**
 * Returns the project's current Other-section items (Stage 40 Batch 4, S40-D4).
 * INVENTORY rows are enriched with item name and unit.
 *
 * Auth: any authenticated org member (no RBAC; same gate as GET project).
 * Tenancy: enforced by getExtraItems (ownedProjectWhere).
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId } = await params;
    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items]", { err });
      return apiServerError();
    }
    try {
      const result = await getExtraItems(session, projectId);
      if (result === null) return apiNotFound("Project not found");
      return NextResponse.json({ extraItems: result });
    } catch (err) {
      log.error("[GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items] getExtraItems", { err });
      return apiServerError();
    }
  },
);

// ─── PUT /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items ─────────────

/**
 * Replace the project's Other-section items (Stage 40 Batch 4, S40-D5).
 * Body: { extraItems: ExtraItem[] }. Q-D48: price key on any row is refused (400).
 * Gate: project must be DRAFT (409 if not). No QUOTE permission required (Q-D46).
 *
 * Auth: any authenticated org member. Tenancy: enforced by setExtraItems.
 * 200 { extraItems: EnrichedExtraItem[] }; 400 on validation failure; 404 project not found;
 * 409 not-DRAFT project (consistent with submit-design and project-patch, S40-D5).
 */
export const PUT = withRoute(
  "PUT /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId } = await params;
    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[PUT /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items]", { err });
      return apiServerError();
    }

    const parsed = await readJsonObject(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;

    if (!Array.isArray(body.extraItems)) {
      return apiBadRequest("extraItems must be an array");
    }

    const items = parseExtraItemsInput(body.extraItems as unknown[]);
    if (typeof items === "string") return apiBadRequest(items);

    try {
      const result = await setExtraItems(session, projectId, items);
      if ("notFound" in result) return apiNotFound("Project not found");
      if ("notDraft" in result) return apiConflict("Project is not in DRAFT status and cannot be edited", { code: "NOT_DRAFT" });
      if ("invalidCode" in result) return apiBadRequest(`Item code ${result.invalidCode} is not an active inventory item.`);
      return NextResponse.json({ extraItems: result.enriched });
    } catch (err) {
      log.error("[PUT /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items] setExtraItems", { err });
      return apiServerError();
    }
  },
);
