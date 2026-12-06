import { Prisma } from "@/app/generated/prisma/client";
import { loadConfigSnapshot } from "@/lib/config-snapshot";
import { resolveFormulaSetPin } from "@/lib/data/formula-pin";
import { ownedInquiryWhere, ownedProjectWhere } from "@/lib/data/ownership";
import { prisma } from "@/lib/prisma";
import {
  estimateTotalOf,
  stampQuickEstimate,
  type InquiryQuickEstimateV1,
  type ParsedQuickEstimate,
} from "@/lib/quick-estimate/inquiry-estimate";
import { withSequenceRetry } from "@/lib/sequence-retry";
import type { SessionData } from "@/lib/session";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface CreateInquiryInput {
  name: string;
  // destinationCountry is derived at create time from ExternalCompany.country (D19) — not accepted from callers
  currency: string;
  projectLocation?: string | null;
  externalCompanyId?: string | null;
  // Stage 14 Batch A — extended intake fields
  submissionDate?: Date | null;
  projectDeadline?: Date | null;
  projectBudget?: string | null;
  mainContractorName?: string | null;
  mainContractorContactName?: string | null;
  mainContractorPhone?: string | null;
  mainContractorEmail?: string | null;
  mainContractorAddressLine1?: string | null;
  mainContractorAddressLine2?: string | null;
  mainContractorCity?: string | null;
  mainContractorState?: string | null;
  mainContractorTaxNumber?: string | null;
  interiorContractorName?: string | null;
  mainConsultantName?: string | null;
  interiorConsultantName?: string | null;
  endClientName?: string | null;
  endClientPhone?: string | null;
  endClientEmail?: string | null;
  endClientAddressLine1?: string | null;
  endClientAddressLine2?: string | null;
  endClientCity?: string | null;
  endClientState?: string | null;
  endClientGstNumber?: string | null;
  /** Stage 33 S33-17: validated by parseQuickEstimateInput; stamped here against `currency`. Absent/null = none. */
  quickEstimate?: ParsedQuickEstimate | null;
}

export interface UpdateInquiryInput {
  name?: string;
  // destinationCountry is excluded — derived at create time, locked for the life of the record (D19)
  currency?: string;
  projectLocation?: string | null;
  // externalCompanyId is intentionally excluded — it is locked for the life
  // of an Inquiry record so the per-company sequence number never needs
  // recomputing (see stage-13.md "Decisions made during scoping").
  // Stage 14 Batch A — extended intake fields
  submissionDate?: Date | null;
  projectDeadline?: Date | null;
  projectBudget?: string | null;
  mainContractorName?: string | null;
  mainContractorContactName?: string | null;
  mainContractorPhone?: string | null;
  mainContractorEmail?: string | null;
  mainContractorAddressLine1?: string | null;
  mainContractorAddressLine2?: string | null;
  mainContractorCity?: string | null;
  mainContractorState?: string | null;
  mainContractorTaxNumber?: string | null;
  interiorContractorName?: string | null;
  mainConsultantName?: string | null;
  interiorConsultantName?: string | null;
  endClientName?: string | null;
  endClientPhone?: string | null;
  endClientEmail?: string | null;
  endClientAddressLine1?: string | null;
  endClientAddressLine2?: string | null;
  endClientCity?: string | null;
  endClientState?: string | null;
  endClientGstNumber?: string | null;
  /**
   * Stage 33 S33-17: absent = keep; an object replaces the whole estimate (stamped against `currency` if this
   * request changes it, else the stored currency); null clears it (SQL NULL).
   */
  quickEstimate?: ParsedQuickEstimate | null;
}

export interface ListInquiriesParams {
  /** "mine" = current user's own; "all" = scoped by role (see below). */
  scope: "mine" | "all";
  /** Full-text search across inquiry name and external company name. */
  search?: string;
  /** Earliest createdAt to include (inclusive). */
  dateFrom?: Date;
  /** Latest createdAt to include (inclusive). */
  dateTo?: Date;
  /** 1-based page number. */
  page: number;
  /** Records per page. */
  pageSize: number;
  /**
   * Additional external-company filter for internal users viewing "All" scope.
   * When set, narrows results to inquiries with this externalCompanyId, within
   * the session's org. Ignored for external users (they're already scoped to
   * their own company by the scope=all condition).
   */
  externalCompanyId?: string;
}

// ─── Queries ────────────────────────────────────────────────────────────────

/**
 * Paginated, filtered inquiry list with RBAC visibility rules.
 *
 * Visibility rules (enforced server-side from session — never from URL params):
 *   scope="mine"  — always filters to createdByUserId = session.userId
 *   scope="all"   — external user (session.isExternal): own company only (none if unlinked)
 *                 — internal user: full org scope
 *
 * Returns { inquiries, total } — total is the count before pagination, used
 * by the caller to compute page count.
 *
 * Tenancy: organizationId always scoped to session.organizationId.
 */
// Extract Prisma's InquiryWhereInput type without explicitly importing from @prisma/client.
// NonNullable strips the `| undefined` from the optional `where` property.
type InquiryWhereInput = NonNullable<
  NonNullable<Parameters<typeof prisma.inquiry.findMany>[0]>["where"]
>;

export async function listInquiriesPaginated(
  session: SessionData,
  params: ListInquiriesParams,
) {
  const { scope, search, dateFrom, dateTo, page, pageSize } = params;

  // Build AND conditions incrementally to keep the where clause type-safe
  // without explicitly importing Prisma namespace types.
  const andConditions: InquiryWhereInput[] = [
    ownedInquiryWhere(session),
  ];

  // Scope: my own vs. role-scoped "all".  Company ownership (external users) is
  // already enforced by ownedInquiryWhere above for BOTH scopes.
  if (scope === "mine") {
    andConditions.push({ createdByUserId: session.userId });
  }

  // Optional external-company filter — internal users only.
  // Narrows within the org; never replaces the org-level scope above.
  // Ignored for external users (their externalCompanyId is already enforced above).
  if (params.externalCompanyId && !session.isExternal) {
    andConditions.push({ externalCompanyId: params.externalCompanyId });
  }

  // Date range filter on createdAt
  if (dateFrom || dateTo) {
    andConditions.push({
      createdAt: {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateTo ? { lte: dateTo } : {}),
      },
    });
  }

  // Full-text search across name and external company name
  if (search && search.trim()) {
    andConditions.push({
      OR: [
        { name: { contains: search, mode: "insensitive" } },
        { externalCompany: { name: { contains: search, mode: "insensitive" } } },
      ],
    });
  }

  const where: InquiryWhereInput = { AND: andConditions };

  const [total, inquiries] = await Promise.all([
    prisma.inquiry.count({ where }),
    prisma.inquiry.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      // Stage 34 D-8: the saved estimate is read again, but only to compute `estimateTotal` below; it is
      // dropped from the returned rows (the list never returns the snapshot or its lines).
      include: {
        externalCompany: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true, username: true } },
        // Stage 34 Q2: the most recent project this caller may see (ownership filter, so a link never 404s).
        projects: {
          where: ownedProjectWhere(session),
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { id: true },
        },
      },
    }),
  ]);

  const rows = inquiries.map(({ quickEstimate, projects, ...row }) => ({
    ...row,
    estimateTotal: estimateTotalOf(quickEstimate as InquiryQuickEstimateV1 | null),
    projectId: projects[0]?.id ?? null,
  }));

  return { inquiries: rows, total };
}

/**
 * Get a single inquiry by id, scoped to the session org (tenancy guard).
 * Returns null if not found or if it belongs to a different org.
 */
export async function getInquiryById(session: SessionData, inquiryId: string) {
  const row = await prisma.inquiry.findFirst({
    where: { id: inquiryId, ...ownedInquiryWhere(session) },
    include: {
      // country included so the edit page can derive GST conditional (D20) without an extra fetch
      externalCompany: { select: { id: true, name: true, country: true } },
      createdBy: { select: { id: true, username: true } },
      // Stage 34 Q2: the most recent project this caller may see (ownership filter, so a link never 404s).
      projects: {
        where: ownedProjectWhere(session),
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, projectNumber: true, name: true },
      },
    },
  });
  if (!row) return null;
  const { projects, ...inquiry } = row;
  return { ...inquiry, project: projects[0] ?? null };
}

// ─── Mutations ──────────────────────────────────────────────────────────────

/**
 * Create a new inquiry scoped to the session org.
 *
 * `inquiryNumber` is assigned as MAX(inquiryNumber) + 1 within the org, inside a
 * transaction. The @@unique([organizationId, inquiryNumber]) DB constraint is the
 * real guard against concurrent creates duplicating a number — a P2002 on that
 * pair is surfaced as a { code: "SEQUENCE_CONFLICT" } error.
 *
 * When `externalCompanyId` is resolved to a non-null value, `companyInquiryNumber`
 * is additionally assigned as MAX(companyInquiryNumber) + 1 scoped to that company,
 * inside the same transaction. The @@unique([externalCompanyId, companyInquiryNumber])
 * DB constraint guards against concurrent per-company race collisions (also P2002 →
 * SEQUENCE_CONFLICT). When no company is linked, `companyInquiryNumber` is left null.
 *
 * Also verifies `externalCompanyId` (if given) belongs to the session's org before
 * inserting, to prevent cross-tenant references.
 *
 * Throws { code: "SEQUENCE_CONFLICT" } on an inquiryNumber or companyInquiryNumber
 * race collision, or { code: "INVALID_EXTERNAL_COMPANY" } if externalCompanyId
 * doesn't resolve within the org. All other errors propagate to the caller.
 *
 * Stage 31 S31-12: a SEQUENCE_CONFLICT is retried (fresh transaction each time, up to 3 attempts in
 * total) before it reaches the caller.
 */
export function createInquiry(session: SessionData, input: CreateInquiryInput) {
  return withSequenceRetry(() => createInquiryOnce(session, input));
}

async function createInquiryOnce(
  session: SessionData,
  input: CreateInquiryInput,
) {
  // External users always get their session company (client value ignored); an
  // unlinked external user is refused.  Internal users may pick any company.
  if (session.isExternal && session.externalCompanyId === null) {
    throw Object.assign(new Error("Your account is not linked to a company"), {
      code: "NO_COMPANY",
    });
  }
  const resolvedExternalCompanyId = session.isExternal
    ? session.externalCompanyId
    : (input.externalCompanyId ?? null);

  try {
    return await prisma.$transaction(async (tx) => {
      // Derive destinationCountry from the linked company's country enum (D19).
      // When no company is linked, store "" — the GST conditional does not fire (D21).
      let destinationCountry = "";
      if (resolvedExternalCompanyId) {
        const company = await tx.externalCompany.findFirst({
          where: { id: resolvedExternalCompanyId, organizationId: session.organizationId },
          select: { id: true, country: true },
        });
        if (!company) {
          throw Object.assign(new Error("External company not found."), {
            code: "INVALID_EXTERNAL_COMPANY",
          });
        }
        destinationCountry = company.country === "INDIA" ? "India" : "UAE";
      }

      // Org-wide sequence number (existing pattern)
      const orgMax = await tx.inquiry.aggregate({
        where: { organizationId: session.organizationId },
        _max: { inquiryNumber: true },
      });
      const inquiryNumber = (orgMax._max.inquiryNumber ?? 0) + 1;

      // Per-company sequence number — only when a company is linked
      let companyInquiryNumber: number | null = null;
      if (resolvedExternalCompanyId) {
        const companyMax = await tx.inquiry.aggregate({
          where: { externalCompanyId: resolvedExternalCompanyId },
          _max: { companyInquiryNumber: true },
        });
        companyInquiryNumber = (companyMax._max.companyInquiryNumber ?? 0) + 1;
      }

      return tx.inquiry.create({
        data: {
          organizationId: session.organizationId,
          createdByUserId: session.userId,
          inquiryNumber,
          companyInquiryNumber,
          name: input.name,
          // destinationCountry derived from company.country above (D19); "" when no company (D21)
          destinationCountry,
          currency: input.currency,
          projectLocation: input.projectLocation ?? null,
          status: "NEW",
          externalCompanyId: resolvedExternalCompanyId,
          // Stage 14 Batch A — extended intake fields
          submissionDate: input.submissionDate ?? null,
          projectDeadline: input.projectDeadline ?? null,
          projectBudget: input.projectBudget ?? null,
          mainContractorName: input.mainContractorName ?? null,
          mainContractorContactName: input.mainContractorContactName ?? null,
          mainContractorPhone: input.mainContractorPhone ?? null,
          mainContractorEmail: input.mainContractorEmail ?? null,
          mainContractorAddressLine1: input.mainContractorAddressLine1 ?? null,
          mainContractorAddressLine2: input.mainContractorAddressLine2 ?? null,
          mainContractorCity: input.mainContractorCity ?? null,
          mainContractorState: input.mainContractorState ?? null,
          mainContractorTaxNumber: input.mainContractorTaxNumber ?? null,
          interiorContractorName: input.interiorContractorName ?? null,
          mainConsultantName: input.mainConsultantName ?? null,
          interiorConsultantName: input.interiorConsultantName ?? null,
          endClientName: input.endClientName ?? null,
          endClientPhone: input.endClientPhone ?? null,
          endClientEmail: input.endClientEmail ?? null,
          endClientAddressLine1: input.endClientAddressLine1 ?? null,
          endClientAddressLine2: input.endClientAddressLine2 ?? null,
          endClientCity: input.endClientCity ?? null,
          endClientState: input.endClientState ?? null,
          endClientGstNumber: input.endClientGstNumber ?? null,
          // Stage 33 S33-17: stamped with the inquiry's own currency; a mismatching client currency throws
          // QuickEstimateError (the route maps it to 400 INVALID_QUICK_ESTIMATE).
          ...(input.quickEstimate
            ? {
                quickEstimate: stampQuickEstimate(
                  input.quickEstimate,
                  input.currency,
                  session.name || session.username,
                  new Date(),
                ) as unknown as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
    });
  } catch (err) {
    // P2002 on (organizationId, inquiryNumber) or (externalCompanyId, companyInquiryNumber)
    // = concurrent race collision on either sequence
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: string }).code === "P2002"
    ) {
      throw Object.assign(new Error("Inquiry number conflict — please try again."), {
        code: "SEQUENCE_CONFLICT",
      });
    }
    throw err;
  }
}

/**
 * Update editable fields on an inquiry.
 *
 * Only inquiries with status === "NEW" are editable.
 * Throws { code: "NOT_FOUND" } if the inquiry doesn't exist or belongs to a
 * different org. Throws { code: "NOT_EDITABLE" } if status !== "NEW".
 *
 * `externalCompanyId` is never touched — it is locked for the life of the
 * record (see stage-13.md "Decisions made during scoping").
 *
 * Stage 33: also throws a QuickEstimateError ({ code: "INVALID_QUICK_ESTIMATE" }) when the estimate's
 * client-sent currency differs from the effective inquiry currency. The NEW-only gate covers a clear too.
 */
export async function updateInquiry(
  session: SessionData,
  inquiryId: string,
  input: UpdateInquiryInput,
) {
  const inquiry = await prisma.inquiry.findFirst({
    where: { id: inquiryId, ...ownedInquiryWhere(session) },
    select: { id: true, status: true, currency: true },
  });

  if (!inquiry) {
    throw Object.assign(new Error("Inquiry not found."), { code: "NOT_FOUND" });
  }
  if (inquiry.status !== "NEW") {
    throw Object.assign(
      new Error("Only NEW inquiries can be edited."),
      { code: "NOT_EDITABLE" },
    );
  }

  // Build the update data from only the provided (non-undefined) fields.
  // externalCompanyId and destinationCountry are explicitly excluded — both locked for the life of the record.
  const data: {
    name?: string;
    // destinationCountry excluded — derived at create time, never updated (D19)
    currency?: string;
    projectLocation?: string | null;
    // Stage 14 Batch A — extended intake fields
    submissionDate?: Date | null;
    projectDeadline?: Date | null;
    projectBudget?: string | null;
    mainContractorName?: string | null;
    mainContractorContactName?: string | null;
    mainContractorPhone?: string | null;
    mainContractorEmail?: string | null;
    mainContractorAddressLine1?: string | null;
    mainContractorAddressLine2?: string | null;
    mainContractorCity?: string | null;
    mainContractorState?: string | null;
    mainContractorTaxNumber?: string | null;
    interiorContractorName?: string | null;
    mainConsultantName?: string | null;
    interiorConsultantName?: string | null;
    endClientName?: string | null;
    endClientPhone?: string | null;
    endClientEmail?: string | null;
    endClientAddressLine1?: string | null;
    endClientAddressLine2?: string | null;
    endClientCity?: string | null;
    endClientState?: string | null;
    endClientGstNumber?: string | null;
    // Stage 33 S33-17: DbNull = SQL NULL (a plain null is a type error on Json?; JsonNull would store JSON null)
    quickEstimate?: Prisma.InputJsonValue | typeof Prisma.DbNull;
  } = {};
  if (input.name !== undefined) data.name = input.name;
  // destinationCountry: excluded from updates — locked at create time (D19)
  if (input.currency !== undefined) data.currency = input.currency;
  if (input.projectLocation !== undefined)
    data.projectLocation = input.projectLocation;
  // Stage 14 Batch A — extended intake fields
  if (input.submissionDate !== undefined) data.submissionDate = input.submissionDate;
  if (input.projectDeadline !== undefined) data.projectDeadline = input.projectDeadline;
  if (input.projectBudget !== undefined) data.projectBudget = input.projectBudget;
  if (input.mainContractorName !== undefined) data.mainContractorName = input.mainContractorName;
  if (input.mainContractorContactName !== undefined) data.mainContractorContactName = input.mainContractorContactName;
  if (input.mainContractorPhone !== undefined) data.mainContractorPhone = input.mainContractorPhone;
  if (input.mainContractorEmail !== undefined) data.mainContractorEmail = input.mainContractorEmail;
  if (input.mainContractorAddressLine1 !== undefined) data.mainContractorAddressLine1 = input.mainContractorAddressLine1;
  if (input.mainContractorAddressLine2 !== undefined) data.mainContractorAddressLine2 = input.mainContractorAddressLine2;
  if (input.mainContractorCity !== undefined) data.mainContractorCity = input.mainContractorCity;
  if (input.mainContractorState !== undefined) data.mainContractorState = input.mainContractorState;
  if (input.mainContractorTaxNumber !== undefined) data.mainContractorTaxNumber = input.mainContractorTaxNumber;
  if (input.interiorContractorName !== undefined) data.interiorContractorName = input.interiorContractorName;
  if (input.mainConsultantName !== undefined) data.mainConsultantName = input.mainConsultantName;
  if (input.interiorConsultantName !== undefined) data.interiorConsultantName = input.interiorConsultantName;
  if (input.endClientName !== undefined) data.endClientName = input.endClientName;
  if (input.endClientPhone !== undefined) data.endClientPhone = input.endClientPhone;
  if (input.endClientEmail !== undefined) data.endClientEmail = input.endClientEmail;
  if (input.endClientAddressLine1 !== undefined) data.endClientAddressLine1 = input.endClientAddressLine1;
  if (input.endClientAddressLine2 !== undefined) data.endClientAddressLine2 = input.endClientAddressLine2;
  if (input.endClientCity !== undefined) data.endClientCity = input.endClientCity;
  if (input.endClientState !== undefined) data.endClientState = input.endClientState;
  if (input.endClientGstNumber !== undefined) data.endClientGstNumber = input.endClientGstNumber;
  if (input.quickEstimate === null) {
    data.quickEstimate = Prisma.DbNull;
  } else if (input.quickEstimate !== undefined) {
    // Stamped against the currency this request sets, else the stored one. A later currency-only PATCH leaves
    // the saved estimate as it is (drift is allowed).
    data.quickEstimate = stampQuickEstimate(
      input.quickEstimate,
      input.currency ?? inquiry.currency,
      session.name || session.username,
      new Date(),
    ) as unknown as Prisma.InputJsonValue;
  }

  return prisma.inquiry.update({
    where: { id: inquiryId },
    data,
    include: {
      externalCompany: { select: { id: true, name: true } },
    },
  });
}

/**
 * Dismiss an inquiry: set status → "DISMISSED".
 *
 * Tenancy guard via findFirst. Throws { code: "ALREADY_CLOSED" } if the inquiry
 * is already DISMISSED or CONVERTED (idempotency guard). Throws { code: "NOT_FOUND" }
 * if the inquiry doesn't exist or belongs to a different org.
 */
export async function dismissInquiry(session: SessionData, inquiryId: string) {
  const inquiry = await prisma.inquiry.findFirst({
    where: { id: inquiryId, ...ownedInquiryWhere(session) },
    select: { id: true, status: true },
  });

  if (!inquiry) {
    throw Object.assign(new Error("Inquiry not found."), { code: "NOT_FOUND" });
  }
  if (inquiry.status === "DISMISSED" || inquiry.status === "CONVERTED") {
    throw Object.assign(new Error("Inquiry is already closed."), {
      code: "ALREADY_CLOSED",
    });
  }

  return prisma.inquiry.update({
    where: { id: inquiryId },
    data: { status: "DISMISSED" },
  });
}

/**
 * Convert an inquiry into a Project.
 *
 * Runs as a single `$transaction`:
 *   1. Fetch + tenancy-guard the inquiry (must be NEW).
 *   2. MAX+1 `projectNumber` for the org (inlined from createProject pattern to
 *      keep the entire operation in one atomic transaction).
 *   3. If the inquiry has a linked company, MAX+1 `companyProjectNumber` scoped
 *      to that company — independently assigned for the new Project (not copied
 *      from the Inquiry's companyInquiryNumber, which is a different sequence).
 *   4. Create the Project with the inquiry's fields + `inquiryId`.
 *   5. Flip `Inquiry.status → "CONVERTED"`.
 *
 * Returns the newly created Project.
 *
 * Throws { code: "NOT_FOUND" } if the inquiry doesn't exist or is from another org.
 * Throws { code: "ALREADY_CLOSED" } if already DISMISSED or CONVERTED.
 * Throws { code: "SEQUENCE_CONFLICT" } on a concurrent projectNumber or
 * companyProjectNumber P2002 (after the Stage 31 S31-12 retry: 3 attempts, fresh transaction each).
 */
export function convertInquiryToProject(session: SessionData, inquiryId: string) {
  return withSequenceRetry(() => convertInquiryToProjectOnce(session, inquiryId));
}

async function convertInquiryToProjectOnce(
  session: SessionData,
  inquiryId: string,
) {
  try {
    return await prisma.$transaction(async (tx) => {
      // Step 1: fetch + tenancy guard
      const inquiry = await tx.inquiry.findFirst({
        where: { id: inquiryId, ...ownedInquiryWhere(session) },
      });
      if (!inquiry) {
        throw Object.assign(new Error("Inquiry not found."), { code: "NOT_FOUND" });
      }
      if (inquiry.status === "DISMISSED" || inquiry.status === "CONVERTED") {
        throw Object.assign(new Error("Inquiry is already closed."), {
          code: "ALREADY_CLOSED",
        });
      }

      // Step 2: MAX+1 projectNumber for this org (mirrors createProject pattern)
      const orgMax = await tx.project.aggregate({
        where: { organizationId: session.organizationId },
        _max: { projectNumber: true },
      });
      const projectNumber = (orgMax._max.projectNumber ?? 0) + 1;

      // Step 3: per-company sequence number for the new Project — independently assigned,
      // not copied from the Inquiry's companyInquiryNumber (those are separate sequences).
      let companyProjectNumber: number | null = null;
      if (inquiry.externalCompanyId) {
        const companyMax = await tx.project.aggregate({
          where: { externalCompanyId: inquiry.externalCompanyId },
          _max: { companyProjectNumber: true },
        });
        companyProjectNumber = (companyMax._max.companyProjectNumber ?? 0) + 1;
      }

      // Step 4: create the Project populated from the Inquiry's fields
      // Stage 22 B4: freeze the org's ComponentType config in the same tx as the Project row (write-once).
      const configSnapshot = await loadConfigSnapshot(tx, session.organizationId);
      // Stage 23 B3 (D-21/D-22): same pin + 13a check as createProject(); FormulaPinError -> 409.
      const formulaSetId = await resolveFormulaSetPin(tx, session.organizationId, configSnapshot);
      const project = await tx.project.create({
        // Never echo the snapshot in the create response (Stage 22 B3).
        omit: { configSnapshot: true },
        data: {
          configSnapshot: configSnapshot as unknown as Prisma.InputJsonValue,
          formulaSetId,
          organizationId: session.organizationId,
          createdByUserId: session.userId,
          projectNumber,
          companyProjectNumber,
          name: inquiry.name,
          destinationCountry: inquiry.destinationCountry,
          currency: inquiry.currency,
          projectLocation: inquiry.projectLocation ?? null,
          status: "DRAFT",
          externalCompanyId: inquiry.externalCompanyId ?? null,
          inquiryId: inquiry.id,
          // Stage 14 Batch A — propagate all extended intake fields from Inquiry to Project
          submissionDate: inquiry.submissionDate ?? null,
          projectDeadline: inquiry.projectDeadline ?? null,
          projectBudget: inquiry.projectBudget ?? null,
          mainContractorName: inquiry.mainContractorName ?? null,
          mainContractorContactName: inquiry.mainContractorContactName ?? null,
          mainContractorPhone: inquiry.mainContractorPhone ?? null,
          mainContractorEmail: inquiry.mainContractorEmail ?? null,
          mainContractorAddressLine1: inquiry.mainContractorAddressLine1 ?? null,
          mainContractorAddressLine2: inquiry.mainContractorAddressLine2 ?? null,
          mainContractorCity: inquiry.mainContractorCity ?? null,
          mainContractorState: inquiry.mainContractorState ?? null,
          mainContractorTaxNumber: inquiry.mainContractorTaxNumber ?? null,
          interiorContractorName: inquiry.interiorContractorName ?? null,
          mainConsultantName: inquiry.mainConsultantName ?? null,
          interiorConsultantName: inquiry.interiorConsultantName ?? null,
          endClientName: inquiry.endClientName ?? null,
          endClientPhone: inquiry.endClientPhone ?? null,
          endClientEmail: inquiry.endClientEmail ?? null,
          endClientAddressLine1: inquiry.endClientAddressLine1 ?? null,
          endClientAddressLine2: inquiry.endClientAddressLine2 ?? null,
          endClientCity: inquiry.endClientCity ?? null,
          endClientState: inquiry.endClientState ?? null,
          endClientGstNumber: inquiry.endClientGstNumber ?? null,
        },
      });

      // Step 5: mark the inquiry as converted
      await tx.inquiry.update({
        where: { id: inquiryId },
        data: { status: "CONVERTED" },
      });

      return project;
    });
  } catch (err) {
    // P2002 on (organizationId, projectNumber) or (externalCompanyId, companyProjectNumber)
    // = concurrent race collision on either sequence
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: string }).code === "P2002"
    ) {
      throw Object.assign(new Error("Project number conflict — please try again."), {
        code: "SEQUENCE_CONFLICT",
      });
    }
    throw err;
  }
}
