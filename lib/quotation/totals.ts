/**
 * The totals chain (Stage 38 Q-D12, S38-7; updated Stage 40 Batch 1). All in integer cents. PURE.
 *   lines total + Σ extraCharges amounts = Subtotal
 *   Subtotal - Discount (percent of the subtotal, or a fixed amount capped at the subtotal)
 *   + Tax % on the discounted amount = Grand total
 * Percent values are hundredths of a percent (18.50 % = 1850). A stored fixed discount above the subtotal is
 * capped here, the stored input is kept (S38-7).
 *
 * Stage 40 (S40-D11, Q-D55): when any line is null-priced, `incomplete` is true; all numeric totals (linesTotal,
 * subtotal, discount, tax, grandTotal) are null. extraCharges amounts still sum. Discount/tax inputs are stored
 * but not applied while incomplete.
 */
import { decimalToCents, percentOfCents } from "@/lib/money";
import { lineCents, isNullPriced } from "./lines";
import type { DiscountType, ExtraChargeRow, QuotationLine } from "./types";

export interface TotalsInput {
  lines: ReadonlyArray<Pick<QuotationLine, "amount" | "unitPrice">>;
  extraCharges: ReadonlyArray<ExtraChargeRow>;
  discountType: DiscountType;
  /** Hundredths of a percent for PERCENT, cents for FIXED. */
  discount: number;
  /** Hundredths of a percent. */
  taxHundredths: number;
}

export interface Totals {
  linesTotal: number | null; // null while incomplete
  subtotal: number | null;
  discountAmount: number | null;
  discountedAmount: number | null;
  taxAmount: number | null;
  grandTotal: number | null;
  incomplete: boolean;
  unpricedCount: number;
}

export function discountAmountOf(type: DiscountType, discount: number, subtotal: number): number {
  return type === "PERCENT" ? percentOfCents(subtotal, discount) : Math.min(discount, subtotal);
}

/** Sum of line amounts (skipping null-amount lines). Used for discount-cap checks (S40-D12). */
export function linesTotalOf(lines: ReadonlyArray<Pick<QuotationLine, "amount">>): number {
  return lines.reduce((sum, l) => sum + (l.amount !== null ? lineCents(l.amount) : 0), 0);
}

export function computeTotals(input: TotalsInput): Totals {
  const unpricedCount = input.lines.filter((l) => isNullPriced(l)).length;
  const incomplete = unpricedCount > 0;

  if (incomplete) {
    // While any line is unpriced: all numeric totals are null; discount/tax inputs kept but not applied (S40-D11)
    return { linesTotal: null, subtotal: null, discountAmount: null, discountedAmount: null, taxAmount: null, grandTotal: null, incomplete, unpricedCount };
  }

  const extraChargesTotal = input.extraCharges.reduce((sum, row) => {
    const c = decimalToCents(row.amount);
    return sum + (c ?? 0);
  }, 0);

  const linesTotal = linesTotalOf(input.lines);
  const subtotal = linesTotal + extraChargesTotal;
  const discountAmount = discountAmountOf(input.discountType, input.discount, subtotal);
  const discountedAmount = subtotal - discountAmount;
  const taxAmount = percentOfCents(discountedAmount, input.taxHundredths);
  return {
    linesTotal,
    subtotal,
    discountAmount,
    discountedAmount,
    taxAmount,
    grandTotal: discountedAmount + taxAmount,
    incomplete: false,
    unpricedCount: 0,
  };
}
