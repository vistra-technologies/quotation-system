import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiConflict, apiNotFound, apiServerError } from "@/lib/api-error";
import { listPickerItems } from "@/lib/data/extra-items";
import { log } from "@/lib/logger";
import { PERMISSIONS, hasPermission } from "@/lib/rbac";
import { withRoute } from "@/lib/with-route";

// Never cached: reads session cookie and live DB data.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgSlug: string; projectId: string }> };

/**
 * The Inventory picker list of the Summary Other section (Stage 40 Batch 5, Q-D65): active items as
 * `{ code, name, unit, componentTypeId }`, never a price or a price-derived field.
 *
 * Auth: any authenticated org member who can edit the project: same ownership filter as the Summary Other writes
 * (foreign or unknown project = 404) and the project must be DRAFT (409 NOT_DRAFT). No permission gate (Q-D46);
 * the pricing-gated GET .../inventory is unchanged. Stage 41 (S41-1): a `QUOTE` holder may read it on a project
 * that is not Draft too, so the quotation page can add Other rows (L3); still no price field.
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/options",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId } = await params;
    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/options]", { err });
      return apiServerError();
    }
    try {
      // Draft: everyone who can open the project. Not Draft: only a QUOTE holder (S41-1); anyone else keeps the 409.
      const canQuote = await hasPermission(session, PERMISSIONS.QUOTE);
      const result = await listPickerItems(session, projectId, canQuote);
      if ("notFound" in result) return apiNotFound("Project not found");
      if ("notDraft" in result) return apiConflict("Project is not in DRAFT status and cannot be edited", { code: "NOT_DRAFT" });
      return NextResponse.json({ items: result.items });
    } catch (err) {
      log.error("[GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/options] listPickerItems", { err });
      return apiServerError();
    }
  },
);
