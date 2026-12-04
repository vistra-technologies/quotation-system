/**
 * DAL for Project.extraItems (Stage 40 Batch 4, S40-D4/D5).
 *
 * Tenancy: every read starts from ownedProjectWhere, so a foreign or cross-company project id is
 * treated as "not found" (404), identical to a nonexistent one (Hotfix 2026-10-05, HF-3).
 * Status gate on PUT: notDraft → 409 (consistent with submit-design/project-patch patterns, S40-D5).
 */
import type { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ownedProjectWhere } from "@/lib/data/ownership";
import { parseStoredExtraItems, type EnrichedExtraItem, type ExtraItem } from "@/lib/extra-items";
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

export type SetExtraItemsResult =
  | { ok: true; enriched: EnrichedExtraItem[]; updatedAt: Date }
  | { notFound: true }
  | { notDraft: true }
  | { invalidCode: string };

/** PUT: validate codes, write rows, return enriched list. */
export async function setExtraItems(
  session: SessionData,
  projectId: string,
  rows: ExtraItem[],
): Promise<SetExtraItemsResult> {
  const orgId = session.organizationId;

  // Ownership + status check
  const project = await prisma.project.findFirst({
    where: { id: projectId, ...ownedProjectWhere(session) },
    select: { id: true, status: true, extraItems: true },
  });
  if (!project) return { notFound: true };
  if (project.status !== "DRAFT") return { notDraft: true };

  // Q-D67: "active" is required only for codes not already stored; a stored row whose item was deactivated
  // later must not block saving other changes.
  const storedCodes = new Set(
    parseStoredExtraItems(project.extraItems)
      .filter((e): e is import("@/lib/extra-items").ExtraItemInventory => e.kind === "INVENTORY")
      .map((e) => e.code),
  );
  const newCodes = rows
    .filter((r): r is import("@/lib/extra-items").ExtraItemInventory => r.kind === "INVENTORY")
    .map((r) => r.code)
    .filter((c) => !storedCodes.has(c));
  if (newCodes.length > 0) {
    const found = await prisma.inventoryItem.findMany({
      where: { organizationId: orgId, code: { in: newCodes }, active: true },
      select: { code: true },
    });
    const foundCodes = new Set(found.map((r) => r.code));
    for (const code of newCodes) {
      if (!foundCodes.has(code)) return { invalidCode: code };
    }
  }

  const now = new Date();
  await prisma.project.update({
    where: { id: projectId },
    data: { extraItems: rows as unknown as Prisma.InputJsonValue, extraItemsUpdatedAt: now },
  });

  const enriched = await enrichItems(prisma, orgId, rows);
  return { ok: true, enriched, updatedAt: now };
}

/** One row of the picker list (Q-D65): no price, no pack or Matches data. */
export interface PickerItem {
  code: string;
  name: string;
  unit: string;
  componentTypeId: string | null;
}

export type PickerItemsResult = { ok: true; items: PickerItem[] } | { notFound: true } | { notDraft: true };

/**
 * GET .../extra-items/options (Q-D65): the org's ACTIVE Inventory items for the Summary Other picker. Same ownership
 * filter as the PUT and DRAFT only. Explicit select with no price relation, so no price-derived field can leak.
 */
export async function listPickerItems(session: SessionData, projectId: string): Promise<PickerItemsResult> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, ...ownedProjectWhere(session) },
    select: { id: true, status: true },
  });
  if (!project) return { notFound: true };
  if (project.status !== "DRAFT") return { notDraft: true };
  const rows = await prisma.inventoryItem.findMany({
    where: { organizationId: session.organizationId, active: true },
    orderBy: { code: "asc" },
    select: { code: true, name: true, measurementUnit: true, componentTypeId: true },
  });
  return {
    ok: true,
    items: rows.map((r) => ({ code: r.code, name: r.name, unit: r.measurementUnit, componentTypeId: r.componentTypeId })),
  };
}
