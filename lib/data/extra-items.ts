/**
 * DAL for Project.extraItems (Stage 40 Batch 4, S40-D4/D5; Stage 41 Batch 1, S41-1/S41-2).
 *
 * Tenancy: every read starts from ownedProjectWhere, so a foreign or cross-company project id is
 * treated as "not found" (404), identical to a nonexistent one (Hotfix 2026-10-05, HF-3).
 * Writes: `applyOtherOp` is the ONE write function behind both route families (Summary and quotation page). The
 * Summary family keeps the status gate (notDraft = 409, S40-D5); the quotation family has none (L3).
 */
import type { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ownedProjectWhere } from "@/lib/data/ownership";
import { centsToFixed } from "@/lib/money";
import {
  QUOTATION_SELECT,
  currentInputs,
  loadInventoryItems,
  loadPrices,
  lockRow,
  ownedProject,
  totalsData,
  viewOf,
} from "@/lib/data/quotations";
import {
  addRow,
  editRow,
  isOtherLineOf,
  lineForRow,
  parseStoredExtraItems,
  removeOtherLine,
  removeRow,
  upsertOtherLine,
  type EnrichedExtraItem,
  type ExtraItem,
  type RowPatch,
} from "@/lib/extra-items";
import { editLinePrice } from "@/lib/quotation/line-edit";
import { rowLines, type QuotationRow, type QuotationView } from "@/lib/quotation/view";
import type { SessionData } from "@/lib/session";

type Db = Prisma.TransactionClient | typeof prisma;

/** Enrich INVENTORY rows with live item data. Returns null for missing items (deactivated items). */
async function enrichItems(
  db: Db,
  organizationId: string,
  items: ExtraItem[],
): Promise<EnrichedExtraItem[]> {
  const inventoryCodes = items.filter((e): e is import("@/lib/extra-items").ExtraItemInventory => e.kind === "INVENTORY").map((e) => e.code);
  const inventoryMap = new Map<string, { name: string; measurementUnit: string }>();

  if (inventoryCodes.length > 0) {
    const rows = await db.inventoryItem.findMany({
      where: { organizationId, code: { in: inventoryCodes } },
      select: { code: true, name: true, measurementUnit: true },
    });
    for (const r of rows) inventoryMap.set(r.code, { name: r.name, measurementUnit: r.measurementUnit });
  }

  return items.map((item): EnrichedExtraItem => {
    if (item.kind === "INVENTORY") {
      const inv = inventoryMap.get(item.code);
      return {
        ...item,
        itemName: inv?.name ?? item.code,
        itemUnit: inv?.measurementUnit ?? "pieces",
      };
    }
    return item;
  });
}

/** GET: returns enriched extra items, or null if the project is not found / not owned. */
export async function getExtraItems(
  session: SessionData,
  projectId: string,
): Promise<EnrichedExtraItem[] | null> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ...ownedProjectWhere(session) },
    select: { id: true, extraItems: true },
  });
  if (!project) return null;
  const items = parseStoredExtraItems(project.extraItems);
  return enrichItems(prisma, session.organizationId, items);
}

/** One Other write (S41-1). The Summary and quotation families both call `applyOtherOp`. */
export type OtherOp =
  | { type: "add"; row: ExtraItem }
  | { type: "edit"; rowId: string; patch: RowPatch }
  | { type: "remove"; rowId: string };

/**
 * Which family is writing. `summary`: ownership + DRAFT gate, never touches the quotation (S40-D5, S41-2).
 * `quotation`: no Draft gate (L3, the route has checked QUOTE); also writes the quotation line and totals.
 * `unitPriceCents` is the optional typed price (the route has checked APPLY_DISCOUNT); null = none.
 */
export type OtherTarget = { path: "summary" } | { path: "quotation"; unitPriceCents: number | null };

export type OtherOutcome =
  | { kind: "ok"; items: EnrichedExtraItem[]; quotation: QuotationView | null }
  | { kind: "projectNotFound" }
  | { kind: "notDraft" }
  | { kind: "noQuotation" }
  | { kind: "ordered" }
  /** Summary family: edit or remove of a row that is not in the list (404). */
  | { kind: "rowNotFound" }
  /** Quotation family: the row is no longer in `extraItems`, the Summary removed it (D2, 409). */
  | { kind: "rowGone" }
  | { kind: "invalidInput"; error: string };

/**
 * ONE function behind both route families (S41-1, S41-2): ONE transaction, the Project row locked first, then (quotation
 * family only) the Quotation row, both re-read after the locks. It writes `extraItems` and `extraItemsUpdatedAt`; on the
 * quotation family it also writes the row's line (with `sourceQuantity`) and the recomputed totals (null while any line
 * is unpriced, S40-D11; a fixed discount above a lowered subtotal shows capped on read, S38-7). `pricedAt`, `validUntil`
 * and `quantitiesAt` are never touched (L6). Nothing is written when an outcome other than "ok" is returned.
 *
 * Tenancy: ownership filter first (foreign project = 404). "Active" is checked for a NEW Inventory code only (Q-D67).
 */
export async function applyOtherOp(
  session: SessionData,
  projectId: string,
  op: OtherOp,
  target: OtherTarget,
): Promise<OtherOutcome> {
  const orgId = session.organizationId;
  return prisma.$transaction(async (tx): Promise<OtherOutcome> => {
    const owned = await ownedProject(tx, session, projectId);
    if (!owned) return { kind: "projectNotFound" };
    await lockRow(tx, "Project", owned.id);
    // Re-read after the lock: the list and the status the write is based on.
    const project = await tx.project.findUniqueOrThrow({
      where: { id: owned.id },
      select: { status: true, currency: true, extraItems: true },
    });
    if (target.path === "summary" && project.status !== "DRAFT") return { kind: "notDraft" };

    let quotationRow: QuotationRow | null = null;
    if (target.path === "quotation") {
      const found = await tx.quotation.findFirst({
        where: { projectId: owned.id, organizationId: orgId },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      if (!found) return { kind: "noQuotation" };
      await lockRow(tx, "Quotation", found.id);
      quotationRow = await tx.quotation.findUniqueOrThrow({ where: { id: found.id }, select: QUOTATION_SELECT });
      if (quotationRow.status === "ORDERED") return { kind: "ordered" };
    }

    const list = parseStoredExtraItems(project.extraItems);
    if (op.type !== "add" && !list.some((e) => e.id === op.rowId)) {
      return target.path === "summary" ? { kind: "rowNotFound" } : { kind: "rowGone" };
    }

    if (op.type === "add" && op.row.kind === "INVENTORY") {
      // Q-D67: active is required for a code being ADDED (the list rules below report a duplicate first).
      const code = op.row.code;
      if (list.some((e) => e.kind === "INVENTORY" && e.code === code)) {
        return { kind: "invalidInput", error: `Item code ${code} is already in Other.` };
      }
      const active = await tx.inventoryItem.findFirst({
        where: { organizationId: orgId, code, active: true },
        select: { id: true },
      });
      if (!active) return { kind: "invalidInput", error: `Item code ${code} is not an active inventory item.` };
    }

    const res = op.type === "add" ? addRow(list, op.row) : op.type === "edit" ? editRow(list, op.rowId, op.patch) : removeRow(list, op.rowId);
    if (!res.ok) return { kind: "invalidInput", error: res.error };

    const now = new Date();
    let quotation: QuotationView | null = null;
    if (target.path === "quotation" && quotationRow) {
      let lines = rowLines(quotationRow);
      if (op.type === "remove") {
        lines = removeOtherLine(lines, op.rowId);
      } else {
        const r = res.row!;
        const inventory = await loadInventoryItems(tx, orgId, [r]);
        // L6: an Inventory row takes the current ItemPrice in the QUOTATION currency (not the project's).
        const prices = await loadPrices(tx, orgId, quotationRow.currency, r.kind === "INVENTORY" ? [r.code] : []);
        const existing = lines.find((l) => isOtherLineOf(l, r.id));
        lines = upsertOtherLine(lines, lineForRow(r, existing, inventory, prices));
        if (target.unitPriceCents !== null) {
          const edited = editLinePrice(lines, r.id, target.unitPriceCents);
          if (!edited.ok) return { kind: "invalidInput", error: edited.reason === "range" ? edited.error : "Line not found" };
          lines = edited.lines;
        }
      }
      await tx.project.update({
        where: { id: owned.id },
        data: { extraItems: res.items as unknown as Prisma.InputJsonValue, extraItemsUpdatedAt: now },
      });
      const updated = await tx.quotation.update({
        where: { id: quotationRow.id },
        data: { lines: lines as unknown as Prisma.InputJsonValue, ...totalsData(lines, currentInputs(quotationRow)) },
        select: QUOTATION_SELECT,
      });
      const calc = await tx.projectCalculation.findFirst({ where: { projectId: owned.id }, select: { computedAt: true } });
      quotation = await viewOf(tx, session, updated, project.currency, calc?.computedAt ?? null, { extraItems: res.items, extraItemsUpdatedAt: now });
    } else {
      await tx.project.update({
        where: { id: owned.id },
        data: { extraItems: res.items as unknown as Prisma.InputJsonValue, extraItemsUpdatedAt: now },
      });
    }

    return { kind: "ok", items: await enrichItems(tx, orgId, res.items), quotation };
  });
}

/** One row of the picker list (Q-D65): no price, no pack or Matches data. */
export interface PickerItem {
  code: string;
  name: string;
  unit: string;
  componentTypeId: string | null;
}

/** The staff price band of one Inventory item in the QUOTATION currency (Stage 41 Batch 2, M1 option A), 2 dp strings. */
export interface PickerPrice {
  price: string;
  min: string;
  allowAbove: boolean;
  /** The price is per pack (`perUnitQuantity` above 1): the suffix reads `/pack`, like the edit drawer. */
  pack: boolean;
}

export type PickerItemsResult =
  | { ok: true; items: PickerItem[]; prices?: Record<string, PickerPrice> }
  | { notFound: true }
  | { notDraft: true };

/**
 * GET .../extra-items/options (Q-D65): the org's ACTIVE Inventory items for the Other picker. Same ownership
 * filter as the Summary writes and DRAFT only, except for a `QUOTE` holder (`canQuote`, S41-1). Explicit select with no price relation, so no price-derived field can leak.
 */
export async function listPickerItems(session: SessionData, projectId: string, canQuote = false, withPrices = false): Promise<PickerItemsResult> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ...ownedProjectWhere(session) },
    select: { id: true, status: true },
  });
  if (!project) return { notFound: true };
  // S41-1: a QUOTE holder may read the list on a project that is not Draft (the quotation page adds rows).
  if (project.status !== "DRAFT" && !canQuote) return { notDraft: true };
  const rows = await prisma.inventoryItem.findMany({
    where: { organizationId: session.organizationId, active: true },
    orderBy: { code: "asc" },
    select: { code: true, name: true, measurementUnit: true, componentTypeId: true, perUnitQuantity: true },
  });
  const items = rows.map((r) => ({ code: r.code, name: r.name, unit: r.measurementUnit, componentTypeId: r.componentTypeId }));
  if (!withPrices) return { ok: true, items };
  // Stage 41 Batch 2: the quotation page prefills the staff Unit price field (the route has checked APPLY_DISCOUNT and an
  // internal user). Prices are read in the QUOTATION currency (L6); no quotation means no prices.
  const q = await prisma.quotation.findFirst({ where: { projectId: project.id, organizationId: session.organizationId }, select: { currency: true } });
  const prices: Record<string, PickerPrice> = {};
  const packs = new Map(rows.map((r) => [r.code, Number(r.perUnitQuantity)]));
  if (q) {
    for (const [code, p] of await loadPrices(prisma, session.organizationId, q.currency, items.map((i) => i.code))) {
      prices[code] = { price: centsToFixed(p.price), min: centsToFixed(p.minPrice), allowAbove: p.allowAbove, pack: (packs.get(code) ?? 1) > 1 };
    }
  }
  return { ok: true, items, prices };
}
