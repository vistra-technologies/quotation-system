import { isValidEmailShape } from "@/lib/company-details";

// Stage 42b B1: plain (server and client safe) helpers for the 8 contact and billing fields of the external
// company pages. Kept out of the "use client" _company-ui.tsx so server components can call them.

/** End Client order: contact, phone, email, tax number, then the address. */
export const DETAIL_KEYS = [
  "contactName",
  "phone",
  "email",
  "taxNumber",
  "addressLine1",
  "addressLine2",
  "city",
  "state",
] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];
export type DetailValues = Record<DetailKey, string>;

export function toDetailValues(src: Partial<Record<DetailKey, string | null>>): DetailValues {
  const out = {} as DetailValues;
  for (const k of DETAIL_KEYS) out[k] = src[k] ?? "";
  return out;
}

/** S42b-5: the email shape is checked only when the field is filled. */
export function isEmailInvalid(email: string): boolean {
  const v = email.trim();
  return v !== "" && !isValidEmailShape(v);
}
