/**
 * Quotation history DAL (Stage 41 Batch 3, Q-D76, S41-4 to S41-8). One frozen copy per distinct PDF export.
 *
 * Export (`exportQuotationSnapshot`): ONE transaction. The ownership-filtered project, then the Project row LOCKED, then the
 * project's quotation row LOCKED (`lockRow`, the same sanctioned raw-SQL call every quotation mutation uses); the quotation
 * and the project header are read after the locks, so the body is built from rows no concurrent write can change until we
 * commit. The body is built here from the stored
 * rows (S41-5): the caller passes the route params and nothing else. The hash of its canonical JSON (no export time, no
 * exporter) is compared with the latest copy: equal = return that copy (200, nothing written); otherwise revision
 * max + 1 is written (201). Revisions are allocated under the quotation lock, so two parallel exports of different
 * content get distinct revisions and never meet the unique index (`(quotationId, revision)` is only the safety net).
 * Lock order: Project, then Quotation, the same as the Other writes (lib/data/extra-items.ts) and the project delete
 * (lib/data/projects.ts). The Project lock must come first because the snapshot INSERT takes a share lock on the Project row
 * (its FK), which taken after the Quotation lock would be the reverse order and could deadlock with those writers.
 *
 * Reads (`listQuotationSnapshots`, `getQuotationSnapshot`): list columns never include `body` (it is up to ~100 KB with
 * the lines); the one-revision read returns it. Both start from the ownership-filtered project (a foreign id is 404)
 * and carry `organizationId`. Copies are read-only: nothing here updates or deletes one (the project and org deletes
 * remove them explicitly first, S41-7; a project Reset keeps them).
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ownedProjectWhere } from "@/lib/data/ownership";
import { toFixed2 } from "@/lib/money";
import type { SessionData } from "@/lib/session";
import type { ConfigSnapshot } from "@/lib/config-snapshot";
import type { Summary } from "@/lib/summary/types";
import { formatQuotationNumber } from "@/lib/quotation/meta";
import { buildSnapshotBody, canonicalJson, type SnapshotBody } from "@/lib/quotation/snapshot";
import { serializeQuotation } from "@/lib/quotation/view";
import { creatorName, lockRow, QUOTATION_SELECT } from "@/lib/data/quotations";

type Tx = Prisma.TransactionClient;

/** The list columns of a copy (never `body`). */
export interface SnapshotListItem {
  id: string;
  revision: number;
  quotationNumber: number;
  /** "QT-YYYY-NNNN" (the quotation's number; "QT-xxxx rev N" is built by the UI from this and `revision`). */
  number: string;
  createdAt: Date;
  createdByName: string;
  currency: string;
  /** 2 dp string. */
  grandTotal: string;
  validUntil: Date;
}

export interface SnapshotFull extends SnapshotListItem {
  body: unknown;
}

export type SnapshotOutcome =
  | { kind: "ok"; created: boolean; snapshot: SnapshotFull }
  | { kind: "projectNotFound" }
  | { kind: "noQuotation" }
  | { kind: "incomplete" };

export type SnapshotListOutcome =
  | { kind: "ok"; snapshots: SnapshotListItem[] }
  | { kind: "projectNotFound" }
  | { kind: "noQuotation" };

export type SnapshotReadOutcome =
  | { kind: "ok"; snapshot: SnapshotFull }
  | { kind: "projectNotFound" }
  | { kind: "noQuotation" }
  | { kind: "revisionNotFound" };

const LIST_SELECT = {
  id: true,
  revision: true,
  quotationNumber: true,
  createdAt: true,
  createdByName: true,
  currency: true,
  grandTotal: true,
  validUntil: true,
  quotation: { select: { createdAt: true } },
} as const;

type ListRow = Prisma.QuotationSnapshotGetPayload<{ select: typeof LIST_SELECT }>;

function listItem(r: ListRow): SnapshotListItem {
  return {
    id: r.id,
    revision: r.revision,
    quotationNumber: r.quotationNumber,
    number: formatQuotationNumber(r.quotationNumber, r.quotation.createdAt),
    createdAt: r.createdAt,
    createdByName: r.createdByName,
    currency: r.currency,
    grandTotal: toFixed2(r.grandTotal),
    validUntil: r.validUntil,
  };
}

/** Hash of the canonical body (S41-5): equal bodies hash equal whatever the key order. */
export function contentHashOf(body: SnapshotBody): string {
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}

/** The next revision of a quotation whose latest copy is `latest` (1 when there is none). */
export function nextRevision(latest: number | null): number {
  return (latest ?? 0) + 1;
}

// ─── export ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * POST: save (or return) the copy for the quotation as it is now. The caller's transaction `tx` must be open; exposed
 * separately from `exportQuotationSnapshot` so the lock order and the allocation can be unit-tested with a stub.
 */
export async function exportSnapshotInTx(tx: Tx, session: SessionData, projectId: string): Promise<SnapshotOutcome> {
  const orgId = session.organizationId;
  const owned = await tx.project.findFirst({
    where: { id: projectId, ...ownedProjectWhere(session) },
    select: { id: true },
  });
  if (!owned) return { kind: "projectNotFound" };

  const found = await tx.quotation.findFirst({
    where: { projectId, organizationId: orgId },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!found) return { kind: "noQuotation" };

  await lockRow(tx, "Project", owned.id);
  await lockRow(tx, "Quotation", found.id);
  const row = await tx.quotation.findUniqueOrThrow({ where: { id: found.id }, select: QUOTATION_SELECT });

  // The header fields are read after the locks (a concurrent project edit is either fully before or after).
  const project = await tx.project.findUniqueOrThrow({
    where: { id: owned.id },
    select: {
      id: true,
      name: true,
      projectNumber: true,
      projectLocation: true,
      endClientName: true,
      mainContractorName: true,
      mainContractorContactName: true,
      mainContractorPhone: true,
      mainContractorEmail: true,
      mainContractorAddressLine1: true,
      mainContractorAddressLine2: true,
      mainContractorCity: true,
      mainContractorState: true,
      mainContractorTaxNumber: true,
      currency: true,
      configSnapshot: true,
      externalCompany: { select: { name: true } },
    },
  });
  // Staff-only range never enters a copy (Q-D34): the view is built with showRange false.
  const view = serializeQuotation(row, {
    projectCurrency: project.currency,
    calcComputedAt: null,
    now: new Date(),
    showRange: false,
    createdByName: await creatorName(tx, orgId, row.createdByUserId),
  });
  // Same gate as the PDF button (Q-D53): an unpriced line refuses the export.
  if (view.totals.incomplete) return { kind: "incomplete" };

  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { name: true } });
  const calc = await tx.projectCalculation.findFirst({
    where: { projectId, organizationId: orgId },
    select: { status: true, summary: true },
  });

  const body = buildSnapshotBody({
    view,
    header: {
      orgName: org?.name ?? "",
      projectName: project.name,
      projectNumber: project.projectNumber,
      projectLocation: project.projectLocation,
      preparedBy: view.createdByName,
      company: project.externalCompany?.name ?? null,
      endClient: project.endClientName,
      // The project copy (Q-D84), never the live company.
      mainContractor: {
        name: project.mainContractorName,
        contactName: project.mainContractorContactName,
        phone: project.mainContractorPhone,
        email: project.mainContractorEmail,
        addressLine1: project.mainContractorAddressLine1,
        addressLine2: project.mainContractorAddressLine2,
        city: project.mainContractorCity,
        state: project.mainContractorState,
        taxNumber: project.mainContractorTaxNumber,
      },
    },
    configSnapshot: (project.configSnapshot as ConfigSnapshot | null) ?? null,
    calcSummary: calc && calc.status === "OK" ? (calc.summary as unknown as Summary) : null,
  });
  const contentHash = contentHashOf(body);

  const latest = await tx.quotationSnapshot.findFirst({
    where: { quotationId: found.id, organizationId: orgId },
    orderBy: { revision: "desc" },
    select: { ...LIST_SELECT, contentHash: true, body: true },
  });
  if (latest && latest.contentHash === contentHash) {
    return { kind: "ok", created: false, snapshot: { ...listItem(latest), body: latest.body } };
  }

  const created = await tx.quotationSnapshot.create({
    data: {
      organizationId: orgId,
      projectId,
      quotationId: found.id,
      quotationNumber: row.quotationNumber,
      revision: nextRevision(latest?.revision ?? null),
      createdByUserId: session.userId,
      createdByName: session.name.trim() !== "" ? session.name : session.username,
      currency: row.currency,
      grandTotal: view.totals.grandTotal!,
      validUntil: row.validUntil,
      contentHash,
      body: body as unknown as Prisma.InputJsonValue,
    },
    select: { ...LIST_SELECT, body: true },
  });
  return { kind: "ok", created: true, snapshot: { ...listItem(created), body: created.body } };
}

export function exportQuotationSnapshot(session: SessionData, projectId: string): Promise<SnapshotOutcome> {
  return prisma.$transaction((tx) => exportSnapshotInTx(tx, session, projectId));
}

// ─── reads ──────────────────────────────────────────────────────────────────────────────────────────────

/** The project's quotation id behind the ownership filter, or the failure kind. */
async function quotationIdOf(
  session: SessionData,
  projectId: string,
): Promise<{ id: string } | { kind: "projectNotFound" | "noQuotation" }> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ...ownedProjectWhere(session) },
    select: { id: true },
  });
  if (!project) return { kind: "projectNotFound" };
  const q = await prisma.quotation.findFirst({
    where: { projectId, organizationId: session.organizationId },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return q ?? { kind: "noQuotation" };
}

/** GET list: newest first, list columns only (the body is never selected). */
export async function listQuotationSnapshots(session: SessionData, projectId: string): Promise<SnapshotListOutcome> {
  const q = await quotationIdOf(session, projectId);
  if ("kind" in q) return q;
  const rows = await prisma.quotationSnapshot.findMany({
    where: { quotationId: q.id, organizationId: session.organizationId },
    orderBy: { revision: "desc" },
    select: LIST_SELECT,
  });
  return { kind: "ok", snapshots: rows.map(listItem) };
}

/** GET one revision with its body; an unknown revision is "revisionNotFound" (404). */
export async function getQuotationSnapshot(session: SessionData, projectId: string, revision: number): Promise<SnapshotReadOutcome> {
  const q = await quotationIdOf(session, projectId);
  if ("kind" in q) return q;
  const row = await prisma.quotationSnapshot.findFirst({
    where: { quotationId: q.id, organizationId: session.organizationId, revision },
    select: { ...LIST_SELECT, body: true },
  });
  if (!row) return { kind: "revisionNotFound" };
  return { kind: "ok", snapshot: { ...listItem(row), body: row.body } };
}
