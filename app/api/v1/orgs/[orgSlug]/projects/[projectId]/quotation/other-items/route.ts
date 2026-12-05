import { runOtherWrite } from "@/lib/extra-items-api";
import { withRoute } from "@/lib/with-route";

// Never cached: reads session cookie and live DB data.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgSlug: string; projectId: string }> };

// ─── POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items ───

/**
 * Add ONE Other row from the quotation page (Stage 41, S41-1, L3). Same row body as the Summary POST plus an optional
 * `unitPrice` (needs APPLY_DISCOUNT and an internal user, else 403). One transaction writes `Project.extraItems` and the
 * quotation line (priced from Inventory in the QUOTATION currency, or unpriced: totals become null, L6). Gate: QUOTE +
 * ownership, no Draft gate. 201 `{ quotation, extraItems }`; 400 invalid; 404 project or no quotation; 409 ordered.
 */
export const POST = withRoute(
  "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId } = await params;
    return runOtherWrite({ request, orgSlug, projectId, family: "quotation", kind: "add", where: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items" });
  },
);
