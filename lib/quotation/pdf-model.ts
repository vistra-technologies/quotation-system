/**
 * The text of the quotation PDF (Stage 38 Batch 4, S38-D5; updated Stage 40 Batch 1). PURE: builds every string
 * the PDF draws from the quotation view, so it is unit-tested without jsPDF. Never reads or prints the price range
 * (Q-D34): only `unitPrice` and `amount` of a line are used. Every string passes `stripLongDashes` (no U+2013 /
 * U+2014, Q-D25). Negative amounts use an ASCII hyphen (Helvetica WinAnsi, same as the Quick Estimate PDF).
 *
 * Stage 40 (Q-D41): `transport`/`otherCharges` removed; replaced by `extraCharges` (one row per entry).
 * The subtotal row is identified by `isSubtotal: true` (not by a hardcoded index), so `pdf.ts` bolds the right row
 * regardless of how many extra-cost rows there are.
 * Guard: `buildQuotationPdf` throws when `q.incomplete` (PDF refused while any line is unpriced, Q-D53).
 */
import { stripLongDashes } from "@/lib/quick-estimate/details-band";
import type { ConfigSnapshot } from "@/lib/config-snapshot";
import { formatDate, formatMoney, formatQuantity, percentLabel, sectionsOf, unitText, type QuotationDto } from "./present";

/** The translated words, filled by the caller (the page reads them from the `quotation` namespace). */
export interface QuotationPdfLabels {
  title: string;
  preparedFor: string;
  issued: (date: string) => string;
  validUntil: (date: string) => string;
  bandProject: string;
  bandParties: string;
  quotationNo: string;
  projectName: string;
  projectNo: string;
  location: string;
  preparedBy: string;
  company: string;
  endClient: string;
  /** The Main Contractor row key (Stage 42b B3, M5 option C). */
  mainContractor: string;
  /** Prefix of the tax line inside the Main Contractor block, e.g. "Tax No.". */
  taxNo: string;
  item: string;
  qty: string;
  rate: (currency: string) => string;
  amount: string;
  packOf: (size: string, unit: string) => string;
  packs: (count: string) => string;
  linesTotal: string;
  /** Section heading for Other-section lines (Batch 4). */
  otherSectionTitle: string;
  /** Used for each extra-cost row label (the label is from the data, not a translation). */
  subtotal: string;
  discount: (percent: string | null) => string;
  tax: (percent: string) => string;
  total: string;
  footerPage: (page: number, total: number) => string;
}

/** The main contractor copy held on the project (Q-D84), frozen into a version 2 snapshot header. */
export interface MainContractorBlock {
  name: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  taxNumber: string | null;
}

/**
 * The text of the Main Contractor row (M5 option C): one line per filled field in the fixed order name, contact, phone,
 * email, address (line 1, line 2, city, state joined by commas), tax ("Tax No. 123"). No labels; empty fields add no
 * line. Returns "" when nothing is filled, so the row is dropped by the band.
 */
export function mainContractorBlock(mc: MainContractorBlock | null | undefined, taxLabel: string): string {
  if (!mc) return "";
  const t = (v: string | null) => (v && v.trim() !== "" ? v.trim() : "");
  const address = [mc.addressLine1, mc.addressLine2, mc.city, mc.state].map(t).filter(Boolean).join(", ");
  const tax = t(mc.taxNumber);
  return [t(mc.name), t(mc.contactName), t(mc.phone), t(mc.email), address, tax ? `${taxLabel} ${tax}` : ""]
    .filter(Boolean)
    .map(clean)
    .join("\n");
}

export interface QuotationPdfContext {
  orgName: string;
  projectName: string;
  projectNumber: number;
  projectLocation: string | null;
  preparedBy: string | null;
  company: string | null;
  endClient: string | null;
  /** Absent on a version 1 copy: the row is simply not drawn. */
  mainContractor?: MainContractorBlock | null;
  snapshot: ConfigSnapshot | null;
}

export interface PdfRow {
  n: number;
  name: string;
  /** The code, plus ", pack of 6 m" for a pack item. */
  codeLine: string;
  qty: string;
  rate: string;
  amount: string;
}

/** A totals row; `isSubtotal: true` marks the row that `pdf.ts` renders in bold. */
export interface PdfTotalsRow {
  label: string;
  value: string;
  isSubtotal?: boolean;
}

export interface QuotationPdfInput {
  orgName: string;
  title: string;
  preparedFor: string;
  preparedForLabel: string;
  /** Right-aligned meta lines: the number (bold), Issued, Valid until. */
  metaLines: string[];
  band: Array<{ heading: string; rows: Array<{ key: string; value: string }> }>;
  head: { item: string; qty: string; rate: string; amount: string };
  sections: Array<{ title: string; rows: PdfRow[] }>;
  totals: PdfTotalsRow[];
  /** Index of the subtotal row in `totals` (pre-computed by the model for `pdf.ts`). */
  subtotalIndex: number;
  /** The number drawn at the left of every page footer; the right side is `footerPage(page, total)`. */
  footerNumber: string;
  footerPage: (page: number, total: number) => string;
  filename: string;
}

const clean = stripLongDashes;

/** The slice of the quotation the PDF reads: a live `QuotationDto` and a frozen history copy both satisfy it (Stage 41). */
export type PdfQuotation = Pick<
  QuotationDto,
  "number" | "currency" | "lines" | "extraCharges" | "discountType" | "discount" | "taxPercent" | "totals" | "createdAt" | "validUntil"
>;

export function buildQuotationPdf(q: PdfQuotation, ctx: QuotationPdfContext, labels: QuotationPdfLabels): QuotationPdfInput {
  if (q.totals.incomplete) throw new Error("Cannot generate PDF while quotation has unpriced lines.");

  let n = 0;
  // Filter out Other-section lines before sectionsOf (they appear in a separate section below)
  const materialLines = q.lines.filter((l) => l.source !== "OTHER");
  const otherLines = q.lines.filter((l) => l.source === "OTHER");

  function buildPdfRow(line: (typeof q.lines)[number]): PdfRow {
    n += 1;
    const pack = line.perUnitQuantity > 1;
    const qty = pack ? labels.packs(formatQuantity(line.quantity)) : `${formatQuantity(line.quantity)} ${unitText(line.unit, line.quantity)}`;
    const packNote = pack ? `, ${labels.packOf(formatQuantity(line.perUnitQuantity), unitText(line.unit, line.perUnitQuantity))}` : "";
    // FREE lines have code = ""; INVENTORY Other lines show code (same ${line.code}${packNote} formula)
    return {
      n, name: clean(line.name), codeLine: clean(`${line.code}${packNote}`), qty: clean(qty),
      rate: formatMoney(line.unitPrice ?? "0.00"), amount: formatMoney(line.amount ?? "0.00"),
    };
  }

  const sections = sectionsOf(materialLines, ctx.snapshot).map((sec) => ({
    title: clean(sec.title),
    rows: sec.lines.map(buildPdfRow),
  }));

  // Append Other section at the end when there are Other-section lines
  if (otherLines.length > 0) {
    sections.push({
      title: clean(labels.otherSectionTitle),
      rows: otherLines.map(buildPdfRow),
    });
  }

  const rowsOf = (pairs: Array<[string, string | null | undefined]>) =>
    pairs.filter(([, v]) => v && v.trim() !== "").map(([key, v]) => ({ key: clean(key), value: clean((v as string).trim()) }));
  const number = q.number;
  const band = [
    {
      heading: labels.bandProject,
      rows: rowsOf([
        [labels.quotationNo, number],
        [labels.projectName, ctx.projectName],
        [labels.projectNo, `#${ctx.projectNumber}`],
        [labels.location, ctx.projectLocation],
        [labels.preparedBy, ctx.preparedBy],
      ]),
    },
    { heading: labels.bandParties, rows: rowsOf([
      [labels.company, ctx.company],
      [labels.endClient, ctx.endClient],
      [labels.mainContractor, mainContractorBlock(ctx.mainContractor, labels.taxNo)],
    ]) },
  ].filter((c) => c.rows.length > 0);

  const t = q.totals;
  const cur = q.currency;
  const discountPercent = q.discountType === "PERCENT" ? percentLabel(q.discount) : null;

  // Build totals rows: linesTotal, one row per extraCharge, subtotal (marked), discount, tax, total
  const extraRows: PdfTotalsRow[] = (q.extraCharges ?? []).map((row) => ({
    label: clean(row.label),
    value: clean(`+ ${formatMoney(row.amount)}`),
  }));
  const subtotalIndex = 1 + extraRows.length; // linesTotal row is at index 0
  const totals: PdfTotalsRow[] = [
    { label: clean(labels.linesTotal), value: clean(formatMoney(t.linesTotal ?? "0.00")) },
    ...extraRows,
    { label: clean(labels.subtotal), value: clean(formatMoney(t.subtotal ?? "0.00")), isSubtotal: true },
    { label: clean(labels.discount(discountPercent)), value: clean(`- ${formatMoney(t.discountAmount ?? "0.00")}`) },
    { label: clean(labels.tax(percentLabel(q.taxPercent))), value: clean(`+ ${formatMoney(t.taxAmount ?? "0.00")}`) },
    { label: clean(labels.total), value: clean(`${cur} ${formatMoney(t.grandTotal ?? "0.00")}`) },
  ];

  return {
    orgName: clean(ctx.orgName),
    title: clean(labels.title),
    preparedFor: clean(ctx.company ?? ctx.endClient ?? ""),
    preparedForLabel: clean(labels.preparedFor),
    metaLines: [number, labels.issued(formatDate(q.createdAt)), labels.validUntil(formatDate(q.validUntil))].map(clean),
    band,
    head: { item: clean(labels.item), qty: clean(labels.qty), rate: clean(labels.rate(cur)), amount: clean(labels.amount) },
    sections,
    totals,
    subtotalIndex,
    footerNumber: number,
    footerPage: labels.footerPage,
    filename: `quotation-${number}.pdf`,
  };
}
