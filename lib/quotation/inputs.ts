/**
 * Parsing and checking the editable money inputs of a quotation (PATCH body; Q-D12, Q-D19, Q-D33; updated Stage 40
 * Batch 1). PURE.
 * Amounts are integer cents; the discount is hundredths of a percent for PERCENT and cents for FIXED (the same
 * grammar: non-negative, at most 2 dp), so one parsed integer serves both types.
 *
 * Stage 40 (Q-D41, S40-D1, S40-D2):
 * - `transport` and `otherCharges` keys → 400 "Unknown field" (they are no longer written).
 * - `extraCharges` replaces them: a whole list of { label, amount } rows.
 *   - First two elements must be Transport and Installation (labels exactly, non-negative amounts).
 *   - Up to 20 additional user rows; label 1–60 chars; amount ≥ 0, 2 dp; at most 22 rows total.
 *   - A fully empty added row (label "" AND amount "") is dropped silently.
 */
import { centsToFixed, parseMoneyToCents, parsePercentToHundredths } from "@/lib/money";
import type { DiscountType, ExtraChargeRow } from "./types";

export interface QuotationInputPatch {
  extraCharges?: ExtraChargeRow[];
  discount?: number;
  discountType?: DiscountType;
  taxHundredths?: number;
}

const KEYS = ["extraCharges", "discount", "discountType", "taxPercent"];

export type PatchParse = { ok: true; patch: QuotationInputPatch } | { ok: false; error: string };

/** Shape and range validation that needs no stored state. `checkDiscount` then fits the discount to the subtotal. */
export function parseQuotationPatch(body: unknown): PatchParse {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "Body must be a JSON object" };
  const b = body as Record<string, unknown>;
  const unknownKey = Object.keys(b).find((k) => !KEYS.includes(k));
  if (unknownKey) return { ok: false, error: `Unknown field: ${unknownKey}` };
  if (Object.keys(b).length === 0) return { ok: false, error: "Nothing to update" };

  const patch: QuotationInputPatch = {};

  if (b.extraCharges !== undefined) {
    if (!Array.isArray(b.extraCharges)) return { ok: false, error: "extraCharges must be an array" };
    // Drop fully empty added rows first (S40-D1)
    const rawRows = b.extraCharges.filter((r: unknown) => {
      if (typeof r !== "object" || r === null) return true;
      const rr = r as Record<string, unknown>;
      return !(rr.label === "" && rr.amount === "");
    });
    if (rawRows.length < 2) return { ok: false, error: "extraCharges must have at least two rows (Transport and Installation)" };
    if (rawRows.length > 22) return { ok: false, error: "extraCharges may have at most 22 rows" };

    // Validate the two fixed rows
    for (const [idx, label] of [0, 1].map((i) => [i, i === 0 ? "Transport" : "Installation"] as [number, string])) {
      const r = rawRows[idx];
      if (typeof r !== "object" || r === null) return { ok: false, error: `extraCharges[${idx}] must be an object` };
      const rr = r as Record<string, unknown>;
      if (rr.label !== label) return { ok: false, error: `extraCharges[${idx}].label must be "${label}"` };
      const c = parseMoneyToCents(rr.amount);
      if (c === null) return { ok: false, error: `extraCharges[${idx}].amount must be a non-negative amount with at most 2 decimal places` };
    }

    // Validate user rows (index 2+)
    for (let i = 2; i < rawRows.length; i++) {
      const r = rawRows[i];
      if (typeof r !== "object" || r === null) return { ok: false, error: `extraCharges[${i}] must be an object` };
      const rr = r as Record<string, unknown>;
      if (typeof rr.label !== "string") return { ok: false, error: `extraCharges[${i}].label must be a string` };
      const lbl = rr.label.trim();
      if (lbl.length < 1 || lbl.length > 60) return { ok: false, error: `extraCharges[${i}].label must be 1 to 60 characters` };
      const c = parseMoneyToCents(rr.amount);
      if (c === null) return { ok: false, error: `extraCharges[${i}].amount must be a non-negative amount with at most 2 decimal places` };
    }

    // Build the validated list (amounts stored as 2-dp strings, Q-D5)
    const rows: ExtraChargeRow[] = rawRows.map((r: Record<string, unknown>, i: number) => {
      const c = parseMoneyToCents(r.amount)!;
      const lbl = i < 2 ? (r.label as string) : (r.label as string).trim();
      return { label: lbl, amount: centsToFixed(c) };
    });
    patch.extraCharges = rows;
  }

  if (b.taxPercent !== undefined) {
    const h = parsePercentToHundredths(b.taxPercent);
    if (h === null) return { ok: false, error: "taxPercent must be between 0 and 100 with at most 2 decimal places" };
    patch.taxHundredths = h;
  }
  if (b.discountType !== undefined) {
    if (b.discountType !== "PERCENT" && b.discountType !== "FIXED") return { ok: false, error: "discountType must be PERCENT or FIXED" };
    patch.discountType = b.discountType;
  }
  if (b.discount !== undefined) {
    const c = parseMoneyToCents(b.discount);
    if (c === null) return { ok: false, error: "discount must be a non-negative amount with at most 2 decimal places" };
    patch.discount = c;
  }
  return { ok: true, patch };
}

/**
 * The typed discount against its type and the current subtotal (Q-D33, S40-D12): when incomplete, skip the FIXED
 * cap check (the subtotal is not yet known). Returns an error message, or null when it fits.
 */
export function checkDiscount(type: DiscountType, discount: number, subtotal: number, incomplete = false): string | null {
  if (type === "PERCENT") return discount > 10000 ? "A percentage discount cannot exceed 100" : null;
  if (incomplete) return null; // S40-D12: a fixed discount above an unknown subtotal is stored as typed
  return discount > subtotal ? `The discount cannot exceed the subtotal (${centsToFixed(subtotal)})` : null;
}
