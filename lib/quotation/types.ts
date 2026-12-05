/**
 * Quotation types (Stage 38, S38-4; updated Stage 40 Batch 1). PURE: no Prisma, no lib/data imports.
 * Money inside `QuotationLine` is a 2 dp decimal string (Q-D5); the math runs on integer cents (lib/money.ts).
 * Stage 40: `defaultPrice`, `minPrice`, `allowAbove`, `unitPrice`, `amount` are nullable (a line with no Inventory
 * price has them all null, Q-D49). `key` and `source` are optional (Batch 4 uses them for Other-section lines;
 * material lines set both in Batch 1 — Q-D53/S40-D6).
 */

/** One stored quotation line: a frozen copy of the price range (Q-D13), edits are checked against it. */
export interface QuotationLine {
  code: string;
  name: string;
  /** ComponentType.code(s) whose formula produced the line (material list `slot`). */
  slot: string | string[];
  unit: string;
  /** Pack size of the item (material list `perUnitQuantity`), frozen with the line (the PDF prints it). */
  perUnitQuantity: number;
  /** The material-list quantity as is (Q-D16). */
  quantity: number;
  /** Max price at the time the line was priced (2 dp). Null for a line with no Inventory price (Q-D49). */
  defaultPrice: string | null;
  /** Lowest allowed unit price (2 dp). Null for a line with no Inventory price. */
  minPrice: string | null;
  /** "No upper limit": the unit price may go above defaultPrice. Null for a line with no Inventory price. */
  allowAbove: boolean | null;
  /** Current unit price (2 dp). Null while the line is unpriced (Q-D49). */
  unitPrice: string | null;
  /** quantity x unitPrice, half-up to 2 dp. Null while the line is unpriced. */
  amount: string | null;
  /** Stable key: the material-list code for material lines; the Summary row id for Other-section lines (S40-D6). */
  key?: string;
  /** Line source: "MATERIAL" for material lines, "OTHER" for Other-section lines (S40-D6). */
  source?: "MATERIAL" | "OTHER";
  /**
   * Other lines only (Stage 41, S41-3): the quantity as typed on the Summary row, kept next to the converted selling
   * `quantity` so the items-changed content comparison can compare like with like. Absent on lines written before
   * Stage 41 (the Stage 40 timestamp rule is then the fallback until the next Refresh).
   */
  sourceQuantity?: number;
}

/** The Inventory price row for one code in one currency, in integer cents. */
export interface PriceInfo {
  price: number;
  minPrice: number;
  allowAbove: boolean;
}

/** The material-list fields a quotation line is built from. */
export interface MaterialLineInput {
  code: string;
  name: string;
  slot: string | string[];
  unit: string;
  perUnitQuantity: number;
  quantity: number;
}

/** An extra cost row in the totals (Q-D41, S40-D1). Amount is a 2-dp decimal string (Q-D5). */
export interface ExtraChargeRow {
  label: string;
  amount: string;
}

export type DiscountType = "PERCENT" | "FIXED";

export type QuotationStatus = "DRAFT" | "EXPIRED" | "ORDERED";
