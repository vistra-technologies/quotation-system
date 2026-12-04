import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { orgHref, detectIsSubdomain } from "@/lib/orgHref";
import { internalFetch } from "@/lib/internal-fetch";
import { fetchProjectDetail } from "../_project-fetch";
import type { Summary, MaterialListLine } from "@/lib/summary/types";
import { resolveClientField } from "@/lib/summary/pdf-rows";
import { ActionRow } from "./action-row";
import { SummaryTables } from "./summary-tables";
import { OtherSection } from "./other-section";
import type { EnrichedExtraItem } from "@/lib/extra-items";
import { rowName, rowUnit } from "@/lib/extra-items-ui";

// Always render live — reads session cookie and DB.
export const dynamic = "force-dynamic";

/** Response shape from GET /api/v1/orgs/[orgSlug]/projects/[projectId]/calculation (Stage 26 Batch 1). */
interface CalculationResult {
  computedAt: string;
  status: "OK" | "FAILED";
  errorDetail?: string;
  summary: Summary;
  materialList: MaterialListLine[];
  formulaSet: { name: string; version: number };
  /** Stage 38 (Q-D8): material-list items with no ItemPrice in the project currency; absent on an old response. */
  missingPrices?: { currency: string; items: Array<{ code: string; name: string }> };
}

const dateTimeFmt = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** Browser-download-time date, not computedAt — a 3-line local helper, no shared util needed for one use. */
function yyyyMmDd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Summary page — Step 4 of the project wizard (Server Component).
 *
 * Stage 26 Batch 2: replaces the inert placeholder with the finalized mockup's KPI + Material List
 * tables (rendered by the client-island `SummaryTables`), an `ActionRow` (Export/Recompute — inert in
 * this batch, wired in Batch 3/4), a meta-footer with the real formula-set name/version + Computed at,
 * and the restored Back/Next wizard footer. Branches on the Batch 1 `GET .../calculation` route into
 * three renderable states (404 "no calc yet", 200 FAILED, 200 OK) — see stage-26.md Batch 2.
 *
 * fetchProjectDetail is React.cache()-shared with the layout — zero extra round-trips for project data.
 */
export default async function SummaryPage({
  params,
}: {
  params: Promise<{ orgSlug: string; projectId: string }>;
}) {
  const { orgSlug, projectId } = await params;
  const base = await orgHref(orgSlug, "");

  const [{ status, project }, isSubdomain, meRes] = await Promise.all([
    fetchProjectDetail(orgSlug, projectId),
    detectIsSubdomain(orgSlug),
    internalFetch(`/api/v1/orgs/${orgSlug}/me`),
  ]);

  if (status === 401 || status === 403) {
    redirect(await orgHref(orgSlug, "/login"));
  }

  if (!project) notFound();

  // Step-gating: Summary requires the design to have been explicitly
  // submitted (Design page's "Submit Design" button), not just partitionCount>0.
  if (project.partitionCount === 0 || !project.designSubmittedAt) {
    redirect(await orgHref(orgSlug, `/projects/${projectId}`));
  }

  const me = meRes.ok ? ((await meRes.json()) as { orgName?: string; adminPermissions?: string[]; permissionCodes?: string[] }) : null;
  const canQuote = me?.permissionCodes?.includes("QUOTE") ?? false;
  // Stage 40 Batch 5: the Other rows, and the quotation (QUOTE holders only) for the items-changed notice (Q-D63).
  const [calcRes, extraRes, quotationRes] = await Promise.all([
    internalFetch(`/api/v1/orgs/${orgSlug}/projects/${projectId}/calculation`),
    internalFetch(`/api/v1/orgs/${orgSlug}/projects/${projectId}/extra-items`),
    canQuote ? internalFetch(`/api/v1/orgs/${orgSlug}/projects/${projectId}/quotation`) : Promise.resolve(null),
  ]);
  if (!extraRes.ok) throw new Error(`Failed to load the Other items (status ${extraRes.status})`);
  const extraItems = ((await extraRes.json()) as { extraItems: EnrichedExtraItem[] }).extraItems;
  const quotation = quotationRes?.ok ? ((await quotationRes.json()) as { quotation: { number: string; itemsChanged: boolean } }).quotation : null;
  // M3 (Stage 26 R2 review): only a real 404 means "no calculation yet" — any other failure (e.g. a 500)
  // is a genuine error and shouldn't tell the user to go back and resubmit the design.
  if (!calcRes.ok && calcRes.status !== 404) {
    throw new Error(`Failed to load calculation (status ${calcRes.status})`);
  }
  const calc: CalculationResult | null = calcRes.ok
    ? ((await calcRes.json()) as CalculationResult)
    : null;

  const isDraft = project.status === "DRAFT";

  // PDF header fields (Batch 4, S26-9 — no formula set name/version here). Export shouldn't hard-fail the
  // whole page over a cosmetic header field, so /me failures fall back to orgSlug (same fallback me/route.ts
  // itself uses server-side when the org lookup comes back empty).
  const orgName = me?.orgName ?? orgSlug;
  // Stage 38 (Q-D8): the missing-price notice, with an Inventory link for MANAGE_PRICING holders only.
  const missing = calc?.status === "OK" ? (calc.missingPrices?.items.length ?? 0) : 0;
  const canManagePricing = me?.adminPermissions?.includes("MANAGE_PRICING") ?? false;
  const tn = await getTranslations("summaryNotice");
  const otherPdfRows = extraItems.map((r) => ({ code: r.kind === "INVENTORY" ? r.code : "", name: rowName(r), quantity: r.quantity, unit: rowUnit(r) }));
  const { label: clientLabel, value: clientValue } = resolveClientField(
    project.externalCompany?.name ?? null,
    project.endClientName,
  );
  const projectLine = `${project.name} (#${project.projectNumber})`;
  const filename = `summary-${project.projectNumber}-${yyyyMmDd(new Date())}.pdf`;

  return (
    <div className="py-8">
      <div className="mb-6 rounded-md border border-border bg-bg-card p-5 shadow-card">
        {!calc ? (
          // 404 — design submitted, but no ProjectCalculation row stored yet.
          <div className="rounded-md border border-dashed border-border bg-bg-white px-6 py-16 text-center">
            <div
              className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-[10px] bg-primary-softer text-primary"
              aria-hidden="true"
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M3 9h18M9 3v18M13 9v3M17 9v5" />
              </svg>
            </div>
            <p className="text-sm font-bold text-text-heading">No calculation yet</p>
            <p className="mx-auto mt-1 max-w-sm text-xs text-text-muted">
              The design was submitted, but nothing has been computed for it. Go back to Design and
              submit again to generate the material list.
            </p>
            <Link
              href={`${base}/projects/${projectId}/design`}
              className="mt-4 inline-flex items-center rounded-sm border border-border bg-bg-white px-4 py-2 text-xs font-bold text-text-body hover:bg-primary-softer"
            >
              ‹ Back to Design
            </Link>
          </div>
        ) : calc.status === "FAILED" ? (
          // 200, status: FAILED — an old calculation row that failed. Error banner + Recompute only.
          <>
            <div className="flex gap-3 rounded-md bg-status-failed-bg p-4 text-status-failed-text">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="mt-0.5 h-[22px] w-[22px] flex-shrink-0"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M12 8v5M12 16h.01" />
              </svg>
              <div className="flex-1">
                <div className="mb-1 text-sm font-extrabold">Calculation failed</div>
                <div className="whitespace-pre-wrap break-words rounded-md bg-white/50 px-2.5 py-2 font-mono text-xs">
                  {calc.errorDetail}
                </div>
              </div>
            </div>
            <div className="mt-3.5">
              <ActionRow
                isDraft={isDraft}
                showExport={false}
                orgSlug={orgSlug}
                projectId={projectId}
                isSubdomain={isSubdomain}
              />
            </div>
          </>
        ) : (
          // 200, status: OK — the real page.
          <>
            {missing > 0 && calc.missingPrices ? (
              <div
                role="status"
                data-testid="missing-prices-notice"
                className="mb-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-status-pending-border bg-status-pending-bg px-3.5 py-[11px] text-[13px] leading-[1.45] text-status-pending-text"
              >
                <span className="font-bold">{tn("missingPrices", { count: missing, currency: calc.missingPrices.currency })}</span>
                {canManagePricing ? (
                  <Link href={`${base}/admin/inventory?price=unpriced`} className="font-bold underline underline-offset-2">
                    {tn("openInventory")}
                  </Link>
                ) : null}
              </div>
            ) : null}
            {quotation?.itemsChanged ? (
              <div
                role="status"
                data-testid="items-changed-notice"
                className="mb-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-status-pending-border bg-status-pending-bg px-3.5 py-[11px] text-[13px] leading-[1.45] text-status-pending-text"
              >
                <span className="font-bold">{tn("itemsChanged", { number: quotation.number })}</span>
                <Link href={`${base}/projects/${projectId}/quotation`} className="font-bold underline underline-offset-2">
                  {tn("openQuotation")}
                </Link>
              </div>
            ) : null}
            <ActionRow
              isDraft={isDraft}
              showExport={true}
              orgSlug={orgSlug}
              projectId={projectId}
              isSubdomain={isSubdomain}
              orgName={orgName}
              projectLine={projectLine}
              clientLabel={clientLabel}
              clientValue={clientValue}
              computedAtLabel={dateTimeFmt.format(new Date(calc.computedAt))}
              summary={calc.summary}
              materialList={calc.materialList}
              configSnapshot={project.configSnapshot}
              filename={filename}
              otherRows={otherPdfRows}
            />
            <SummaryTables
              summary={calc.summary}
              materialList={calc.materialList}
              configSnapshot={project.configSnapshot}
              otherSlot={<OtherSection orgSlug={orgSlug} projectId={projectId} rows={extraItems} canEdit={isDraft} />}
            />
            <div className="mt-6 flex flex-wrap items-center gap-5 rounded-md border border-border bg-bg-card px-5 py-3.5">
              <div className="flex flex-col gap-px">
                <span className="text-[10.5px] font-extrabold uppercase tracking-wide text-text-muted">
                  Formula Set
                </span>
                <span className="text-xs font-bold text-text-heading">{calc.formulaSet.name}</span>
              </div>
              <div className="h-[30px] w-px flex-shrink-0 bg-border" />
              <div className="flex flex-col gap-px">
                <span className="text-[10.5px] font-extrabold uppercase tracking-wide text-text-muted">
                  Version
                </span>
                <span className="text-xs font-bold text-text-heading">v{calc.formulaSet.version}</span>
              </div>
              <div className="h-[30px] w-px flex-shrink-0 bg-border" />
              <div className="flex flex-col gap-px">
                <span className="text-[10.5px] font-extrabold uppercase tracking-wide text-text-muted">
                  Computed at
                </span>
                <span className="text-xs font-bold text-text-heading">
                  {dateTimeFmt.format(new Date(calc.computedAt))}
                </span>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Card footer — wizard step navigation */}
      <div className="flex items-center justify-between">
        <Link
          href={`${base}/projects/${projectId}/design`}
          className="inline-flex items-center rounded-sm border border-border bg-bg-white px-5 py-2.5 text-sm font-bold text-text-body hover:bg-primary-softer hover:text-text-heading"
        >
          ← Back
        </Link>
        <Link
          href={`${base}/projects/${projectId}/quotation`}
          className="inline-flex items-center rounded-sm bg-primary px-5 py-2.5 text-sm font-bold text-text-on-primary hover:bg-primary-dark"
        >
          Next: Quotation →
        </Link>
      </div>
    </div>
  );
}
