import { NextResponse } from "next/server";
import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiNotFound, apiServerError } from "@/lib/api-error";
import { getExtraItems } from "@/lib/data/extra-items";
import { runOtherWrite } from "@/lib/extra-items-api";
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

// ─── POST /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items ─────────────

/**
 * Add ONE Other row on the Summary (Stage 41, S41-1; replaces the whole-list PUT, D1). Body: `{ kind: "INVENTORY",
 * code, quantity }` or `{ kind: "FREE", name, quantity, unit }`, optional UUID `id`. Q-D48: a price key is refused.
 *
 * Gate (S40-D5): any authenticated org member, ownership filter, project DRAFT (409 `NOT_DRAFT`). Never touches the
 * quotation (a Summary change reaches it through "items changed" and Refresh, L2).
 * 201 `{ extraItems }` (the whole enriched list); 400 invalid body, 51st row, a code already in Other, an unknown or
 * inactive code; 404 foreign or unknown project.
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId } = await params;
    return runOtherWrite({ request, orgSlug, projectId, family: "summary", kind: "add", where: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items" });
  },
);
