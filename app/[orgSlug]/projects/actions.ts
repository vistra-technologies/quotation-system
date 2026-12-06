"use server";

import { revalidatePath } from "next/cache";
import { redirect, RedirectType } from "next/navigation";
import { internalFetch } from "@/lib/internal-fetch";
import { orgHref } from "@/lib/orgHref";
import { withAction } from "@/lib/with-route";
import { apiErrorMessage } from "@/lib/api-error-message";
import {
  MAIN_CONTRACTOR_EMAIL_ERROR,
  hasBadMainContractorEmail,
  readMainContractorDetails,
} from "@/lib/main-contractor-fill";

// ---------------------------------------------------------------------------
// createProject
// ---------------------------------------------------------------------------

export type CreateProjectState = { error: string | null };

/**
 * Create a new project within the session's org.
 *
 * Thin marshaler (Stage 12): parses FormData, delegates to
 * POST /api/v1/orgs/[orgSlug]/projects via internalFetch.
 * All tenancy enforcement and business logic live in the route handler.
 *
 * Uses the useActionState signature so the client form can surface errors
 * (e.g. project number conflict on concurrent creates) rather than crashing
 * to an error boundary.
 *
 * Stage 14 Batch C: removed destinationCountry (derived server-side, D19);
 * added 15 extended intake fields.
 */
export const createProject = withAction(
  "app/[orgSlug]/projects/actions#createProject",
  async (
  prevState: CreateProjectState,
  formData: FormData,
): Promise<CreateProjectState> => {
  const orgSlug = (formData.get("orgSlug") as string | null) ?? "";

  const name = (formData.get("name") as string | null)?.trim();
  const currency = (formData.get("currency") as string | null)?.trim().toUpperCase();
  const projectLocation =
    ((formData.get("projectLocation") as string | null)?.trim()) || null;
  const externalCompanyId = (formData.get("externalCompanyId") as string | null) || null;

  if (!name || !currency) {
    return { error: "Project name and currency are required." };
  }

  // Stage 14 Batch C — extended intake fields
  const getStr = (key: string): string | null =>
    (formData.get(key) as string | null)?.trim() || null;

  // Stage 42b B2: the 8 main contractor detail fields (blank sends null, so an Edit can clear one).
  const mcDetails = readMainContractorDetails(formData);
  if (hasBadMainContractorEmail(mcDetails)) {
    return { error: MAIN_CONTRACTOR_EMAIL_ERROR };
  }

  // C5 (Stage 15 Batch F): strip grouping separators so the DB always stores a
  // clean numeric string ("1000000"), not a formatted one ("10,00,000").
  const rawCreateBudget = getStr("projectBudget");
  const strippedCreateBudget = rawCreateBudget ? rawCreateBudget.replace(/,/g, "") : null;

  const res = await internalFetch(`/api/v1/orgs/${orgSlug}/projects`, {
    method: "POST",
    body: JSON.stringify({
      name,
      currency,
      projectLocation,
      externalCompanyId,
      submissionDate: getStr("submissionDate"),
      projectDeadline: getStr("projectDeadline"),
      projectBudget: strippedCreateBudget,
      mainContractorName: getStr("mainContractorName"),
      ...mcDetails,
      interiorContractorName: getStr("interiorContractorName"),
      mainConsultantName: getStr("mainConsultantName"),
      interiorConsultantName: getStr("interiorConsultantName"),
      endClientName: getStr("endClientName"),
      endClientPhone: getStr("endClientPhone"),
      endClientEmail: getStr("endClientEmail"),
      endClientAddressLine1: getStr("endClientAddressLine1"),
      endClientAddressLine2: getStr("endClientAddressLine2"),
      endClientCity: getStr("endClientCity"),
      endClientState: getStr("endClientState"),
      endClientGstNumber: getStr("endClientGstNumber"),
    }),
  });

  if (res.status === 401 || res.status === 403) {
    redirect(await orgHref(orgSlug, "/login"));
  }

  if (!res.ok) {
    let errorMessage = "An unexpected error occurred — please try again.";
    try {
      const body = (await res.json()) as { error?: string };
      errorMessage = apiErrorMessage(body, errorMessage);
    } catch {
      // ignore JSON parse failure
    }
    return { error: errorMessage };
  }

  const body = (await res.json()) as { project: { id: string } };
  const projectId = body.project.id;

  revalidatePath(`/${orgSlug}/projects`);
  redirect(await orgHref(orgSlug, `/projects/${projectId}`), RedirectType.replace);
});

// ---------------------------------------------------------------------------
// updateProject
// ---------------------------------------------------------------------------

export type UpdateProjectState = { error: string | null };

/**
 * Update editable fields on an existing DRAFT project.
 *
 * Thin marshaler: parses FormData, delegates to
 * PATCH /api/v1/orgs/[orgSlug]/projects/[projectId] via internalFetch.
 * All tenancy enforcement and business logic live in the route handler.
 *
 * Stage 14 Batch C: removed destinationCountry (derived at create, never updated, D19);
 * added 15 extended intake fields.
 */
export const updateProject = withAction(
  "app/[orgSlug]/projects/actions#updateProject",
  async (
  prevState: UpdateProjectState,
  formData: FormData,
): Promise<UpdateProjectState> => {
  const orgSlug = (formData.get("orgSlug") as string | null) ?? "";
  const projectId = (formData.get("projectId") as string | null) ?? "";

  const name = (formData.get("name") as string | null)?.trim();
  const currency = (formData.get("currency") as string | null)?.trim().toUpperCase();
  const projectLocationRaw = (formData.get("projectLocation") as string | null)?.trim();
  const projectLocation = projectLocationRaw || null;

  if (!name || !currency) {
    return { error: "Project name and currency are required." };
  }

  // Stage 14 Batch C — extended intake fields
  const getStr = (key: string): string | null =>
    (formData.get(key) as string | null)?.trim() || null;

  // Stage 42b B2: the 8 main contractor detail fields (blank sends null, so an Edit can clear one).
  const mcDetails = readMainContractorDetails(formData);
  if (hasBadMainContractorEmail(mcDetails)) {
    return { error: MAIN_CONTRACTOR_EMAIL_ERROR };
  }

  // C5 (Stage 15 Batch F): strip grouping separators so the DB always stores a
  // clean numeric string ("1000000"), not a formatted one ("10,00,000").
  const rawUpdateBudget = getStr("projectBudget");
  const strippedUpdateBudget = rawUpdateBudget ? rawUpdateBudget.replace(/,/g, "") : null;

  const res = await internalFetch(
    `/api/v1/orgs/${orgSlug}/projects/${projectId}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        name,
        currency,
        projectLocation,
        submissionDate: getStr("submissionDate"),
        projectDeadline: getStr("projectDeadline"),
        projectBudget: strippedUpdateBudget,
        mainContractorName: getStr("mainContractorName"),
        ...mcDetails,
        interiorContractorName: getStr("interiorContractorName"),
        mainConsultantName: getStr("mainConsultantName"),
        interiorConsultantName: getStr("interiorConsultantName"),
        endClientName: getStr("endClientName"),
        endClientPhone: getStr("endClientPhone"),
        endClientEmail: getStr("endClientEmail"),
        endClientAddressLine1: getStr("endClientAddressLine1"),
        endClientAddressLine2: getStr("endClientAddressLine2"),
        endClientCity: getStr("endClientCity"),
        endClientState: getStr("endClientState"),
        endClientGstNumber: getStr("endClientGstNumber"),
      }),
    },
  );

  if (res.status === 401 || res.status === 403) {
    redirect(await orgHref(orgSlug, "/login"));
  }

  if (res.status === 409) {
    return {
      error:
        "This project cannot be edited — only DRAFT projects are editable.",
    };
  }

  if (!res.ok) {
    let errorMessage = "An unexpected error occurred — please try again.";
    try {
      const body = (await res.json()) as { error?: string };
      errorMessage = apiErrorMessage(body, errorMessage);
    } catch {
      // ignore JSON parse failure
    }
    return { error: errorMessage };
  }

  revalidatePath(`/${orgSlug}/projects/${projectId}`);
  redirect(await orgHref(orgSlug, `/projects/${projectId}`), RedirectType.replace);
});
