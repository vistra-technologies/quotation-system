import type { SessionData } from "@/lib/session";

// Stage 42b B0: shared parsing for the 8 contact and billing detail fields kept on ExternalCompany
// (plain names) and copied onto Inquiry and Project (mainContractor* names, Q-D79).
// Semantics (Q-D93): key absent = not in the result (callers leave the column unchanged); a string is
// trimmed; blank, whitespace or null clears to null; non-string, over the cap or a bad email shape is an error.

export const COMPANY_DETAIL_FIELDS = [
  "contactName",
  "phone",
  "email",
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "taxNumber",
] as const;

export const MAIN_CONTRACTOR_DETAIL_FIELDS = [
  "mainContractorContactName",
  "mainContractorPhone",
  "mainContractorEmail",
  "mainContractorAddressLine1",
  "mainContractorAddressLine2",
  "mainContractorCity",
  "mainContractorState",
  "mainContractorTaxNumber",
] as const;

export const DETAIL_TEXT_MAX_LENGTH = 200;
export const DETAIL_EMAIL_MAX_LENGTH = 254;

export function isValidEmailShape(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export type DetailParseResult<F extends string> =
  | { ok: true; values: Partial<Record<F, string | null>> }
  | { ok: false; error: string };

export function parseDetailFields<F extends string>(
  body: Record<string, unknown>,
  fields: readonly F[],
): DetailParseResult<F> {
  const values: Partial<Record<F, string | null>> = {};
  for (const field of fields) {
    if (!(field in body) || body[field] === undefined) continue;
    const raw = body[field];
    if (raw === null) {
      values[field] = null;
      continue;
    }
    if (typeof raw !== "string") return { ok: false, error: `${field} must be a string` };
    const trimmed = raw.trim();
    if (!trimmed) {
      values[field] = null;
      continue;
    }
    const isEmail = field.toLowerCase().endsWith("email");
    const max = isEmail ? DETAIL_EMAIL_MAX_LENGTH : DETAIL_TEXT_MAX_LENGTH;
    if (trimmed.length > max) {
      return { ok: false, error: `${field} must be at most ${max} characters` };
    }
    if (isEmail && !isValidEmailShape(trimmed)) {
      return { ok: false, error: `${field} must be a valid email address` };
    }
    values[field] = trimmed;
  }
  return { ok: true, values };
}

/**
 * S42b-4: who may read a company's details. Internal users: any company in their org (the caller already
 * scopes by organizationId). External users: their own company only.
 */
export function canReadCompanyDetails(
  session: Pick<SessionData, "isExternal" | "externalCompanyId">,
  companyId: string,
): boolean {
  if (!session.isExternal) return true;
  return session.externalCompanyId !== null && session.externalCompanyId === companyId;
}
