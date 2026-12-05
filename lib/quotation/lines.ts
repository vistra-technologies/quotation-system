/**
 * Building and re-pricing quotation lines (Stage 38 Q-D6, Q-D15, S38-4; updated Stage 40 Batch 1). PURE.
 * Stage 40 (Q-D49): unpriced lines are ALLOWED. Create and Refresh always return { ok: true }; a code with no
 * ItemPrice gets a null-priced line. The Summary calculation GET path uses `findMissingPrices` directly from
 * `lib/missing-prices`.
 */
import { centsToFixed, decimalToCents, lineAmountCents, quantityToMilli } from "@/lib/money";
import type { MaterialLineInput, PriceInfo, QuotationLine } from "./types";

/** quantity x unit price in cents (half-up). Throws on a quantity that cannot be a number of units. */
export function amountCents(quantity: number, unitCents: number): number {
  const milli = quantityToMilli(quantity);
  if (milli === null) throw new RangeError(`Invalid quantity ${quantity}`);
  return lineAmountCents(milli, unitCents);
}

/** A stored 2 dp string to cents (throws on a corrupt value: lines are written by this module only). */
export function lineCents(value: string): number {
  const c = decimalToCents(value);
  if (c === null) throw new RangeError(`Invalid stored amount ${value}`);
  return c;
}

/** True when a line has no price (Q-D49). */
export function isNullPriced(line: Pick<QuotationLine, "unitPrice">): boolean {
  return line.unitPrice === null;
}

export function withPrice(
  src: MaterialLineInput,
  defaultCents: number,
  minCents: number,
  allowAbove: boolean,
  unitCents: number,
): QuotationLine {
  return {
    code: src.code,
    name: src.name,
    slot: src.slot,
    unit: src.unit,
    perUnitQuantity: src.perUnitQuantity,
    quantity: src.quantity,
    defaultPrice: centsToFixed(defaultCents),
    minPrice: centsToFixed(minCents),
    allowAbove,
    unitPrice: centsToFixed(unitCents),
    amount: centsToFixed(amountCents(src.quantity, unitCents)),
    key: src.code,
    source: "MATERIAL",
  };
}

/** A null-priced line: no Inventory price available for this code (Q-D49). */
export function withNullPrice(src: MaterialLineInput): QuotationLine {
  return {
    code: src.code,
    name: src.name,
    slot: src.slot,
    unit: src.unit,
    perUnitQuantity: src.perUnitQuantity,
    quantity: src.quantity,
    defaultPrice: null,
    minPrice: null,
    allowAbove: null,
    unitPrice: null,
    amount: null,
    key: src.code,
    source: "MATERIAL",
  };
}

/** A line at the Inventory price: unit price = max = default (Q-D13). */
function atCurrentPrice(src: MaterialLineInput, p: PriceInfo): QuotationLine {
  return withPrice(src, p.price, p.minPrice, p.allowAbove, p.price);
}

/**
 * Create (Q-D49): every material-list line priced at the current Inventory max. Lines with no ItemPrice get a
 * null-priced line instead of blocking (Q-D6 relaxed). Always returns { ok: true }.
 */
export function buildLines(list: ReadonlyArray<MaterialLineInput>, prices: ReadonlyMap<string, PriceInfo>): { ok: true; lines: QuotationLine[] } {
  return {
    ok: true,
    lines: list.map((l) => {
      const p = prices.get(l.code);
      return p ? atCurrentPrice(l, p) : withNullPrice(l);
    }),
  };
}

/**
 * Refresh (Q-D10, Q-D15, Q-D49, S40-D7): quantities (and name, slot, unit) rebuilt from the list. Same currency:
 * an existing code keeps its stored price and range (edits survive); a kept null-priced line whose item now has a
 * price takes it; a new code without a price gets a null line. Currency changed: every line takes the current
 * Inventory values or is null-priced.
 * Always returns { ok: true } (Q-D49).
 */
export function refreshLines(
  list: ReadonlyArray<MaterialLineInput>,
  existing: ReadonlyArray<QuotationLine>,
  prices: ReadonlyMap<string, PriceInfo>,
  currencyChanged: boolean,
): { ok: true; lines: QuotationLine[] } {
  const kept = new Map<string, QuotationLine>();
  if (!currencyChanged) for (const l of existing) if (!kept.has(l.code)) kept.set(l.code, l);
  return {
    ok: true,
    lines: list.map((l) => {
      const k = kept.get(l.code);
      const p = prices.get(l.code);
      if (k) {
        // Kept line: check if we can upgrade a null-priced line to a priced one (S40-D7)
        if (k.unitPrice === null && p) {
          // Previously null, now has a price: take the new Inventory price
          return atCurrentPrice(l, p);
        }
        if (k.unitPrice === null) {
          // Still no price: stay null-priced
          return withNullPrice(l);
        }
        // Has a typed price: keep it and the range (edits survive)
        // If the kept line had no range but the item now has a price, take the new range (S40-D7)
        if (k.defaultPrice === null && p) {
          // Typed price but no stored range: take the new range from Inventory
          return withPrice(l, p.price, p.minPrice, p.allowAbove, lineCents(k.unitPrice));
        }
        // Typed price, no stored range, item still has no Inventory price: preserve null range with updated quantity.
        // withPrice(0,0,false) would write a fake 0.00 range, corrupting isLineEdited and the popover range check.
        if (k.defaultPrice === null) {
          const updatedAmount = centsToFixed(amountCents(l.quantity, lineCents(k.unitPrice)));
          return { ...withNullPrice(l), unitPrice: k.unitPrice, amount: updatedAmount };
        }
        // Fully normal kept line: keep price and range (the amount uses the new quantity from list)
        return withPrice(
          l,
          lineCents(k.defaultPrice),
          k.minPrice !== null ? lineCents(k.minPrice) : 0,
          k.allowAbove ?? false,
          lineCents(k.unitPrice),
        );
      }
      // New code
      return p ? atCurrentPrice(l, p) : withNullPrice(l);
    }),
  };
}

/**
 * Reset all prices (Q-D15, S40-D7): the STORED quantities re-priced at the current Inventory values; edits
 * discarded. Lines with no current ItemPrice (custom lines or Inventory lines still without a price) are LEFT
 * UNTOUCHED — their typed price (or null) carries through unchanged.
 * Always returns { ok: true } (Q-D49).
 */
export function repriceLines(existing: ReadonlyArray<QuotationLine>, prices: ReadonlyMap<string, PriceInfo>): { ok: true; lines: QuotationLine[] } {
  return {
    ok: true,
    lines: existing.map((l) => {
      const p = prices.get(l.code);
      // A line with a current ItemPrice: reset to the Inventory price (edits discarded).
      // Preserve key and source from the existing line so Other lines keep their row id and
      // section membership (CRITICAL: withPrice always writes key=code, source="MATERIAL").
      // Stage 41: an Other line also keeps `sourceQuantity` (withPrice builds a fresh object without it).
      if (p) {
        return {
          ...atCurrentPrice(l, p),
          key: l.key ?? l.code,
          source: l.source ?? "MATERIAL",
          ...(l.sourceQuantity !== undefined ? { sourceQuantity: l.sourceQuantity } : {}),
        };
      }
      // No current price: leave untouched (S40-D7: a typed price or null carries through)
      return l;
    }),
  };
}

/** "edited" = the unit price differs from the stored default (Q-D13, Q-D54); false when defaultPrice is null. */
export function isLineEdited(line: Pick<QuotationLine, "unitPrice" | "defaultPrice">): boolean {
  if (line.defaultPrice === null || line.unitPrice === null) return false;
  return lineCents(line.unitPrice) !== lineCents(line.defaultPrice);
}

export function anyLineEdited(lines: ReadonlyArray<Pick<QuotationLine, "unitPrice" | "defaultPrice">>): boolean {
  return lines.some(isLineEdited);
}

/**
 * Build a single line from a MaterialLineInput and an optional PriceInfo (Stage 40 Batch 4).
 * Exported for use by lib/extra-items.ts (Other-section lines).
 * Priced at the current Inventory price, or null-priced when p is undefined.
 */
export function buildLine(src: MaterialLineInput, p: PriceInfo | undefined): QuotationLine {
  return p ? atCurrentPrice(src, p) : withNullPrice(src);
}

/**
 * Carry-over logic for one line: matches the "kept line" branch from refreshLines (Stage 40 Batch 4).
 * Exported for use by lib/extra-items.ts (Other-section Refresh carry-over, S40-D7).
 *
 * - kept is undefined (new code): priced at current price or null-priced.
 * - kept.unitPrice === null + p exists: upgrade to the new price.
 * - kept.unitPrice === null + no p: stay null-priced (new quantity from src).
 * - kept has a typed price, no stored range, now has a price: take the new range (S40-D7).
 * - kept has a typed price, no stored range, still no price: preserve null range, keep price.
 * - normal kept line: keep price and range, use new quantity.
 */
export function carryOverLine(src: MaterialLineInput, kept: QuotationLine | undefined, p: PriceInfo | undefined): QuotationLine {
  if (!kept) return p ? atCurrentPrice(src, p) : withNullPrice(src);
  if (kept.unitPrice === null && p) return atCurrentPrice(src, p);
  if (kept.unitPrice === null) return withNullPrice(src);
  if (kept.defaultPrice === null && p) return withPrice(src, p.price, p.minPrice, p.allowAbove, lineCents(kept.unitPrice));
  if (kept.defaultPrice === null) {
    const updatedAmount = centsToFixed(amountCents(src.quantity, lineCents(kept.unitPrice)));
    return { ...withNullPrice(src), unitPrice: kept.unitPrice, amount: updatedAmount };
  }
  return withPrice(
    src,
    lineCents(kept.defaultPrice),
    kept.minPrice !== null ? lineCents(kept.minPrice) : 0,
    kept.allowAbove ?? false,
    lineCents(kept.unitPrice),
  );
}
