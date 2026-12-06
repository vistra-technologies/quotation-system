/**
 * Quotation history copy (Stage 41 Batch 3, Q-D76, S41-4, S41-5, D8). PURE and client-safe: no Prisma, no node:crypto
 * (the hash lives in lib/data/quotation-snapshots.ts), so the browser can read a body and hand it to the PDF builder.
 *
 * A body freezes everything the PDF draws (the header fields, the lines as the PDF prints them with NO price range,
 * Q-D34, the totals, the section order) plus the Glass and Doors KPI tile figures (Q-D78), so the saved view reads
 * nothing live. It carries a `formatVersion`; a reader accepts every version ever written (`readSnapshotBody`).
 * Dates are ISO strings. There is no export time and no exporter in the body: those are columns, so they never
 * change the content hash (S41-5).
 */
import type { ConfigSnapshot } from "@/lib/config-snapshot";
import { kpisOf, type Kpis } from "./present";
import type { MainContractorBlock, PdfQuotation, QuotationPdfContext } from "./pdf-model";
import type { QuotationView } from "./view";
import type { Summary } from "@/lib/summary/types";

/** 1: Stage 41. 2: Stage 42b B3 adds `header.mainContractor` (the project copy at export time). */
export const SNAPSHOT_FORMAT_VERSION = 2;

/** The header fields of the PDF band (D8): later project edits never change a saved copy. */
export interface SnapshotHeader {
  orgName: string;
  projectName: string;
  projectNumber: number;
  projectLocation: string | null;
  preparedBy: string | null;
  company: string | null;
  endClient: string | null;
  /** Version 2 and later (always present then); absent on a version 1 copy, which renders without the row. */
  mainContractor?: MainContractorBlock | null;
}

export interface SnapshotBody {
  formatVersion: number;
  header: SnapshotHeader;
  quotation: PdfQuotation;
  /** The frozen section order and titles (code + name of the project's config snapshot component types). */
  componentTypes: Array<{ code: string; name: string }>;
  /** Glass and Doors tile figures from the calculation at export time; null when there was no finished calculation. */
  kpis: Kpis | null;
}

export class SnapshotFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotFormatError";
  }
}

/** The fields of a line the PDF and the saved view read. An explicit pick: never the price range, never `sourceQuantity`. */
function frozenLine(l: QuotationView["lines"][number]): PdfQuotation["lines"][number] {
  return {
    code: l.code,
    name: l.name,
    slot: l.slot,
    unit: l.unit,
    perUnitQuantity: l.perUnitQuantity,
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    amount: l.amount,
    ...(l.key !== undefined ? { key: l.key } : {}),
    ...(l.source !== undefined ? { source: l.source } : {}),
  };
}

export interface BuildBodyInput {
  /** The quotation view built with `showRange: false`. */
  view: QuotationView;
  header: SnapshotHeader;
  configSnapshot: ConfigSnapshot | null;
  /** The project's calculation summary when it finished OK, else null. */
  calcSummary: Summary | null;
}

/** The current-format body from server-side inputs (S41-5: nothing here comes from the client). */
export function buildSnapshotBody(input: BuildBodyInput): SnapshotBody {
  const { view } = input;
  return {
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    header: input.header,
    quotation: {
      number: view.number,
      currency: view.currency,
      lines: view.lines.map(frozenLine),
      extraCharges: view.extraCharges.map((r) => ({ label: r.label, amount: r.amount })),
      discountType: view.discountType,
      discount: view.discount,
      taxPercent: view.taxPercent,
      totals: view.totals,
      createdAt: view.createdAt.toISOString(),
      validUntil: view.validUntil.toISOString(),
    },
    componentTypes: (input.configSnapshot?.componentTypes ?? []).map((c) => ({ code: c.code, name: c.name })),
    kpis: input.calcSummary ? kpisOf(input.calcSummary) : null,
  };
}

/** Deterministic JSON: object keys sorted, `undefined` members dropped. The input of the content hash. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The read path: accepts a stored body of any `formatVersion` this code knows and returns the current shape. Version 1
 * 1 (no `header.mainContractor`) and 2 are accepted unchanged; a key a later writer made optional is defaulted here. An unknown (newer) version, or a
 * body that is not an object of the expected shape, throws `SnapshotFormatError` (the caller shows an error, not a crash).
 */
export function readSnapshotBody(raw: unknown): SnapshotBody {
  if (!isObj(raw)) throw new SnapshotFormatError("Snapshot body is not an object");
  const v = raw.formatVersion;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new SnapshotFormatError("Snapshot body has no formatVersion");
  if (v > SNAPSHOT_FORMAT_VERSION) throw new SnapshotFormatError(`Snapshot formatVersion ${v} is newer than this code understands`);
  if (!isObj(raw.header) || !isObj(raw.quotation) || !Array.isArray((raw.quotation as Record<string, unknown>).lines)) {
    throw new SnapshotFormatError("Snapshot body is missing its header or quotation");
  }
  return {
    formatVersion: v,
    header: raw.header as unknown as SnapshotHeader,
    quotation: raw.quotation as unknown as PdfQuotation,
    componentTypes: Array.isArray(raw.componentTypes) ? (raw.componentTypes as SnapshotBody["componentTypes"]) : [],
    kpis: isObj(raw.kpis) ? (raw.kpis as unknown as Kpis) : null,
  };
}

/** What `buildQuotationPdf(q, ctx, labels)` takes, from a (read) body: the PDF is rebuilt from frozen data only (D9). */
export function snapshotPdfArgs(body: SnapshotBody): { q: PdfQuotation; ctx: QuotationPdfContext } {
  const h = body.header;
  return {
    q: body.quotation,
    ctx: {
      orgName: h.orgName,
      projectName: h.projectName,
      projectNumber: h.projectNumber,
      projectLocation: h.projectLocation,
      preparedBy: h.preparedBy,
      company: h.company,
      endClient: h.endClient,
      mainContractor: h.mainContractor ?? null,
      // sectionsOf reads only `componentTypes[].code` and `.name`; the rest of a live snapshot is not needed for a frozen copy.
      snapshot: {
        takenAt: "",
        componentTypes: body.componentTypes.map((c) => ({
          id: c.code, code: c.code, name: c.name, active: true, fieldsSchema: null, fieldOptionsConfig: null,
        })),
      },
    },
  };
}
