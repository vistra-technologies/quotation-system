/**
 * Stage 42a Batch 1: Inventory export and import (pure core).
 *
 * The file is `{ formatVersion, exportedAt, items[] }`, one entry per InventoryItem keyed by `code`, the component
 * type by its code, the part and the Matches rows by field key. No ids, no prices (S42a-1, S42a-3). The file is the
 * full state of each item it lists: an omitted optional key takes the create default (so an export file always
 * round trips to an empty diff).
 *
 * PURE: no Prisma, no React. `lib/data/inventory-io.ts` loads the org's items and component types and calls
 * `diffInventory`; preview returns the diff, apply recomputes it inside one transaction and compares `hashDiff`.
 * Only the small helpers `deepEqual` and `formatValue` of `lib/formula-set/diff.ts` are reused: its formula-set
 * diff itself works on formula ids and slot codes and does not apply here.
 */
import { createHash } from "node:crypto";
import { deepEqual, formatValue } from "@/lib/formula-set/diff";
import { isMeasurementUnit, MEASUREMENT_UNITS, packLabel, unitSymbol } from "@/lib/units";
import { readMatchRows, validateMatchAttributes, type MatchRows } from "@/lib/inventory-matches";
import type { FieldEntry } from "@/lib/types/field-entry";
import type { FieldOptionsConfig } from "@/lib/types/field-options-config";

export const FORMAT_VERSION = 1;
export const MAX_IMPORT_ITEMS = 2000;
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/;
const UNIT_CHOICES = MEASUREMENT_UNITS.map((u) => u.value).join(", ");

// ─── Types ────────────────────────────────────────────────────────────────────

/** An item as stored (Decimal already turned into a number by the loader). */
export interface CurrentItem {
  id: string;
  code: string;
  name: string;
  measurementUnit: string;
  perUnitQuantity: number;
  attributes: unknown;
  active: boolean;
  componentTypeId: string | null;
  soldInWholePacks: boolean;
  partKey: string | null;
}

/** One component type of the target org, with its live schema and org options (S37-6). */
export interface ImportTypeInfo {
  id: string;
  code: string;
  name: string;
  fields: FieldEntry[];
  fieldOptionsConfig: FieldOptionsConfig | null;
}

export interface OrgImportContext {
  types: ImportTypeInfo[];
}

export interface ExportItem {
  code: string;
  name: string;
  componentType: string | null;
  partKey: string | null;
  measurementUnit: string;
  perUnitQuantity: number;
  soldInWholePacks: boolean;
  active: boolean;
  attributes: MatchRows;
}

export interface ExportFile {
  formatVersion: number;
  exportedAt: string;
  items: ExportItem[];
}

export interface ParsedImportFile {
  formatVersion: number;
  exportedAt: string | null;
  items: unknown[];
}

export type ParseResult = { ok: true; file: ParsedImportFile } | { ok: false; error: string; code: string };

/** Error code of a structurally bad file (not JSON, wrong shape, unsupported version, too many items). */
export const IMPORT_BAD_FILE = "IMPORT_BAD_FILE";
/** Error code of a body over the 2 MB cap. */
export const IMPORT_TOO_LARGE = "IMPORT_TOO_LARGE";

/** The full state to write for a new item (every key set). */
export interface CreateWrite {
  code: string;
  name: string;
  componentTypeId: string | null;
  partKey: string | null;
  measurementUnit: string;
  perUnitQuantity: number;
  soldInWholePacks: boolean;
  active: boolean;
  attributes: MatchRows;
}

export type UpdatePatch = Partial<Omit<CreateWrite, "code">>;

export interface UpdateWrite {
  id: string;
  code: string;
  patch: UpdatePatch;
}

export interface ImportError {
  row: number;
  code: string;
  message: string;
}

export interface FieldChange {
  field: string;
  before: string;
  after: string;
  risky: boolean;
}

export interface AddedRow {
  row: number;
  code: string;
  name: string;
  componentTypeCode: string | null;
  part: string;
  unit: string;
  packSize: string;
}

export interface ChangedRow {
  row: number;
  code: string;
  name: string;
  risky: boolean;
  fields: FieldChange[];
}

export interface MissingRow {
  code: string;
  name: string;
  componentTypeCode: string | null;
}

export interface DiffResult {
  deactivateMissing: boolean;
  added: AddedRow[];
  changed: ChangedRow[];
  notInFile: MissingRow[];
  deactivated: MissingRow[];
  unchanged: number;
  errors: ImportError[];
  ignoredPriceFields: number;
  riskyCount: number;
  /** What apply writes. Ids come from the loaded rows only, never from the file. */
  writes: { creates: CreateWrite[]; updates: UpdateWrite[]; deactivate: Array<{ id: string; code: string }> };
}

// ─── Export ───────────────────────────────────────────────────────────────────

/** The export body: no prices, no ids, no org slug; items sorted by code. */
export function exportBody(items: CurrentItem[], types: ImportTypeInfo[], now: Date): ExportFile {
  const typeCode = new Map(types.map((t) => [t.id, t.code] as const));
  const out: ExportItem[] = items.map((it) => ({
    code: it.code,
    name: it.name,
    componentType: it.componentTypeId ? (typeCode.get(it.componentTypeId) ?? null) : null,
    partKey: it.partKey,
    measurementUnit: it.measurementUnit,
    perUnitQuantity: it.perUnitQuantity,
    soldInWholePacks: it.soldInWholePacks,
    active: it.active,
    attributes: readMatchRows(it.attributes),
  }));
  out.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return { formatVersion: FORMAT_VERSION, exportedAt: now.toISOString(), items: out };
}

// ─── Parse ────────────────────────────────────────────────────────────────────

/** Structural checks on the parsed file. Anything returned as `ok: false` is a 400. */
export function parseImportFile(input: unknown): ParseResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "The file must be a JSON object with formatVersion and items", code: IMPORT_BAD_FILE };
  }
  const o = input as Record<string, unknown>;
  if (o.formatVersion === undefined) return { ok: false, error: "The file has no formatVersion", code: IMPORT_BAD_FILE };
  if (o.formatVersion !== FORMAT_VERSION) {
    return { ok: false, error: `formatVersion ${formatValue(o.formatVersion)} is not supported (expected ${FORMAT_VERSION})`, code: IMPORT_BAD_FILE };
  }
  if (!Array.isArray(o.items)) return { ok: false, error: "items must be an array", code: IMPORT_BAD_FILE };
  if (o.items.length > MAX_IMPORT_ITEMS) {
    return { ok: false, error: `The file has ${o.items.length} items; the limit is ${MAX_IMPORT_ITEMS}`, code: IMPORT_BAD_FILE };
  }
  return {
    ok: true,
    file: {
      formatVersion: FORMAT_VERSION,
      exportedAt: typeof o.exportedAt === "string" ? o.exportedAt : null,
      items: o.items,
    },
  };
}

// ─── Row normalisation ────────────────────────────────────────────────────────

interface Incoming {
  code: string;
  name: string;
  componentTypeCode: string | null;
  partKey: string | null;
  measurementUnit: string;
  perUnitQuantity: number;
  soldInWholePacks: boolean;
  active: boolean;
  attributes: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasPriceKey(raw: Record<string, unknown>): boolean {
  return Object.keys(raw).some((k) => {
    const l = k.toLowerCase();
    return l.includes("price") || l === "currency";
  });
}

function parseQuantity(v: unknown): { value: number } | { error: string } {
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && PLAIN_DECIMAL.test(v.trim())) n = Number(v.trim());
  else return { error: `Pack size ${typeof v === "string" ? `"${v}"` : formatValue(v)} is not a number.` };
  if (!Number.isFinite(n)) return { error: `Pack size ${formatValue(v)} is not a number.` };
  if (n <= 0) return { error: "Pack size must be greater than 0." };
  return { value: n };
}

/** Shape and type checks of one row. Returns the normalised row or the messages (every one, not the first). */
function normaliseRow(raw: unknown): { item: Incoming | null; messages: string[]; code: string } {
  if (!isRecord(raw)) return { item: null, messages: ["The row is not an object."], code: "" };
  const messages: string[] = [];
  const codeRaw = raw.code;
  const code = typeof codeRaw === "string" ? codeRaw.trim() : "";
  if (code === "") messages.push("Code is required.");

  const name = raw.name;
  if (typeof name !== "string" || name.trim() === "") messages.push("Name is required.");

  const unit = raw.measurementUnit;
  if (typeof unit !== "string" || unit === "") messages.push("Unit is required.");

  let componentTypeCode: string | null = null;
  const ct = raw.componentType;
  if (ct !== undefined && ct !== null) {
    if (typeof ct !== "string") messages.push("Component type must be a code or null.");
    else componentTypeCode = ct.trim() === "" ? null : ct.trim();
  }

  let partKey: string | null = null;
  const pk = raw.partKey;
  if (pk !== undefined && pk !== null) {
    if (typeof pk !== "string") messages.push("Part must be a field key or null.");
    else partKey = pk.trim() === "" ? null : pk.trim();
  }

  let perUnitQuantity = 1;
  if (raw.perUnitQuantity !== undefined) {
    const q = parseQuantity(raw.perUnitQuantity);
    if ("error" in q) messages.push(q.error);
    else perUnitQuantity = q.value;
  }

  const bool = (key: "soldInWholePacks" | "active", label: string, dflt: boolean): boolean => {
    const v = raw[key];
    if (v === undefined) return dflt;
    if (typeof v !== "boolean") {
      messages.push(`${label} must be true or false.`);
      return dflt;
    }
    return v;
  };
  const soldInWholePacks = bool("soldInWholePacks", "Sold in whole packs", true);
  const active = bool("active", "Active", true);

  const attributes = raw.attributes === undefined ? {} : raw.attributes;

  if (messages.length > 0) return { item: null, messages, code };
  return {
    item: {
      code,
      name: name as string,
      componentTypeCode,
      partKey,
      measurementUnit: unit as string,
      perUnitQuantity,
      soldInWholePacks,
      active,
      attributes,
    },
    messages,
    code,
  };
}

// ─── Display helpers ──────────────────────────────────────────────────────────

function yesNo(b: boolean): string {
  return b ? "Yes" : "No";
}

function partLabel(type: ImportTypeInfo | undefined, partKey: string | null): string {
  if (!partKey) return "Other";
  return type?.fields.find((f) => f.key === partKey)?.label || partKey;
}

function matchesLabel(type: ImportTypeInfo | undefined, rows: MatchRows): string {
  const keys = Object.keys(rows);
  if (keys.length === 0) return "None";
  const order = new Map((type?.fields ?? []).map((f, i) => [f.key, i] as const));
  const labels = new Map((type?.fields ?? []).map((f) => [f.key, f.label || f.key] as const));
  keys.sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
  return keys.map((k) => `${labels.get(k) ?? k} ${rows[k]}`).join(", ");
}

// ─── Diff ─────────────────────────────────────────────────────────────────────

export interface DiffOptions {
  deactivateMissing: boolean;
}

/**
 * The whole diff of a file against the org's stored items. Every error is collected (per row and per code). A row
 * with an error contributes nothing to added/changed. Fields are validated only when they are new or changed, so a
 * stored row that already drifted from its live schema still round trips (export then import is an empty diff).
 */
export function diffInventory(
  current: CurrentItem[],
  fileItems: unknown[],
  ctx: OrgImportContext,
  opts: DiffOptions,
): DiffResult {
  const typeByCode = new Map(ctx.types.map((t) => [t.code, t] as const));
  const typeById = new Map(ctx.types.map((t) => [t.id, t] as const));
  const currentByCode = new Map(current.map((c) => [c.code, c] as const));

  const errors: ImportError[] = [];
  const added: AddedRow[] = [];
  const changed: ChangedRow[] = [];
  const creates: CreateWrite[] = [];
  const updates: UpdateWrite[] = [];
  let unchanged = 0;
  let ignoredPriceFields = 0;
  let riskyCount = 0;

  // Pass 1: shape of every row, and the rows of each code (for duplicates).
  const rows = fileItems.map((raw, i) => {
    if (isRecord(raw) && hasPriceKey(raw)) ignoredPriceFields += 1;
    return { row: i + 1, raw, ...normaliseRow(raw) };
  });
  const rowsByCode = new Map<string, number[]>();
  for (const r of rows) {
    if (r.code === "") continue;
    const list = rowsByCode.get(r.code) ?? [];
    list.push(r.row);
    rowsByCode.set(r.code, list);
  }

  const codesInFile = new Set<string>();
  const typeGroupsInFile = new Set<string | null>();

  for (const r of rows) {
    const rowErrors: string[] = [...r.messages];
    if (r.code) codesInFile.add(r.code);
    const dupRows = r.code ? (rowsByCode.get(r.code) ?? []) : [];
    if (dupRows.length > 1) {
      const head = dupRows.slice(0, -1).join(", ");
      rowErrors.push(`Code appears twice in the file (rows ${head} and ${dupRows[dupRows.length - 1]}).`);
    }
    const inc = r.item;
    let type: ImportTypeInfo | undefined;
    if (inc) {
      if (inc.componentTypeCode !== null) {
        type = typeByCode.get(inc.componentTypeCode);
        if (!type) rowErrors.push(`Component type ${inc.componentTypeCode} does not exist in this organization.`);
      }
      if (inc.componentTypeCode === null || type) typeGroupsInFile.add(inc.componentTypeCode);
    }

    if (inc && (inc.componentTypeCode === null || type)) {
      const cur = currentByCode.get(inc.code);
      const curType = cur?.componentTypeId ? typeById.get(cur.componentTypeId) : undefined;
      const typeChanged = !cur || (cur.componentTypeId ?? null) !== (type?.id ?? null);

      const incRows = isRecord(inc.attributes) ? (inc.attributes as MatchRows) : null;
      const curRows = cur ? readMatchRows(cur.attributes) : ({} as MatchRows);
      const rowsChanged = !cur || incRows === null || !deepEqual(incRows, curRows);
      const unitChanged = !cur || cur.measurementUnit !== inc.measurementUnit;
      const partChanged = !cur || (cur.partKey ?? null) !== inc.partKey;

      // Validate what is new or changed only.
      if (unitChanged && !isMeasurementUnit(inc.measurementUnit)) {
        rowErrors.push(`Unit "${inc.measurementUnit}" is not a known unit. Use one of: ${UNIT_CHOICES}.`);
      }
      if (inc.partKey && (partChanged || typeChanged)) {
        const linked = type ? type.fields.filter((f) => f.inventoryLinked === true).map((f) => f.key) : [];
        if (!linked.includes(inc.partKey)) {
          rowErrors.push(
            type
              ? `Part ${inc.partKey} is not an Inventory field of ${type.name || type.code}.`
              : `Part ${inc.partKey} needs a component type.`,
          );
        }
      }
      if (rowsChanged || typeChanged) {
        const hasRows = !isRecord(inc.attributes) || Object.keys(inc.attributes).length > 0;
        if (hasRows) {
          if (!type) {
            rowErrors.push("Matches rows need a component type.");
          } else {
            rowErrors.push(...validateMatchAttributes(inc.attributes, type.fields, type.fieldOptionsConfig));
          }
        }
      }

      if (rowErrors.length === 0) {
        const attributes = (incRows ?? {}) as MatchRows;
        if (!cur) {
          creates.push({
            code: inc.code,
            name: inc.name,
            componentTypeId: type?.id ?? null,
            partKey: inc.partKey,
            measurementUnit: inc.measurementUnit,
            perUnitQuantity: inc.perUnitQuantity,
            soldInWholePacks: inc.soldInWholePacks,
            active: inc.active,
            attributes,
          });
          added.push({
            row: r.row,
            code: inc.code,
            name: inc.name,
            componentTypeCode: inc.componentTypeCode,
            part: partLabel(type, inc.partKey),
            unit: unitSymbol(inc.measurementUnit),
            packSize: packLabel(inc.measurementUnit, inc.perUnitQuantity),
          });
        } else {
          const patch: UpdatePatch = {};
          const fields: FieldChange[] = [];
          if (cur.name !== inc.name) {
            patch.name = inc.name;
            fields.push({ field: "Name", before: cur.name, after: inc.name, risky: false });
          }
          if (typeChanged) {
            patch.componentTypeId = type?.id ?? null;
            fields.push({
              field: "Component type",
              before: curType?.code ?? "None",
              after: inc.componentTypeCode ?? "None",
              risky: false,
            });
          }
          if (partChanged) {
            patch.partKey = inc.partKey;
            fields.push({
              field: "Part",
              before: partLabel(curType, cur.partKey),
              after: partLabel(type, inc.partKey),
              risky: false,
            });
          }
          if (unitChanged) {
            patch.measurementUnit = inc.measurementUnit;
            fields.push({
              field: "Unit",
              before: unitSymbol(cur.measurementUnit),
              after: unitSymbol(inc.measurementUnit),
              risky: true,
            });
          }
          const quantityChanged = cur.perUnitQuantity !== inc.perUnitQuantity;
          if (quantityChanged) patch.perUnitQuantity = inc.perUnitQuantity;
          if (unitChanged || quantityChanged) {
            fields.push({
              field: "Pack size",
              before: packLabel(cur.measurementUnit, cur.perUnitQuantity),
              after: packLabel(inc.measurementUnit, inc.perUnitQuantity),
              risky: true,
            });
          }
          if (cur.soldInWholePacks !== inc.soldInWholePacks) {
            patch.soldInWholePacks = inc.soldInWholePacks;
            fields.push({
              field: "Sold in whole packs",
              before: yesNo(cur.soldInWholePacks),
              after: yesNo(inc.soldInWholePacks),
              risky: true,
            });
          }
          if (rowsChanged) {
            patch.attributes = attributes;
            fields.push({
              field: "Matches",
              before: matchesLabel(curType, curRows),
              after: matchesLabel(type, attributes),
              risky: true,
            });
          }
          if (cur.active !== inc.active) {
            patch.active = inc.active;
            fields.push({
              field: "Active",
              before: yesNo(cur.active),
              after: yesNo(inc.active),
              risky: cur.active && !inc.active,
            });
          }
          if (fields.length === 0) {
            unchanged += 1;
          } else {
            const risky = fields.some((f) => f.risky);
            if (risky) riskyCount += 1;
            updates.push({ id: cur.id, code: cur.code, patch });
            changed.push({ row: r.row, code: cur.code, name: inc.name, risky, fields });
          }
        }
      }
    }

    for (const message of rowErrors) errors.push({ row: r.row, code: r.code, message });
  }

  // Missing from the file: active items whose type group appears in the file (Q-D82). Never deletes.
  const notInFile: MissingRow[] = [];
  for (const c of current) {
    // Unassigned items (no component type) are never deactivated by an import (Q-D88).
    if (!c.active || codesInFile.has(c.code) || !c.componentTypeId) continue;
    const t = c.componentTypeId ? typeById.get(c.componentTypeId) : undefined;
    if (!t) continue;
    const group = t.code;
    if (!typeGroupsInFile.has(group)) continue;
    notInFile.push({ code: c.code, name: c.name, componentTypeCode: group });
  }
  notInFile.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const deactivated = opts.deactivateMissing ? notInFile : [];
  const idByCode = new Map(current.map((c) => [c.code, c.id] as const));
  const deactivate = deactivated.map((d) => ({ id: idByCode.get(d.code) as string, code: d.code }));
  riskyCount += deactivated.length;

  errors.sort((a, b) => a.row - b.row);
  return {
    deactivateMissing: opts.deactivateMissing,
    added,
    changed,
    notInFile,
    deactivated,
    unchanged,
    errors,
    ignoredPriceFields,
    riskyCount,
    writes: { creates, updates, deactivate },
  };
}

// ─── Hash ─────────────────────────────────────────────────────────────────────

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * sha256 of the state the file implies: creates, update patches and the sorted not-in-file codes. The switch is
 * deliberately not part of it, so M1 can flip it locally after one preview and apply with the same hash (Q-D88).
 */
export function hashDiff(diff: DiffResult): string {
  const canonical = stable({
    creates: [...diff.writes.creates].sort((a, b) => (a.code < b.code ? -1 : 1)),
    updates: [...diff.writes.updates]
      .sort((a, b) => (a.code < b.code ? -1 : 1))
      .map((u) => ({ code: u.code, patch: u.patch })),
    notInFile: diff.notInFile.map((d) => d.code).sort(),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

// ─── Wire shapes ──────────────────────────────────────────────────────────────

/** The preview response body (the contract B2 renders). */
export function previewBody(diff: DiffResult, file: ParsedImportFile) {
  return {
    file: { formatVersion: file.formatVersion, exportedAt: file.exportedAt, itemCount: file.items.length },
    deactivateMissing: diff.deactivateMissing,
    hash: hashDiff(diff),
    canApply: diff.errors.length === 0,
    counts: {
      added: diff.added.length,
      changed: diff.changed.length,
      unchanged: diff.unchanged,
      notInFile: diff.notInFile.length,
      deactivated: diff.deactivated.length,
      risky: diff.riskyCount,
      ignoredPriceFields: diff.ignoredPriceFields,
    },
    added: diff.added,
    changed: diff.changed,
    notInFile: diff.notInFile,
    deactivated: diff.deactivated,
    errors: diff.errors,
  };
}
