import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import type { SessionData } from "@/lib/session";
import { parseFieldsSchema, parseFieldOptionsConfig } from "@/lib/parse-field-config";
import {
  diffInventory,
  exportBody,
  hashDiff,
  previewBody,
  type CurrentItem,
  type DiffResult,
  type ImportError,
  type ImportTypeInfo,
  type ParsedImportFile,
  type UpdatePatch,
} from "@/lib/inventory-io";

/**
 * Stage 42a Batch 1: Inventory export, import preview and apply (S42a-1 to S42a-12).
 *
 * Two reads per call (one `componentType.findMany`, one `inventoryItem.findMany`) and no `ItemPrice` access of any
 * kind: the loader never includes `prices`, and apply writes `InventoryItem` rows only. There is no delete here
 * ("removed" means `active: false`). Every id used in a write comes from the DB read, never from the file.
 */

/** The preview the caller confirmed no longer matches the org (an edit in between, or a concurrent create). */
export class StaleImportError extends Error {
  constructor() {
    super("The inventory changed since the preview. Run the preview again.");
    this.name = "StaleImportError";
  }
}

/** Apply refused: at least one row has an error. Nothing was written. */
export class ImportRowErrorsError extends Error {
  readonly errors: ImportError[];
  constructor(errors: ImportError[]) {
    super(`The file has ${errors.length} error${errors.length === 1 ? "" : "s"}; nothing was imported`);
    this.name = "ImportRowErrorsError";
    this.errors = errors;
  }
}

type Db = Pick<Prisma.TransactionClient, "componentType" | "inventoryItem">;

async function loadState(
  db: Db,
  organizationId: string,
): Promise<{ items: CurrentItem[]; types: ImportTypeInfo[] }> {
  const [typeRows, itemRows] = await Promise.all([
    db.componentType.findMany({
      where: { organizationId },
      select: {
        id: true,
        code: true,
        name: true,
        fieldsSchema: true,
        orgConfig: { select: { fieldOptionsConfig: true } },
      },
    }),
    db.inventoryItem.findMany({
      where: { organizationId },
      select: {
        id: true,
        code: true,
        name: true,
        measurementUnit: true,
        perUnitQuantity: true,
        attributes: true,
        active: true,
        componentTypeId: true,
        soldInWholePacks: true,
        partKey: true,
      },
    }),
  ]);
  const types: ImportTypeInfo[] = typeRows.map((t) => ({
    id: t.id,
    code: t.code,
    name: t.name,
    fields: parseFieldsSchema(t.fieldsSchema),
    fieldOptionsConfig: t.orgConfig ? parseFieldOptionsConfig(t.orgConfig.fieldOptionsConfig) : null,
  }));
  const items: CurrentItem[] = itemRows.map((i) => ({
    ...i,
    perUnitQuantity: Number(i.perUnitQuantity),
  }));
  return { items, types };
}

export async function exportInventory(session: SessionData) {
  const { items, types } = await loadState(prisma, session.organizationId);
  return exportBody(items, types, new Date());
}

export interface ImportOptions {
  deactivateMissing: boolean;
}

export async function previewInventoryImport(
  session: SessionData,
  file: ParsedImportFile,
  opts: ImportOptions,
) {
  const { items, types } = await loadState(prisma, session.organizationId);
  const diff = diffInventory(items, file.items, { types }, opts);
  return previewBody(diff, file);
}

/** Groups updates with an identical patch so they become one `updateMany ... id in`. */
function groupPatches(updates: Array<{ id: string; patch: UpdatePatch }>) {
  const groups = new Map<string, { patch: UpdatePatch; ids: string[] }>();
  for (const u of updates) {
    const key = JSON.stringify(Object.entries(u.patch).sort(([a], [b]) => (a < b ? -1 : 1)));
    const g = groups.get(key);
    if (g) g.ids.push(u.id);
    else groups.set(key, { patch: u.patch, ids: [u.id] });
  }
  return [...groups.values()];
}

export async function applyInventoryImport(
  session: SessionData,
  file: ParsedImportFile,
  opts: ImportOptions,
  previewHash: string,
) {
  const organizationId = session.organizationId;
  try {
    return await prisma.$transaction(
      async (tx) => {
        // Re-read and recompute inside the transaction: what is written is exactly what the hash covers.
        const { items, types } = await loadState(tx, organizationId);
        const diff: DiffResult = diffInventory(items, file.items, { types }, opts);
        if (diff.errors.length > 0) throw new ImportRowErrorsError(diff.errors);
        if (hashDiff(diff) !== previewHash) throw new StaleImportError();

        const { creates, updates, deactivate } = diff.writes;

        if (creates.length > 0) {
          await tx.inventoryItem.createMany({
            data: creates.map((c) => ({
              organizationId,
              category: "",
              code: c.code,
              name: c.name,
              measurementUnit: c.measurementUnit,
              perUnitQuantity: c.perUnitQuantity,
              attributes: c.attributes as Prisma.InputJsonValue,
              active: c.active,
              componentTypeId: c.componentTypeId,
              soldInWholePacks: c.soldInWholePacks,
              partKey: c.partKey,
            })),
          });
        }

        for (const g of groupPatches(updates)) {
          const { attributes, ...rest } = g.patch;
          await tx.inventoryItem.updateMany({
            where: { id: { in: g.ids }, organizationId },
            data: attributes === undefined ? rest : { ...rest, attributes: attributes as Prisma.InputJsonValue },
          });
        }

        if (deactivate.length > 0) {
          await tx.inventoryItem.updateMany({
            where: { id: { in: deactivate.map((d) => d.id) }, organizationId },
            data: { active: false },
          });
        }

        return {
          created: creates.length,
          updated: updates.length,
          deactivated: deactivate.length,
          unchanged: diff.unchanged,
        };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (err) {
    // A concurrent create of the same code between the in-transaction read and createMany.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new StaleImportError();
    throw err;
  }
}
