/**
 * Shared HTTP handling of the two Other-write route families (Stage 41 Batch 1, S41-1): the Summary family
 * `.../extra-items` (POST, PATCH, DELETE) and the quotation family `.../quotation/other-items` (POST, PATCH, DELETE).
 * Both end in `applyOtherOp` (lib/data/extra-items.ts); the six route files stay thin and answer identically.
 *
 * Gates. Summary: any authenticated org member, ownership filter, project DRAFT (S40-D5). Quotation: `QUOTE`
 * (checked before the body is read), ownership filter, no Draft gate (L3); an optional `unitPrice` needs
 * `APPLY_DISCOUNT` and an internal user (403 otherwise, the rule of PATCH .../quotation/lines, L4).
 */
import { NextResponse } from "next/server";
import { ApiAuthError, apiAuthErrorResponse, getApiSession } from "@/lib/api-auth";
import { apiBadRequest, apiConflict, apiForbidden, apiNotFound, apiServerError } from "@/lib/api-error";
import { readJsonObject } from "@/lib/api-body";
import { applyOtherOp, type OtherOp, type OtherOutcome } from "@/lib/data/extra-items";
import { parseNewRow, parseRowPatch } from "@/lib/extra-items";
import { log } from "@/lib/logger";
import { parseMoneyToCents } from "@/lib/money";
import { quotationGate } from "@/lib/quotation-api";
import { PERMISSIONS } from "@/lib/rbac";

export type OtherWrite = {
  request: Request;
  orgSlug: string;
  projectId: string;
  family: "summary" | "quotation";
  kind: "add" | "edit" | "remove";
  /** The `[rowId]` path segment (edit, remove). */
  rowId?: string;
  /** The withRoute id, for the error log line. */
  where: string;
};

/** The response for a DAL outcome; `okStatus` is 201 for an add. */
export function otherResponse(outcome: OtherOutcome, okStatus: number): NextResponse {
  switch (outcome.kind) {
    case "ok":
      return NextResponse.json(
        outcome.quotation ? { quotation: outcome.quotation, extraItems: outcome.items } : { extraItems: outcome.items },
        { status: okStatus },
      );
    case "projectNotFound":
      return apiNotFound("Project not found");
    case "notDraft":
      return apiConflict("Project is not in DRAFT status and cannot be edited", { code: "NOT_DRAFT" });
    case "noQuotation":
      return apiNotFound("No quotation found for this project", "NO_QUOTATION");
    case "ordered":
      return apiConflict("This quotation has been ordered and can no longer be changed", { code: "QUOTATION_ORDERED" });
    case "rowNotFound":
      return apiNotFound("Item not found", "ROW_NOT_FOUND");
    case "rowGone":
      return apiConflict("This item was removed on the Summary. Refresh the quotation.", { code: "ROW_REMOVED" });
    case "invalidInput":
      return apiBadRequest(outcome.error);
  }
}

export async function runOtherWrite(w: OtherWrite): Promise<NextResponse> {
  let session;
  try {
    session = await getApiSession(w.request, w.orgSlug);
  } catch (err) {
    if (err instanceof ApiAuthError) return apiAuthErrorResponse(err);
    log.error(`[${w.where}]`, { err });
    return apiServerError();
  }
  const quotation = w.family === "quotation";
  if (quotation) {
    const denied = await quotationGate(session, PERMISSIONS.QUOTE, w.where);
    if (denied) return denied;
  }

  let op: OtherOp;
  let unitPriceCents: number | null = null;
  if (w.kind === "remove") {
    op = { type: "remove", rowId: w.rowId! };
  } else {
    const parsed = await readJsonObject(w.request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    const hasUnitPrice = body.unitPrice !== undefined && body.unitPrice !== null;
    if (quotation && hasUnitPrice) {
      const denied = await quotationGate(session, PERMISSIONS.APPLY_DISCOUNT, w.where);
      if (denied) return denied;
      if (session.isExternal) return apiForbidden("Forbidden: line prices are edited by internal staff only");
      unitPriceCents = parseMoneyToCents(body.unitPrice);
      if (unitPriceCents === null) return apiBadRequest("unitPrice must be a non-negative amount with at most 2 decimal places");
    }
    if (w.kind === "add") {
      const row = parseNewRow(body, quotation);
      if (!row.ok) return apiBadRequest(row.error);
      op = { type: "add", row: row.value };
    } else {
      const patch = parseRowPatch(body, quotation, hasUnitPrice);
      if (!patch.ok) return apiBadRequest(patch.error);
      op = { type: "edit", rowId: w.rowId!, patch: patch.value };
    }
  }

  try {
    const outcome = await applyOtherOp(session, w.projectId, op, quotation ? { path: "quotation", unitPriceCents } : { path: "summary" });
    return otherResponse(outcome, w.kind === "add" ? 201 : 200);
  } catch (err) {
    log.error(`[${w.where}] applyOtherOp`, { err });
    return apiServerError();
  }
}
