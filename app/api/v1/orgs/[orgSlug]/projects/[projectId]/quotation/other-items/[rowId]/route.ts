import { runOtherWrite } from "@/lib/extra-items-api";
import { withRoute } from "@/lib/with-route";

// Never cached: reads session cookie and live DB data.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgSlug: string; projectId: string; rowId: string }> };

// ─── PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId] ───

/**
 * Edit ONE Other row from the quotation page (Stage 41, S41-1, L3). Body: any of `quantity`, `name`, `unit` and an
 * optional `unitPrice` (needs APPLY_DISCOUNT and an internal user, else 403). Writes the row and the quotation line in
 * one transaction. Gate: QUOTE + ownership, no Draft gate. 200 `{ quotation, extraItems }`; 400 invalid or an
 * out-of-range price; 404 project or no quotation; 409 ordered, or the row was removed on the Summary (`ROW_REMOVED`, D2).
 */
export const PATCH = withRoute(
  "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId]",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId, rowId } = await params;
    return runOtherWrite({ request, orgSlug, projectId, family: "quotation", kind: "edit", rowId, where: "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId]" });
  },
);

// ─── DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId] ───

/**
 * Remove ONE Other row from the quotation page (Stage 41, S41-1, L3): the row leaves `Project.extraItems` and the
 * quotation in one transaction. No body. Gate: QUOTE + ownership, no Draft gate. 200 `{ quotation, extraItems }`;
 * 404 project or no quotation; 409 ordered, or the row was already removed on the Summary (`ROW_REMOVED`, D2).
 */
export const DELETE = withRoute(
  "DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId]",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId, rowId } = await params;
    return runOtherWrite({ request, orgSlug, projectId, family: "quotation", kind: "remove", rowId, where: "DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId]" });
  },
);
