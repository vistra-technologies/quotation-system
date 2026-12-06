import { redirect } from "next/navigation";
import { internalFetch } from "@/lib/internal-fetch";
import { orgHref } from "@/lib/orgHref";
import { CreateExternalCompanyForm } from "./create-external-company-form";

// Always render live — reads session cookie and DB.
export const dynamic = "force-dynamic";

/**
 * Create-external-company page (Server Component shell).
 *
 * Gates on MANAGE_USERS; delegates the interactive form to the
 * CreateExternalCompanyForm Client Component.
 *
 * Stage 12 Batch 6: switched from requireSession/requirePermissionFor to
 * internalFetch against /api/v1/orgs/[orgSlug]/me for MANAGE_USERS check.
 * Stage 42b B1 (mockup M3, Q-D90): the helper subtitle is gone; the form owns the heading.
 */
export default async function NewExternalCompanyPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  const base = await orgHref(orgSlug, "");

  const meRes = await internalFetch(`/api/v1/orgs/${orgSlug}/me`);
  if (meRes.status === 401) redirect(await orgHref(orgSlug, "/login"));
  if (meRes.status === 403) redirect(await orgHref(orgSlug, "/dashboard"));

  const me = (await meRes.json()) as { adminPermissions: string[] };
  if (!me.adminPermissions.includes("MANAGE_USERS")) {
    redirect(await orgHref(orgSlug, "/dashboard"));
  }

  return (
    <CreateExternalCompanyForm
      orgSlug={orgSlug}
      backHref={`${base}/admin/external-companies`}
    />
  );
}
