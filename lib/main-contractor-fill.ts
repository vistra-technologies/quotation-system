import { MAIN_CONTRACTOR_DETAIL_FIELDS, isValidEmailShape } from "@/lib/company-details";

// Stage 42b B2 (mockup M4, Q-D91): pure helpers for the main-contractor block on the inquiry and project forms.
// Kept out of any "use client" module so server pages and server actions can import it (a server import of a
// client-module export fails at render, not at tsc).

/** Form field names of the block: the existing name column plus the 8 mainContractor* detail columns (Q-D79). */
export const MC_KEYS = ["mainContractorName", ...MAIN_CONTRACTOR_DETAIL_FIELDS] as const;
export type McKey = (typeof MC_KEYS)[number];
export type McValues = Record<McKey, string>;
export type McDetailKey = (typeof MAIN_CONTRACTOR_DETAIL_FIELDS)[number];

/** What GET .../external-companies/[companyId] returns for the block (name plus the 8 optional details). */
export interface McCompanyDetails {
  name?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  taxNumber?: string | null;
}

/** Which company field feeds which block field. The name also fills from the company name (M4 Q1). */
const SOURCE: Record<McKey, keyof McCompanyDetails> = {
  mainContractorName: "name",
  mainContractorContactName: "contactName",
  mainContractorPhone: "phone",
  mainContractorEmail: "email",
  mainContractorAddressLine1: "addressLine1",
  mainContractorAddressLine2: "addressLine2",
  mainContractorCity: "city",
  mainContractorState: "state",
  mainContractorTaxNumber: "taxNumber",
};

export const EMPTY_MC_VALUES: McValues = {
  mainContractorName: "",
  mainContractorContactName: "",
  mainContractorPhone: "",
  mainContractorEmail: "",
  mainContractorAddressLine1: "",
  mainContractorAddressLine2: "",
  mainContractorCity: "",
  mainContractorState: "",
  mainContractorTaxNumber: "",
};

/** Build form values from a stored record (null columns become empty strings). */
export function mcValuesFrom(source: Partial<Record<McKey, string | null>>): McValues {
  const out = { ...EMPTY_MC_VALUES };
  for (const key of MC_KEYS) out[key] = source[key] ?? "";
  return out;
}

export type FillOutcome = "filled" | "nothing" | "no-details";

export interface FillPlan {
  values: McValues;
  /** How many fields were written. */
  filled: number;
  outcome: FillOutcome;
}

const text = (v: string | null | undefined) => (typeof v === "string" ? v.trim() : "");

/**
 * Fill only the EMPTY fields of the block from a company; never clear and never overwrite (S42b-2, also when the
 * company changes). A field is empty when it is blank after trimming.
 * A company with none of the 8 detail fields fills nothing, not even the name (nothing worth copying).
 */
export function planFill(current: McValues, company: McCompanyDetails): FillPlan {
  const hasDetails = MC_KEYS.some((key) => key !== "mainContractorName" && text(company[SOURCE[key]]) !== "");
  if (!hasDetails) return { values: current, filled: 0, outcome: "no-details" };
  const values = { ...current };
  let filled = 0;
  for (const key of MC_KEYS) {
    const incoming = text(company[SOURCE[key]]);
    if (text(current[key]) === "" && incoming !== "") {
      values[key] = incoming;
      filled++;
    }
  }
  return { values, filled, outcome: filled > 0 ? "filled" : "nothing" };
}

/** The banner shown when a main contractor email fails the check (M4 scene "invalid email on Create"). */
export const MAIN_CONTRACTOR_EMAIL_ERROR = "Enter a valid main contractor email.";

/** The 8 detail values of a submitted form, trimmed; blank is null so an Edit can clear a field. */
export function readMainContractorDetails(formData: FormData): Record<McDetailKey, string | null> {
  const out = {} as Record<McDetailKey, string | null>;
  for (const key of MAIN_CONTRACTOR_DETAIL_FIELDS) {
    const raw = formData.get(key);
    out[key] = (typeof raw === "string" ? raw.trim() : "") || null;
  }
  return out;
}

/** True when a filled main contractor email has a bad shape (blank is fine, S42b-5). */
export function hasBadMainContractorEmail(details: Record<McDetailKey, string | null>): boolean {
  const email = details.mainContractorEmail;
  return email !== null && !isValidEmailShape(email);
}
