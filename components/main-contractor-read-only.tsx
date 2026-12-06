import { getTranslations } from "next-intl/server";
import type { McKey } from "@/lib/main-contractor-fill";

/**
 * Stage 42b B2 (mockup M4, Q-D91): the read-only main-contractor block for the inquiry and project detail pages, as
 * grid children of the Contractor card (name across both columns, the 8 details, then the divider). Empty reads "Not set".
 * A server component: it imports only the non-client helper module.
 *
 * `spacing` follows the host card: the inquiry page's grid has its own row gap, the project page's rows use mb-[14px].
 */
const LABELS: Record<McKey, string> = {
  mainContractorName: "fieldName",
  mainContractorContactName: "fieldContactName",
  mainContractorPhone: "fieldPhone",
  mainContractorEmail: "fieldEmail",
  mainContractorTaxNumber: "fieldTaxNumber",
  mainContractorAddressLine1: "fieldAddressLine1",
  mainContractorAddressLine2: "fieldAddressLine2",
  mainContractorCity: "fieldCity",
  mainContractorState: "fieldState",
};

// The mockup order: name, contact, phone, email, tax number, address lines, city, state.
const DISPLAY_ORDER: McKey[] = [
  "mainContractorName",
  "mainContractorContactName",
  "mainContractorPhone",
  "mainContractorEmail",
  "mainContractorTaxNumber",
  "mainContractorAddressLine1",
  "mainContractorAddressLine2",
  "mainContractorCity",
  "mainContractorState",
];

export async function MainContractorReadOnly({
  values,
  spacing,
}: {
  values: Partial<Record<McKey, string | null>>;
  spacing: "row-gap" | "margin";
}) {
  const t = await getTranslations("mainContractor");
  const mb = spacing === "margin" ? "mb-[14px] " : "";
  return (
    <>
      {DISPLAY_ORDER.map((key) => {
        const value = values[key];
        return (
          <div key={key} className={`${mb}${key === "mainContractorName" ? "sm:col-span-2" : ""}`.trim() || undefined}>
            <p className="text-[10px] font-bold uppercase tracking-wider text-text-muted">{t(LABELS[key])}</p>
            <p className="mt-1 break-words text-sm text-text-body">
              {value ? value : <span className="text-text-muted">{t("notSet")}</span>}
            </p>
          </div>
        );
      })}
      <div className={`${mb}border-t border-border sm:col-span-2`} aria-hidden="true" />
    </>
  );
}
