import { redirect } from "next/navigation";
import { notFound } from "next/navigation";
import { internalFetch } from "@/lib/internal-fetch";
import { orgHref } from "@/lib/orgHref";
import { EditExternalCompanyForm } from "./edit-external-company-form";
import { toDetailValues, type DetailKey } from "../_company-fields";

// Always render live — reads session cookie and DB.
export const dynamic = "force-dynamic";

// ─── API response types ──────────────────────────────────────────────────────

type CompanyDetail = {
  id: string;
  name: string;
  type: string;
  country: string;
  defaultCurrency: string;
} & Record<DetailKey, string | null>;

// ─── Page ────────────────────────────────────────────────────────────────────

/**
 * External company detail page (Server Component shell).
 *
 * Gates on MANAGE_USERS; fetches the company with its 8 contact and billing details and delegates the
 * interactive page (read-only first, two sections each with its own Edit) to EditExternalCompanyForm.
 *
 * Stage 13 Batch 2. Stage 42b B1 (mockup M3, Q-D90): read-only first; the heading is the company name and the
 * two helper subtitles are gone.
 */
export default async function EditExternalCompanyPage({
  params,
}: {
  params: Promise<{ orgSlug: string; companyId: string }>;
}) {
  const { orgSlug, companyId } = await params;
  const base = await orgHref(orgSlug, "");

  const [meRes, companyRes] = await Promise.all([
    internalFetch(`/api/v1/orgs/${orgSlug}/me`),
    internalFetch(`/api/v1/orgs/${orgSlug}/external-companies/${companyId}`),
  ]);

  if (meRes.status === 401 || companyRes.status === 401) {
    redirect(await orgHref(orgSlug, "/login"));
  }
  if (meRes.status === 403) redirect(await orgHref(orgSlug, "/dashboard"));

  const me = (await meRes.json()) as { adminPermissions: string[] };
  if (!me.adminPermissions.includes("MANAGE_USERS")) {
    redirect(await orgHref(orgSlug, "/dashboard"));
  }

  if (companyRes.status === 404) {
    notFound();
  }

  if (!companyRes.ok) {
    redirect(await orgHref(orgSlug, "/admin/external-companies"));
  }

  const { company } = (await companyRes.json()) as { company: CompanyDetail };

  return (
    <EditExternalCompanyForm
      orgSlug={orgSlug}
      companyId={companyId}
      backHref={`${base}/admin/external-companies`}
      initialBase={{
        name: company.name,
        type: company.type,
        country: company.country,
        defaultCurrency: company.defaultCurrency,
      }}
      initialDetails={toDetailValues(company)}
    />
  );
}
