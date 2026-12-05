/**
 * Quotation page presentation helpers (Stage 38 Batch 4; updated Stage 40 Batch 1). PURE and client-safe: no
 * Prisma, no React.
 * Money stays integer cents or a 2 dp string; nothing here does float math on money (lib/money.ts).
 *
 * Stage 40 (Q-D41): `ChargesForm` replaces `transport`/`otherCharges` with `extraCharges`.
 */
import { centsToFixed, decimalToCents, parseMoneyToCents } from "@/lib/money";
import { unitForQuantity, unitSymbol } from "@/lib/units";
import { rebuildDoorKpis, SHARED_MATERIALS_TITLE } from "@/lib/summary/view";
import type { Summary } from "@/lib/summary/types";
import type { ConfigSnapshot } from "@/lib/config-snapshot";
import type { QuotationLineView, QuotationView, ViewTotals } from "./view";
import type { DiscountType, ExtraChargeRow } from "./types";
import { checkLinePrice } from "./line-edit";

/** The quotation as the page receives it over JSON (the view's `Date` fields are ISO strings). */
export type QuotationDto = Omit<QuotationView, "pricedAt" | "quantitiesAt" | "validUntil" | "discountAppliedAt" | "createdAt"> & {
  pricedAt: string;
  quantitiesAt: string;
  validUntil: string;
  discountAppliedAt: string | null;
  createdAt: string;
};

/** "2650" and "2650.5" and "2650.00" all become "2,650.00" (2 dp, thousands separators, no float). */
export function formatMoney(value: string | null): string {
  if (value === null) return "";
  const cents = decimalToCents(value);
  if (cents === null) return value;
  const [whole, frac] = centsToFixed(cents).split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
}

/** Integer cents as "2,650.00". */
export function formatCents(cents: number): string {
  return formatMoney(centsToFixed(cents));
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "20 Nov 2026" in UTC, so the server render and the browser agree. */
export function formatDate(iso: string | Date): string {
  return DATE.format(typeof iso === "string" ? new Date(iso) : iso);
}

/** "2 Dec 2026, 10:15 am" for an export time. The reader's own time zone unless one is given (tests pass UTC). */
export function formatDateTime(iso: string | Date, timeZone?: string): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const f = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, ...(timeZone ? { timeZone } : {}) });
  return f.format(d).replace(/\s?(am|pm)/i, (_m, ap: string) => ` ${ap.toLowerCase()}`);
}

/** A quantity as stored (up to 3 dp), thousands separators, trailing zeros dropped. */
export function formatQuantity(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

/** "pc" / "pcs" for pieces, otherwise the unit symbol (plural for sets and rolls above 1). */
export function unitText(unit: string, quantity: number): string {
  if (unit === "pieces") return quantity === 1 ? "pc" : "pcs";
  return unitForQuantity(unit, quantity);
}

/** Q-D16: a pack item reads "14 packs of 6 m" (the muted tail is the second part); others "86.42 m²". */
export function quantityParts(line: Pick<QuotationLineView, "quantity" | "perUnitQuantity" | "unit">): { main: string; muted: string } {
  if (line.perUnitQuantity > 1) {
    return {
      main: `${formatQuantity(line.quantity)} ${line.quantity === 1 ? "pack" : "packs"}`,
      muted: `of ${formatQuantity(line.perUnitQuantity)} ${unitText(line.unit, line.perUnitQuantity)}`,
    };
  }
  return { main: formatQuantity(line.quantity), muted: unitText(line.unit, line.quantity) };
}

/** The unit a unit price is for: "pack" for a pack item, else the unit symbol ("m", "pc", "m²"). */
export function priceUnit(line: Pick<QuotationLineView, "perUnitQuantity" | "unit">): string {
  return line.perUnitQuantity > 1 ? "pack" : unitSymbol(line.unit);
}

export interface LineSection<L> {
  /** The ComponentType.code of the slot, or "shared" for a line with several slots. */
  code: string;
  title: string;
  lines: L[];
}

/**
 * S38-D8: sections come from the data (`slot`), never from hard-coded codes. Titles and order follow the project's
 * frozen config snapshot; a slot the snapshot lacks is appended in first-seen order titled with its code; lines with
 * several slots go to "Shared materials", last. Same rules as `buildMaterialSections` (lib/summary/view.ts).
 */
export function sectionsOf<L extends { slot: string | string[]; source?: string }>(lines: ReadonlyArray<L>, snapshot: ConfigSnapshot | null, otherTitle = "Other"): LineSection<L>[] {
  const types = snapshot?.componentTypes ?? [];
  const order = new Map<string, number>();
  types.forEach((ct, i) => order.set(ct.code, i));
  const bySlot = new Map<string, LineSection<L>>();
  const seen: string[] = [];
  const shared: LineSection<L> = { code: "shared", title: SHARED_MATERIALS_TITLE, lines: [] };
  // Stage 40 (S40-D6): Other-section lines group by `source`, never by slot, and come last.
  const other: LineSection<L> = { code: "other", title: otherTitle, lines: [] };
  for (const line of lines) {
    if (line.source === "OTHER") {
      other.lines.push(line);
      continue;
    }
    if (Array.isArray(line.slot)) {
      shared.lines.push(line);
      continue;
    }
    let sec = bySlot.get(line.slot);
    if (!sec) {
      sec = { code: line.slot, title: types.find((ct) => ct.code === line.slot)?.name ?? line.slot, lines: [] };
      bySlot.set(line.slot, sec);
      seen.push(line.slot);
    }
    sec.lines.push(line);
  }
  const known = seen.filter((c) => order.has(c)).sort((a, b) => order.get(a)! - order.get(b)!);
  const unknown = seen.filter((c) => !order.has(c));
  const out = [...known, ...unknown].map((c) => bySlot.get(c)!);
  if (shared.lines.length > 0) out.push(shared);
  if (other.lines.length > 0) out.push(other);
  return out;
}

/** The key a line is addressed by in PATCH .../quotation/lines: the Summary row id for Other lines, else the code (S40-D6). */
export function lineKey(line: Pick<QuotationLineView, "code" | "key">): string {
  return line.key ?? line.code;
}

/** The sum of the lines' stored amounts (skipping null-amount lines), in cents. */
export function sectionTotalCents(lines: ReadonlyArray<Pick<QuotationLineView, "amount">>): number {
  return lines.reduce((sum, l) => sum + (l.amount !== null ? (parseMoneyToCents(l.amount) ?? 0) : 0), 0);
}

/** Returns true if any line in the section is unpriced (unitPrice === null). */
export function sectionHasUnpriced(lines: ReadonlyArray<Pick<QuotationLineView, "unitPrice">>): boolean {
  return lines.some((l) => l.unitPrice === null);
}

/** Lines whose unit price differs from the stored default (staff payloads only; an external payload has none). */
export function editedLineCount(lines: ReadonlyArray<Pick<QuotationLineView, "unitPrice" | "defaultPrice">>): number {
  return lines.filter((l) => l.defaultPrice !== undefined && l.defaultPrice !== null && l.unitPrice !== l.defaultPrice).length;
}

export interface Kpis {
  glassM2: number;
  glassTypes: number;
  doors: number;
  doorTypes: number;
}

/** Q-D1: unpriced KPI figures from the project's calculation summary. */
export function kpisOf(summary: Summary): Kpis {
  const glass = summary.kpis.sqmByGlassType;
  const doors = rebuildDoorKpis(summary);
  return {
    glassM2: glass.reduce((s, g) => s + g.areaM2, 0),
    glassTypes: glass.length,
    doors: doors.reduce((s, d) => s + d.quantity, 0),
    doorTypes: new Set(doors.map((d) => d.doorType ?? "")).size,
  };
}

/** "1,234.50" typed with separators is read as 1234.50. */
const norm = (v: string): string => v.replace(/,/g, "").trim();
const pm = (v: string): number | null => parseMoneyToCents(norm(v));

/** The typed charges as the form holds them (strings). Stage 40: `extraCharges` replaces transport/otherCharges. */
export interface ChargesForm {
  extraCharges: ExtraChargeRow[];
  discountType: DiscountType;
  discount: string;
  taxPercent: string;
}

export function chargesFormOf(q: Pick<QuotationDto, "extraCharges" | "discountType" | "discount" | "taxPercent">): ChargesForm {
  return { extraCharges: q.extraCharges ?? [], discountType: q.discountType, discount: q.discount, taxPercent: q.taxPercent };
}

/**
 * Q-D33 client precheck mirroring the server: a typed FIXED discount above the subtotal (lines total + Σ
 * extraCharges amounts) is refused. Returns the largest allowed amount as "1,234.00" when refused, else null.
 * Unparseable fields return null here: the Save button's own validity check reports them.
 * While any line is unpriced (incomplete), skip the FIXED cap check (S40-D12).
 */
export function discountCapExceeded(linesTotalCents: number, form: ChargesForm, incomplete: boolean): string | null {
  if (incomplete) return null; // S40-D12: cap unknown while incomplete
  if (form.discountType !== "FIXED") return null;
  const extraTotal = form.extraCharges.reduce((s, r) => s + (pm(r.amount) ?? 0), 0);
  const discount = pm(form.discount);
  if (discount === null) return null;
  const subtotal = linesTotalCents + extraTotal;
  return discount > subtotal ? formatCents(subtotal) : null;
}

/** Whether every typed field parses (money to 2 dp; discount and tax percents 0 to 100). Save is disabled otherwise. */
export function chargesFormValid(form: ChargesForm): boolean {
  for (let i = 0; i < form.extraCharges.length; i++) {
    const row = form.extraCharges[i];
    if (pm(row.amount) === null) return false;
    // User rows (index >= 2) must have a non-blank label (server enforces 1-60 chars)
    if (i >= 2 && row.label.trim().length < 1) return false;
  }
  const discount = pm(form.discount);
  const tax = pm(form.taxPercent);
  if (discount === null || tax === null || tax > 10000) return false;
  return form.discountType === "PERCENT" ? discount <= 10000 : true;
}

/** The PATCH body for the fields that changed (the server takes any subset, at least one); null when nothing changed. */
export function chargesPatch(q: ChargesForm, next: ChargesForm): Partial<{ extraCharges: ExtraChargeRow[]; discountType: DiscountType; discount: string; taxPercent: string }> | null {
  const patch: Partial<{ extraCharges: ExtraChargeRow[]; discountType: DiscountType; discount: string; taxPercent: string }> = {};

  // Compare extraCharges (whole list); normalize amounts before comparing (stored may lack commas, form may have them)
  const normCharges = (rows: ExtraChargeRow[]) => JSON.stringify(rows.map((r) => ({ label: r.label, amount: norm(r.amount) })));
  const qJson = normCharges(q.extraCharges);
  const nJson = normCharges(next.extraCharges);
  if (qJson !== nJson) patch.extraCharges = next.extraCharges.map((r) => ({ label: r.label, amount: norm(r.amount) }));

  if (next.discountType !== q.discountType || pm(next.discount) !== pm(q.discount)) {
    patch.discountType = next.discountType;
    patch.discount = norm(next.discount);
  }
  if (pm(next.taxPercent) !== pm(q.taxPercent)) patch.taxPercent = norm(next.taxPercent);
  return Object.keys(patch).length > 0 ? patch : null;
}

/** "5" for "5.00", "18.5" for "18.50": how a percent reads in a label. */
export function percentLabel(fixed: string): string {
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

/** A line's range fields as a staff payload carries them (an external payload has none: such a line is not editable). */
export type EditableLine = QuotationLineView & { defaultPrice: string | null; minPrice: string | null; allowAbove: boolean | null };

export function isEditableLine(line: QuotationLineView): line is EditableLine {
  return "defaultPrice" in line && "minPrice" in line && "allowAbove" in line;
}

/** Edited = the unit price differs from the stored default (staff payloads only; Q-D54: false when defaultPrice null). */
export function isEditedLine(line: QuotationLineView): boolean {
  return line.defaultPrice !== undefined && line.defaultPrice !== null && line.unitPrice !== line.defaultPrice;
}

/**
 * The typed popover price (separators allowed) against the line's stored range, mirroring the server check:
 * `invalid` (not an amount with at most 2 dp), `range` (outside the stored range), or null when it fits.
 * `cents` is the parsed value when valid. A blank draft is not a problem (the popover shows its hint) but has
 * `cents` null, so callers keep Save disabled. The API stays the authority.
 */
export function linePriceProblem(line: EditableLine, draft: string): { problem: "invalid" | "range" | null; cents: number | null } {
  if (draft.trim() === "") return { problem: null, cents: null };
  const cents = pm(draft);
  if (cents === null) return { problem: "invalid", cents: null };
  return { problem: checkLinePrice(line, cents) === null ? null : "range", cents };
}

/** Format a nullable totals value: "Not priced" placeholder when null, else the formatted amount. */
export function formatTotalOrNotPriced(value: string | null, t: string): string {
  return value !== null ? formatMoney(value) : t;
}

/** Re-export for callers that consume ViewTotals (not the full QuotationView). */
export type { ViewTotals };
