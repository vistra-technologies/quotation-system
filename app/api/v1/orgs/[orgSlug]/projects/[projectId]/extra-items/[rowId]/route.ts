import { runOtherWrite } from "@/lib/extra-items-api";
import { withRoute } from "@/lib/with-route";

// Never cached: reads session cookie and live DB data.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgSlug: string; projectId: string; rowId: string }> };

// ─── PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId] ───

/**
 * Edit ONE Other row on the Summary (Stage 41, S41-1). Body: any of `quantity`, `name`, `unit` (an Inventory row takes
 * `quantity` only; code and kind never change). Gate: S40-D5 (ownership + DRAFT). 200 `{ extraItems }`; 400 invalid;
 * 404 foreign or unknown project, or a row that is not in the list.
 */
export const PATCH = withRoute(
  "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId]",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId, rowId } = await params;
    return runOtherWrite({ request, orgSlug, projectId, family: "summary", kind: "edit", rowId, where: "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId]" });
  },
);

// ─── DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId] ───

/**
 * Remove ONE Other row on the Summary (Stage 41, S41-1). No body. Gate: S40-D5 (ownership + DRAFT). 200 `{ extraItems }`;
 * 404 foreign or unknown project, or a row that is not in the list.
 */
export const DELETE = withRoute(
  "DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId]",
  async (request: Request, { params }: Params) => {
    const { orgSlug, projectId, rowId } = await params;
    return runOtherWrite({ request, orgSlug, projectId, family: "summary", kind: "remove", rowId, where: "DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId]" });
  },
);
