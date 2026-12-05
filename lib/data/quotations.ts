/**
 * Quotation DAL (Stage 38 Batch 3, 38b; updated Stage 40 Batch 1). All pricing and totals math lives in the pure
 * `lib/quotation/` module; this file loads inputs, runs ONE transaction per mutation, and writes the result whole.
 *
 * Tenancy: every read starts from the ownership-filtered project (`ownedProjectWhere`, Hotfix 2026-10-05), so a
 * foreign or cross-company project id is "projectNotFound" (404), identical to a nonexistent one; every quotation
 * query also carries `organizationId`.
 * S38-3: every mutation locks the quotation row (`SELECT ... FOR UPDATE`, the same sanctioned raw-SQL call as
 * lib/data/user-limit.ts) and recomputes subtotal and grand total from `lines` + the stored inputs; totals are
 * never taken from the client. Create locks the PROJECT row instead (the quotation does not exist yet), which
 * closes the "one per project" check-then-insert race (projectId is deliberately not unique, S38-D2).
 * Price lookups are ONE `ItemPrice` query per action for the org's codes, never per line.
 * Reads never select `materialByRoom` (client-level omit) and there is no list-shaped read of `lines`.
 *
 * Stage 40 (Q-D41, Q-D49, S40-D1 to D3, S40-D8, S40-D11 to D12):
 * - `extraCharges` replaces `transport`/`otherCharges` in every write path.
 * - Create/Refresh/Reset no longer have a `missingPrices` outcome (Q-D49; unpriced lines allowed).
 * - `subtotal`/`grandTotal` written as null when any line is unpriced (S40-D11).
 * - Stage 40 Batch 4: Other-section lines appended in create/Refresh; `itemsChanged` flag in the view (S40-D8).
 * Stage 41 (S41-3): `itemsChanged` is a content comparison of the Other lines against `Project.extraItems` (the view
 * gets the stored list); the row-level Other writes of the quotation page live in lib/data/extra-items.ts and reuse
 * the helpers exported here (same lock, loaders, totals and view).
 */
import type { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ownedProjectWhere } from "@/lib/data/ownership";
import { withSequenceRetry } from "@/lib/sequence-retry";
import { centsToFixed, decimalToCents } from "@/lib/money";
import type { MissingPrice } from "@/lib/missing-prices";
import type { SessionData } from "@/lib/session";
import { checkDiscount, type QuotationInputPatch } from "@/lib/quotation/inputs";
import { editLinePrice, resetLinePrice, type LinePatch } from "@/lib/quotation/line-edit";
import { anyLineEdited, buildLines, refreshLines, repriceLines } from "@/lib/quotation/lines";
import { renewedValidUntil, validityFrom } from "@/lib/quotation/meta";
import { computeTotals, linesTotalOf } from "@/lib/quotation/totals";
import type { DiscountType, ExtraChargeRow, MaterialLineInput, PriceInfo, QuotationLine } from "@/lib/quotation/types";
import { rowLines, serializeQuotation, type QuotationRow, type QuotationView } from "@/lib/quotation/view";
import { buildOtherLines, parseStoredExtraItems, refreshOtherLines, type ExtraItem, type InventoryItemData } from "@/lib/extra-items";

type Tx = Prisma.TransactionClient;

/** Default extraCharges for a new quotation (Transport 0, Installation 0, S40-D1). */
const DEFAULT_EXTRA_CHARGES: ExtraChargeRow[] = [
  { label: "Transport", amount: "0.00" },
  { label: "Installation", amount: "0.00" },
];

export const QUOTATION_SELECT = {
  id: true,
  projectId: true,
  externalCompanyId: true,
  createdByUserId: true,
  quotationNumber: true,
  status: true,
  currency: true,
  lines: true,
  extraCharges: true,
  discount: true,
  discountType: true,
  discountAppliedAt: true,
  taxPercent: true,
  subtotal: true,
  grandTotal: true,
  pricedAt: true,
  quantitiesAt: true,
  validUntil: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type QuotationOutcome =
  | { kind: "ok"; quotation: QuotationView }
  | { kind: "projectNotFound" }
  | { kind: "noQuotation" }
  | { kind: "noLine" }
  | { kind: "noCalculation" }
  | { kind: "exists" }
  | { kind: "ordered" }
  | { kind: "needsApplyDiscount" }
  | { kind: "invalidInput"; error: string }
  | { kind: "missingPrices"; missing: MissingPrice[]; currency: string }; // kept for Summary calc path

// ─── loaders ────────────────────────────────────────────────────────────────────────────────────────────

export async function ownedProject(db: Tx | typeof prisma, session: SessionData, projectId: string) {
  return db.project.findFirst({
    where: { id: projectId, ...ownedProjectWhere(session) },
    select: { id: true, currency: true, externalCompanyId: true, extraItems: true, extraItemsUpdatedAt: true },
  });
}

/** Load InventoryItem data for all INVENTORY-kind extra items (pack data needed for quantity rounding). */
export async function loadInventoryItems(
  db: Tx | typeof prisma,
  orgId: string,
  items: ExtraItem[],
): Promise<Map<string, InventoryItemData>> {
  const codes = items.filter((e) => e.kind === "INVENTORY").map((e) => (e as import("@/lib/extra-items").ExtraItemInventory).code);
  const map = new Map<string, InventoryItemData>();
  if (codes.length === 0) return map;
  const unique = [...new Set(codes)];
  const rows = await db.inventoryItem.findMany({
    where: { organizationId: orgId, code: { in: unique } },
    select: { code: true, name: true, measurementUnit: true, perUnitQuantity: true, soldInWholePacks: true },
  });
  for (const r of rows) {
    map.set(r.code, {
      name: r.name,
      unit: r.measurementUnit,
      perUnitQuantity: Number(r.perUnitQuantity),
      soldInWholePacks: r.soldInWholePacks,
    });
  }
  return map;
}

/** The project's calculation, or null when it has none or it did not finish OK ("Submit the design first"). */
async function loadCalc(db: Tx | typeof prisma, organizationId: string, projectId: string) {
  const calc = await db.projectCalculation.findFirst({
    where: { projectId, organizationId },
    select: { computedAt: true, status: true, materialList: true },
  });
  return calc;
}

function toMaterialInputs(json: unknown): MaterialLineInput[] {
  if (!Array.isArray(json)) return [];
  const out: MaterialLineInput[] = [];
  for (const l of json as Array<Record<string, unknown>>) {
    if (typeof l?.code !== "string" || typeof l.quantity !== "number") continue;
    out.push({
      code: l.code,
      name: typeof l.name === "string" ? l.name : l.code,
      slot: (Array.isArray(l.slot) || typeof l.slot === "string" ? l.slot : "") as string | string[],
      unit: typeof l.unit === "string" ? l.unit : "",
      perUnitQuantity: typeof l.perUnitQuantity === "number" ? l.perUnitQuantity : 1,
      quantity: l.quantity,
    });
  }
  return out;
}

/** One org-scoped ItemPrice query for the codes in `currency`, as integer cents. */
export async function loadPrices(db: Tx | typeof prisma, organizationId: string, currency: string, codes: string[]): Promise<Map<string, PriceInfo>> {
  const map = new Map<string, PriceInfo>();
  const unique = [...new Set(codes)];
  if (unique.length === 0) return map;
  const rows = await db.itemPrice.findMany({
    where: { organizationId, currency, inventoryItem: { code: { in: unique } } },
    select: { price: true, minPrice: true, allowAbove: true, inventoryItem: { select: { code: true } } },
  });
  for (const r of rows) {
    const price = decimalToCents(r.price);
    const minPrice = decimalToCents(r.minPrice);
    if (price === null || minPrice === null) continue; // not representable in 2 dp: treated as unpriced
    map.set(r.inventoryItem.code, { price, minPrice, allowAbove: r.allowAbove });
  }
  return map;
}

export async function lockRow(tx: Tx, table: "Quotation" | "Project", id: string) {
  if (table === "Quotation") await tx.$queryRaw`SELECT "id" FROM "Quotation" WHERE "id" = ${id} FOR UPDATE`;
  else await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${id} FOR UPDATE`;
}

/**
 * The quoting user's display name for "Prepared by" (M-1): `User.name`, else the username, org-scoped. `createdByUserId`
 * is a plain column (B3-2), so a removed user is simply not found: null, and the page falls back to the project's
 * creator. One indexed primary-key read per quotation view.
 */
export async function creatorName(db: Tx | typeof prisma, organizationId: string, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const u = await db.user.findFirst({ where: { id: userId, organizationId }, select: { name: true, username: true } });
  if (!u) return null;
  return u.name.trim() !== "" ? u.name : u.username;
}

export async function viewOf(
  db: Tx | typeof prisma,
  session: SessionData,
  row: QuotationRow,
  projectCurrency: string,
  calcComputedAt: Date | null,
  other: { extraItems: unknown; extraItemsUpdatedAt: Date | null },
): Promise<QuotationView> {
  // Q-D34: the price range is staff-only; an external user never receives it.
  return serializeQuotation(row, {
    projectCurrency,
    calcComputedAt,
    now: new Date(),
    showRange: !session.isExternal,
    createdByName: await creatorName(db, session.organizationId, row.createdByUserId),
    extraItemsUpdatedAt: other.extraItemsUpdatedAt,
    extraItems: other.extraItems,
  });
}

/** The values written whenever lines or inputs change: totals recomputed from them, never from the client. */
export function totalsData(
  lines: ReadonlyArray<QuotationLine>,
  inputs: { extraCharges: ExtraChargeRow[]; discountType: DiscountType; discount: number; taxHundredths: number },
) {
  const t = computeTotals({ lines, ...inputs });
  return {
    subtotal: t.incomplete ? null : centsToFixed(t.subtotal!),
    grandTotal: t.incomplete ? null : centsToFixed(t.grandTotal!),
  };
}

export function currentInputs(row: QuotationRow) {
  const extraCharges: ExtraChargeRow[] = Array.isArray(row.extraCharges)
    ? (row.extraCharges as ExtraChargeRow[])
    : DEFAULT_EXTRA_CHARGES;
  return {
    extraCharges,
    discountType: row.discountType as DiscountType,
    discount: decimalToCents(row.discount) ?? 0,
    taxHundredths: decimalToCents(row.taxPercent) ?? 0,
  };
}

// ─── read ───────────────────────────────────────────────────────────────────────────────────────────────

/** GET: the stored quotation plus the live flags (design changed, currency differs, expired). Snapshot only. */
export async function getQuotation(session: SessionData, projectId: string): Promise<QuotationOutcome> {
  const project = await ownedProject(prisma, session, projectId);
  if (!project) return { kind: "projectNotFound" };
  const row = await prisma.quotation.findFirst({
    where: { projectId, organizationId: session.organizationId },
    orderBy: { createdAt: "asc" },
    select: QUOTATION_SELECT,
  });
  if (!row) return { kind: "noQuotation" };
  const calc = await prisma.projectCalculation.findFirst({
    where: { projectId, organizationId: session.organizationId },
    select: { computedAt: true },
  });
  return { kind: "ok", quotation: await viewOf(prisma, session, row, project.currency, calc?.computedAt ?? null, project) };
}

// ─── create ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * POST create (Q-D49, S38-D1, S38-D2): every material-list line priced at the Inventory max in the project
 * currency; lines with no price are created as null-priced (Q-D49, removes the 422 gate).
 * 404 / "exists" (409) / "noCalculation" (422). The number is max + 1 per org; a unique-index collision is
 * retried with a fresh transaction (withSequenceRetry).
 */
export function createQuotation(session: SessionData, projectId: string): Promise<QuotationOutcome> {
  return withSequenceRetry(() => createOnce(session, projectId));
}

async function createOnce(session: SessionData, projectId: string): Promise<QuotationOutcome> {
  const orgId = session.organizationId;
  try {
    return await prisma.$transaction(async (tx): Promise<QuotationOutcome> => {
      const project = await ownedProject(tx, session, projectId);
      if (!project) return { kind: "projectNotFound" };
      await lockRow(tx, "Project", project.id);

      if (await tx.quotation.findFirst({ where: { projectId, organizationId: orgId }, select: { id: true } })) {
        return { kind: "exists" };
      }
      const calc = await loadCalc(tx, orgId, projectId);
      if (!calc || calc.status !== "OK") return { kind: "noCalculation" };

      const list = toMaterialInputs(calc.materialList);
      const extraItems = parseStoredExtraItems(project.extraItems);
      const allCodes = [...list.map((l) => l.code), ...extraItems.filter((e) => e.kind === "INVENTORY").map((e) => (e as import("@/lib/extra-items").ExtraItemInventory).code)];
      const prices = await loadPrices(tx, orgId, project.currency, allCodes);
      const inventoryItemMap = await loadInventoryItems(tx, orgId, extraItems);
      const built = buildLines(list, prices); // always ok: true (Q-D49)
      const otherLines = buildOtherLines(extraItems, inventoryItemMap, prices);
      const allLines = [...built.lines, ...otherLines];

      const max = await tx.quotation.aggregate({ where: { organizationId: orgId }, _max: { quotationNumber: true } });
      const now = new Date();
      const inputs = { extraCharges: DEFAULT_EXTRA_CHARGES, discountType: "PERCENT" as DiscountType, discount: 0, taxHundredths: 0 };
      const row = await tx.quotation.create({
        data: {
          organizationId: orgId,
          externalCompanyId: project.externalCompanyId,
          projectId,
          quotationNumber: (max._max.quotationNumber ?? 0) + 1,
          currency: project.currency,
          lines: allLines as unknown as Prisma.InputJsonValue,
          extraCharges: DEFAULT_EXTRA_CHARGES as unknown as Prisma.InputJsonValue,
          ...totalsData(allLines, inputs),
          pricedAt: now,
          quantitiesAt: now,
          validUntil: validityFrom(now),
          createdByUserId: session.userId,
        },
        select: QUOTATION_SELECT,
      });
      return { kind: "ok", quotation: await viewOf(tx, session, row, project.currency, calc.computedAt, project) };
    });
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "P2002") {
      throw Object.assign(new Error("Quotation number conflict, please try again."), { code: "SEQUENCE_CONFLICT" });
    }
    throw err;
  }
}

// ─── mutations on an existing quotation ─────────────────────────────────────────────────────────────────

export interface Locked {
  tx: Tx;
  row: QuotationRow;
  project: { id: string; currency: string; externalCompanyId: string | null; extraItems: unknown; extraItemsUpdatedAt: Date | null };
}

/**
 * The locked frame of every quotation mutation, on an open transaction: ownership-filtered project, the project's
 * quotation row locked (S38-3) and re-read AFTER the lock, ORDERED refused (409). The project's `extraItems` and
 * `extraItemsUpdatedAt` are ALSO re-read after the lock (Stage 41 review fix): a quotation-page Other write holds the
 * Quotation lock while it writes `extraItems` and the line together, so only a post-lock read sees both or neither.
 * Reading them before the lock let Refresh rebuild the Other lines from a stale list and drop a just-added line.
 */
export async function lockQuotationFrame(
  tx: Tx,
  session: SessionData,
  projectId: string,
): Promise<QuotationOutcome | Locked> {
  const project = await ownedProject(tx, session, projectId);
  if (!project) return { kind: "projectNotFound" };
  const found = await tx.quotation.findFirst({
    where: { projectId, organizationId: session.organizationId },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!found) return { kind: "noQuotation" };
  await lockRow(tx, "Quotation", found.id);
  const row = await tx.quotation.findUniqueOrThrow({ where: { id: found.id }, select: QUOTATION_SELECT });
  if (row.status === "ORDERED") return { kind: "ordered" };
  const fresh = await tx.project.findUniqueOrThrow({
    where: { id: project.id },
    select: { extraItems: true, extraItemsUpdatedAt: true },
  });
  return { tx, row, project: { ...project, extraItems: fresh.extraItems, extraItemsUpdatedAt: fresh.extraItemsUpdatedAt } };
}

/** Shared frame of Refresh / Reset / Renew / PATCH: `lockQuotationFrame`, then `fn` in the same transaction. */
async function withLockedQuotation(
  session: SessionData,
  projectId: string,
  fn: (l: Locked) => Promise<QuotationOutcome>,
): Promise<QuotationOutcome> {
  return prisma.$transaction(async (tx): Promise<QuotationOutcome> => {
    const frame = await lockQuotationFrame(tx, session, projectId);
    if ("kind" in frame) return frame;
    return fn(frame);
  });
}

async function finish(session: SessionData, l: Locked, data: Prisma.QuotationUpdateInput): Promise<QuotationOutcome> {
  const row = await l.tx.quotation.update({ where: { id: l.row.id }, data, select: QUOTATION_SELECT });
  const calc = await l.tx.projectCalculation.findFirst({ where: { projectId: row.projectId }, select: { computedAt: true } });
  return { kind: "ok", quotation: await viewOf(l.tx, session, row, l.project.currency, calc?.computedAt ?? null, l.project) };
}

/**
 * POST refresh (Q-D10, Q-D15, Q-D35, Q-D49, S40-D7, S40-D8): quantities from the latest calculation; same currency keeps
 * stored prices and ranges (new codes at the current max or null-priced, dropped codes drop); a currency change
 * re-prices every line at the current max (or null-priced), moves `currency` to the project's and zeroes a fixed
 * discount. `pricedAt` and `quantitiesAt` = now (clears both designChanged and itemsChanged, S40-D8), `validUntil` untouched.
 */
export function refreshQuotation(session: SessionData, projectId: string): Promise<QuotationOutcome> {
  return withLockedQuotation(session, projectId, async (l) => {
    const calc = await loadCalc(l.tx, session.organizationId, projectId);
    if (!calc || calc.status !== "OK") return { kind: "noCalculation" };
    const list = toMaterialInputs(calc.materialList);
    const extraItems = parseStoredExtraItems(l.project.extraItems);
    const target = l.project.currency;
    const changed = l.row.currency !== target;
    const allCodes = [...list.map((x) => x.code), ...extraItems.filter((e) => e.kind === "INVENTORY").map((e) => (e as import("@/lib/extra-items").ExtraItemInventory).code)];
    const prices = await loadPrices(l.tx, session.organizationId, target, allCodes);
    const inventoryItemMap = await loadInventoryItems(l.tx, session.organizationId, extraItems);

    const allStoredLines = rowLines(l.row);
    const materialStoredLines = allStoredLines.filter((ln) => ln.source !== "OTHER");
    const otherStoredLines = allStoredLines.filter((ln) => ln.source === "OTHER");

    const materialResult = refreshLines(list, materialStoredLines, prices, changed); // always ok: true (Q-D49)
    const refreshedOtherLines = refreshOtherLines(extraItems, otherStoredLines, inventoryItemMap, prices, changed);
    const allLines = [...materialResult.lines, ...refreshedOtherLines];

    const inputs = currentInputs(l.row);
    const zeroFixed = changed && inputs.discountType === "FIXED";
    if (zeroFixed) inputs.discount = 0;
    const now = new Date();
    return finish(session, l, {
      lines: allLines as unknown as Prisma.InputJsonValue,
      currency: target,
      pricedAt: now,
      quantitiesAt: now,
      ...(zeroFixed ? { discount: 0 } : {}),
      ...totalsData(allLines, inputs),
    });
  });
}

/**
 * POST reset-prices (Q-D15, Q-D33, Q-D49, S40-D7): the STORED quantities re-priced at the current Inventory
 * values in the quotation's currency; lines with no current ItemPrice left untouched (custom or still-unpriced
 * lines keep their typed price or null, S40-D7); `pricedAt` = now and `validUntil` restarted; `quantitiesAt` is
 * NOT touched (Reset never refreshes quantities, so the design-changed flag survives it, Q-D36).
 * Gate: QUOTE (route) while no line is edited, APPLY_DISCOUNT once any line is (`canApplyDiscount`, route).
 */
export function resetQuotationPrices(session: SessionData, projectId: string, canApplyDiscount: boolean): Promise<QuotationOutcome> {
  return withLockedQuotation(session, projectId, async (l) => {
    const lines = rowLines(l.row);
    if (anyLineEdited(lines) && !canApplyDiscount) return { kind: "needsApplyDiscount" };
    const prices = await loadPrices(l.tx, session.organizationId, l.row.currency, lines.map((x) => x.code));
    const result = repriceLines(lines, prices); // always ok: true (Q-D49)
    const now = new Date();
    return finish(session, l, {
      lines: result.lines as unknown as Prisma.InputJsonValue,
      pricedAt: now,
      validUntil: validityFrom(now),
      ...totalsData(result.lines, currentInputs(l.row)),
    });
  });
}

/** POST renew (Q-D18, Q-D20): `validUntil` + 30 days from the later of now and the current expiry; no repricing. */
export function renewQuotation(session: SessionData, projectId: string): Promise<QuotationOutcome> {
  return withLockedQuotation(session, projectId, (l) =>
    finish(session, l, { validUntil: renewedValidUntil(l.row.validUntil, new Date()) }),
  );
}

/**
 * PATCH the money inputs (S38-D4, Q-D33, Q-D41, S40-D12). A TYPED discount (discount or discountType in the
 * patch) must fit the resulting subtotal UNLESS any line is unpriced (S40-D12: a fixed discount above an unknown
 * subtotal is stored as typed). Totals are recomputed here.
 */
export function updateQuotationInputs(
  session: SessionData,
  projectId: string,
  patch: QuotationInputPatch,
): Promise<QuotationOutcome> {
  return withLockedQuotation(session, projectId, async (l) => {
    const cur = currentInputs(l.row);
    const next = {
      extraCharges: patch.extraCharges ?? cur.extraCharges,
      discountType: patch.discountType ?? cur.discountType,
      discount: patch.discount ?? cur.discount,
      taxHundredths: patch.taxHundredths ?? cur.taxHundredths,
    };
    const lines = rowLines(l.row);
    const typed = patch.discount !== undefined || patch.discountType !== undefined;
    if (typed) {
      const incomplete = lines.some((l) => l.unitPrice === null);
      if (!incomplete) {
        // Only check cap when totals are computable
        const extraTotal = next.extraCharges.reduce((s, r) => s + (decimalToCents(r.amount) ?? 0), 0);
        const subtotal = linesTotalOf(lines) + extraTotal;
        const error = checkDiscount(next.discountType, next.discount, subtotal, false);
        if (error) return { kind: "invalidInput", error };
      }
      // While incomplete: stored as typed, no cap check (S40-D12)
    }
    return finish(session, l, {
      extraCharges: next.extraCharges as unknown as Prisma.InputJsonValue,
      discountType: next.discountType,
      discount: centsToFixed(next.discount),
      taxPercent: centsToFixed(next.taxHundredths),
      ...(typed ? { discountAppliedByUserId: session.userId, discountAppliedAt: new Date() } : {}),
      ...totalsData(lines, next),
    });
  });
}

/**
 * PATCH lines (Q-D13, Q-D14, Q-D33, Q-D49; 38c): ONE line's unit price set or reset, in the same locked
 * transaction as every mutation (S38-3). The range check reads the line's stored copy (never live ItemPrice);
 * the amount and the totals are recomputed here. `pricedAt`, `quantitiesAt` and `validUntil` are untouched (an
 * edit re-prices nothing). A code that is not on the quotation is "noLine" (404); an out-of-range price is
 * "invalidInput" (400, nothing written).
 */
export function updateQuotationLine(session: SessionData, projectId: string, patch: LinePatch): Promise<QuotationOutcome> {
  return withLockedQuotation(session, projectId, async (l) => {
    const lines = rowLines(l.row);
    const result = "reset" in patch ? resetLinePrice(lines, patch.code) : editLinePrice(lines, patch.code, patch.unitPriceCents);
    if (!result.ok) return result.reason === "noLine" ? { kind: "noLine" } : { kind: "invalidInput", error: result.error };
    return finish(session, l, {
      lines: result.lines as unknown as Prisma.InputJsonValue,
      ...totalsData(result.lines, currentInputs(l.row)),
    });
  });
}
