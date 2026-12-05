/**
 * Shared HTTP mapping for the Stage 41 history routes (`.../quotation/snapshots`): the outcome to response table, so the
 * three handlers answer identically. Gates are the quotation family's (`quotationGate`, QUOTE + ownership, D10).
 */
import { NextResponse } from "next/server";
import { apiNotFound, apiUnprocessable } from "@/lib/api-error";
import type { SnapshotListOutcome, SnapshotOutcome, SnapshotReadOutcome } from "@/lib/data/quotation-snapshots";

type Failure = { kind: "projectNotFound" } | { kind: "noQuotation" } | { kind: "revisionNotFound" } | { kind: "incomplete" };

function failure(o: Failure): NextResponse {
  switch (o.kind) {
    case "projectNotFound":
      return apiNotFound("Project not found");
    case "noQuotation":
      return apiNotFound("No quotation found for this project", "NO_QUOTATION");
    case "revisionNotFound":
      return apiNotFound("No such revision on this quotation", "NO_REVISION");
    case "incomplete":
      return apiUnprocessable("Price every line before exporting the quotation", "INCOMPLETE");
  }
}

/** POST: 201 a new copy, 200 the unchanged latest copy. */
export function exportResponse(o: SnapshotOutcome): NextResponse {
  if (o.kind !== "ok") return failure(o);
  return NextResponse.json({ snapshot: o.snapshot }, { status: o.created ? 201 : 200 });
}

export function listResponse(o: SnapshotListOutcome): NextResponse {
  if (o.kind !== "ok") return failure(o);
  return NextResponse.json({ snapshots: o.snapshots });
}

export function readResponse(o: SnapshotReadOutcome): NextResponse {
  if (o.kind !== "ok") return failure(o);
  return NextResponse.json({ snapshot: o.snapshot });
}
