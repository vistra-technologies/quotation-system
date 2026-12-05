import { getApiSession, ApiAuthError, apiAuthErrorResponse } from "@/lib/api-auth";
import { apiServerError } from "@/lib/api-error";
import { getQuotationSnapshot } from "@/lib/data/quotation-snapshots";
import { log } from "@/lib/logger";
import { PERMISSIONS } from "@/lib/rbac";
import { quotationGate } from "@/lib/quotation-api";
import { readResponse } from "@/lib/quotation-snapshots-api";
import { withRoute } from "@/lib/with-route";

// Never cached: reads session cookie and live DB data.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgSlug: string; projectId: string; revision: string }> };

// ─── GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots/[revision] ─────────────────────

/**
 * One saved copy with its full body (Stage 41, Q-D76, D10). `revision` is the per quotation number (1, 2, ...); anything
 * that is not a positive integer, or a revision the quotation does not have, is 404 `NO_REVISION`.
 *
 * Auth: QUOTE + the project ownership filter (a foreign project is 404).
 */
export const GET = withRoute(
  "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots/[revision]",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId, revision } = await params;
    let session;
    try {
      session = await getApiSession(request, orgSlug);
    } catch (err) {
      if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
      log.error("[GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots/[revision]]", { err });
      return apiServerError();
    }
    const denied = await quotationGate(session, PERMISSIONS.QUOTE, "GET quotation/snapshots/[revision]");
    if (denied) return denied;
    // A revision that is not a plain positive integer can never exist: 404 before any query ("1.5", "-1", "abc", "0").
    const n = /^[1-9]\d{0,8}$/.test(revision) ? Number(revision) : null;
    try {
      return readResponse(
        n === null ? { kind: "revisionNotFound" } : await getQuotationSnapshot(session, projectId, n),
      );
    } catch (err) {
      log.error("[GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots/[revision]] getQuotationSnapshot", { err });
      return apiServerError();
    }
  },
);
