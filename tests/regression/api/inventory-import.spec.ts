/**
 * Inventory export, import preview and apply (Stage 42a B1).
 *
 * Gates (route source): all three routes need MANAGE_PRICING (admin + member hold it; distributor / architect do not).
 * Export is read only and may run in the Test Org. Everything that applies (creates, updates, deactivates) runs in
 * the run's throwaway org B (`rgr-<runId>-b`): items use the run prefix and die with org B at teardown. No Test Org
 * row is written and no global or shared data is touched.
 *
 * The spec proves: the export carries no price and no id; export then preview is an empty diff; preview writes
 * nothing; apply creates, updates and deactivates exactly as previewed, deactivation stays inside the component types
 * of the file, nothing is deleted and every ItemPrice row is untouched; a stale preview is 409; a bad file is 400; one
 * bad row refuses the whole apply (422) and writes nothing; a 2000 item apply fits the transaction (timed).
 */
import { test, expect } from "../fixtures/test";
import { covers } from "../fixtures/covers";
import type { Guarded } from "../fixtures/clients";
import { registerNegatives, type Ctx } from "./api-matrix";
import { orgApi, tag } from "./project-helpers";
import { ok } from "./design-helpers";

covers("GET /api/v1/orgs/[orgSlug]/inventory/export");
covers("POST /api/v1/orgs/[orgSlug]/inventory/import/preview");
covers("POST /api/v1/orgs/[orgSlug]/inventory/import");

type ItemRow = {
  id: string;
  code: string;
  name: string;
  measurementUnit: string;
  perUnitQuantity: string | number;
  active: boolean;
  attributes: Record<string, unknown>;
  componentTypeId: string | null;
  soldInWholePacks: boolean;
  partKey: string | null;
  updatedAt: string;
  prices: Array<Record<string, unknown>>;
};
type ImportError = { row: number; code: string; message: string };
type Preview = {
  file: { formatVersion: number; itemCount: number };
  deactivateMissing: boolean;
  hash: string;
  canApply: boolean;
  counts: Record<"added" | "changed" | "unchanged" | "notInFile" | "deactivated" | "risky" | "ignoredPriceFields", number>;
  added: Array<{ row: number; code: string; packSize: string }>;
  changed: Array<{ row: number; code: string; risky: boolean; fields: Array<{ field: string; before: string; after: string; risky: boolean }> }>;
  notInFile: Array<{ code: string }>;
  deactivated: Array<{ code: string }>;
  errors: ImportError[];
};
type Applied = { created: number; updated: number; deactivated: number; unchanged: number };
type ExportFile = { formatVersion: number; exportedAt: string; items: Array<Record<string, unknown>> };

const file = (items: unknown[]) => ({ formatVersion: 1, exportedAt: new Date().toISOString(), items });

const listItems = async (g: Guarded, slug: string) =>
  (await ok<{ items: ItemRow[] }>(await g.get(orgApi(slug, "/inventory")))).items;

const preview = async (g: Guarded, slug: string, f: unknown, deactivateMissing = false) =>
  ok<Preview>(await g.post(orgApi(slug, "/inventory/import/preview"), { data: { file: f, deactivateMissing } }));

const apply = (g: Guarded, slug: string, f: unknown, hash: string, deactivateMissing = false) =>
  g.post(orgApi(slug, "/inventory/import"), { data: { file: f, deactivateMissing, hash } });

/** Two component types in org B with an inventory-linked dropdown each (created through org B's admin). */
async function orgBTypes(orgB: Guarded, run: Ctx["run"]) {
  const B = (p: string) => orgApi(run.orgB.slug, p);
  const categoryId = (await ok<{ categories: { id: string }[] }>(await orgB.get(B("/component-categories")))).categories[0].id;
  const schema = [
    { key: "kind", label: "Kind", type: "dropdown", required: false, basic: true, inventoryLinked: true },
    { key: "grade", label: "Grade", type: "dropdown", required: false, basic: true },
  ];
  const mk = async () => {
    const code = `RGR${tag().toUpperCase()}`;
    const id = (
      await ok<{ componentType: { id: string } }>(
        await orgB.post(B("/component-types"), { data: { code, name: `${run.prefix}imp-${tag()}`, categoryId, fieldsSchema: schema } }),
        201,
      )
    ).componentType.id;
    await ok(await orgB.put(B(`/component-types/${id}/field-values`), { data: { fieldOptionsConfig: { kind: { options: ["K1", "K2"] }, grade: { options: ["ID1", "ID6"] } } } }));
    return { id, code };
  };
  return { typeA: await mk(), typeB: await mk() };
}

async function createItem(orgB: Guarded, run: Ctx["run"], data: Record<string, unknown>) {
  const r = await orgB.post(orgApi(run.orgB.slug, "/inventory"), {
    data: { code: `${run.prefix}imp-${tag()}`, name: "n", measurementUnit: "pieces", ...data },
  });
  expect(r.status(), await r.text()).toBe(201);
  return ((await r.json()) as { item: ItemRow }).item;
}

const putPrices = async (orgB: Guarded, run: Ctx["run"], itemId: string, price: string) =>
  ok(
    await orgB.put(orgApi(run.orgB.slug, `/inventory/${itemId}/prices`), {
      data: [{ currency: "INR", price, minPrice: "1", allowAbove: false }],
    }),
  );

registerNegatives([
  { key: "GET /api/v1/orgs/[orgSlug]/inventory/export", method: "GET", path: () => "/inventory/export", permission: "MANAGE_PRICING" },
  {
    key: "POST /api/v1/orgs/[orgSlug]/inventory/import/preview",
    method: "POST",
    path: () => "/inventory/import/preview",
    permission: "MANAGE_PRICING",
    body: () => ({ file: file([]) }),
    invalid: [
      { name: "no file", body: {}, status: 400 },
      { name: "file is an array", body: { file: [] }, status: 400 },
      { name: "no formatVersion", body: { file: { items: [] } }, status: 400 },
      { name: "formatVersion 2", body: { file: { formatVersion: 2, items: [] } }, status: 400 },
      { name: "items not an array", body: { file: { formatVersion: 1, items: {} } }, status: 400 },
      { name: "deactivateMissing a string", body: { file: { formatVersion: 1, items: [] }, deactivateMissing: "yes" }, status: 400 },
    ],
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/inventory/import",
    method: "POST",
    path: () => "/inventory/import",
    permission: "MANAGE_PRICING",
    // a hash that cannot match: a leaked gate writes nothing
    body: (c) => ({ file: file([{ code: `${c.run.prefix}neg-imp`, name: "n", measurementUnit: "pieces" }]), hash: "0".repeat(64) }),
    invalid: [
      { name: "no file", body: { hash: "x" }, status: 400 },
      { name: "formatVersion 2", body: { file: { formatVersion: 2, items: [] }, hash: "x" }, status: 400 },
      { name: "no hash", body: { file: { formatVersion: 1, items: [] } }, status: 400 },
      { name: "hash a number", body: { file: { formatVersion: 1, items: [] }, hash: 1 }, status: 400 },
    ],
  },
]);

test.describe("inventory import: export", () => {
  test("Test Org export is a download with no price and no id, and previews as an empty diff", async ({ as, run }) => {
    const slug = run.testOrg.slug;
    const r = await as.admin.get(orgApi(slug, "/inventory/export"));
    expect(r.status(), await r.text()).toBe(200);
    expect(r.headers()["content-disposition"]).toMatch(new RegExp(`^attachment; filename="inventory-${slug}-\\d{4}-\\d{2}-\\d{2}\\.json"$`));
    const body = (await r.json()) as ExportFile;
    expect(body.formatVersion).toBe(1);
    for (const it of body.items) {
      expect(Object.keys(it).filter((k) => /price|^id$|organization/i.test(k))).toEqual([]);
    }
    // read only: the same file previews as an empty diff
    const p = await preview(as.admin, slug, body);
    expect(p.errors).toEqual([]);
    expect(p.counts).toMatchObject({ added: 0, changed: 0, notInFile: 0, deactivated: 0 });
    expect(p.canApply).toBe(true);
  });

  test("org B: an item with prices exports without them; export then preview is an empty diff", async ({ orgB, run }) => {
    const slug = run.orgB.slug;
    const { typeA } = await orgBTypes(orgB, run);
    const a = await createItem(orgB, run, { componentTypeId: typeA.id, partKey: "kind", attributes: { grade: "ID1" }, perUnitQuantity: 2.5 });
    await putPrices(orgB, run, a.id, "123.45");
    const r = await orgB.get(orgApi(slug, "/inventory/export"));
    const text = await r.text();
    expect(r.status(), text).toBe(200);
    expect(text).not.toMatch(/price|123\.45/i);
    const body = JSON.parse(text) as ExportFile;
    const row = body.items.find((i) => i.code === a.code)!;
    expect(row).toMatchObject({ componentType: typeA.code, partKey: "kind", attributes: { grade: "ID1" }, perUnitQuantity: 2.5, active: true });
    const p = await preview(orgB, slug, body);
    expect(p.errors).toEqual([]);
    expect(p.counts).toMatchObject({ added: 0, changed: 0, notInFile: 0 });
    expect(p.counts.unchanged).toBe(body.items.length);
  });
});

test.describe.serial("inventory import: preview, apply and the rules (org B)", () => {
  test("AC3: preview returns the diff and writes nothing", async ({ orgB, run }) => {
    const slug = run.orgB.slug;
    const { typeA } = await orgBTypes(orgB, run);
    const a = await createItem(orgB, run, { componentTypeId: typeA.id, name: "before" });
    const gone = await createItem(orgB, run, { componentTypeId: typeA.id });
    const before = await listItems(orgB, slug);
    const f = file([
      { code: a.code, name: "after", measurementUnit: "pieces", componentType: typeA.code },
      { code: `${run.prefix}imp-new-${tag()}`, name: "new", measurementUnit: "m²", componentType: typeA.code, prices: [{ price: 5 }] },
    ]);
    const p = await preview(orgB, slug, f, true);
    expect(p.counts).toMatchObject({ added: 1, changed: 1, notInFile: expect.any(Number), deactivated: expect.any(Number), ignoredPriceFields: 1 });
    expect(p.changed[0].fields).toEqual([{ field: "Name", before: "before", after: "after", risky: false }]);
    expect(p.deactivated.map((d) => d.code)).toContain(gone.code);
    expect(p.hash).toMatch(/^[0-9a-f]{64}$/);
    const after = await listItems(orgB, slug);
    expect(after.length).toBe(before.length);
    expect(after.map((i) => [i.id, i.updatedAt, i.active, i.name])).toEqual(before.map((i) => [i.id, i.updatedAt, i.active, i.name]));
  });

  test("AC4: apply creates, updates and deactivates as previewed; deactivation stays in the file's types; ItemPrice rows untouched; nothing deleted", async ({ orgB, run }) => {
    const slug = run.orgB.slug;
    const { typeA, typeB } = await orgBTypes(orgB, run);
    const a = await createItem(orgB, run, { componentTypeId: typeA.id, name: "A old" });
    const gone = await createItem(orgB, run, { componentTypeId: typeA.id });
    const inactive = await createItem(orgB, run, { componentTypeId: typeA.id, active: false });
    const other = await createItem(orgB, run, { componentTypeId: typeB.id });
    const unassigned = await createItem(orgB, run, { componentTypeId: null });
    for (const it of [a, gone, other]) await putPrices(orgB, run, it.id, "10.00");

    const before = await listItems(orgB, slug);
    const priceRows = (items: ItemRow[]) => items.flatMap((i) => i.prices.map((p) => JSON.stringify(p))).sort();
    const newCode = `${run.prefix}imp-new-${tag()}`;
    const f = file([
      { code: a.code, name: "A new", measurementUnit: "m²", perUnitQuantity: "3", componentType: typeA.code, partKey: "kind", attributes: { grade: "ID6" }, soldInWholePacks: false },
      { code: newCode, name: "Brand new", measurementUnit: "metres", componentType: typeA.code, prices: [{ currency: "INR", price: 999 }] },
      { code: `${run.prefix}imp-unassigned-${tag()}`, name: "Unassigned new", measurementUnit: "pieces" },
    ]);

    // toggle off: nothing is deactivated
    const pOff = await preview(orgB, slug, f, false);
    expect(pOff.canApply).toBe(true);
    expect(pOff.deactivated).toEqual([]);
    expect(pOff.notInFile.map((n) => n.code).sort()).toEqual([gone.code].sort());
    const fields = Object.fromEntries(pOff.changed[0].fields.map((x) => [x.field, x.risky]));
    expect(fields).toMatchObject({ Name: false, Unit: true, "Pack size": true, "Sold in whole packs": true, Matches: true, Part: false });

    const pOn = await preview(orgB, slug, f, true);
    expect(pOn.deactivated.map((d) => d.code)).toEqual([gone.code]); // not the inactive item, not typeB's item
    expect(pOn.hash).toBe(pOff.hash); // the switch is not part of the hash (Q-D88)

    const res = await apply(orgB, slug, f, pOff.hash, true); // preview with the switch off, apply with it on
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toEqual({ created: 2, updated: 1, deactivated: 1, unchanged: 0 });

    const after = await listItems(orgB, slug);
    expect(after.length).toBe(before.length + 2);
    const byCode = new Map(after.map((i) => [i.code, i] as const));
    expect(byCode.get(a.code)).toMatchObject({ name: "A new", measurementUnit: "m²", soldInWholePacks: false, partKey: "kind", attributes: { grade: "ID6" } });
    expect(Number(byCode.get(a.code)!.perUnitQuantity)).toBe(3);
    expect(byCode.get(newCode)).toMatchObject({ name: "Brand new", measurementUnit: "metres", active: true, prices: [] });
    expect(byCode.get(gone.code)!.active).toBe(false);
    expect(byCode.get(inactive.code)!.active).toBe(false);
    expect(byCode.get(other.code)!.active).toBe(true);
    expect(byCode.get(unassigned.code)!.active).toBe(true); // Unassigned never deactivated (Q-D88)
    // every pre-existing item id still exists; every price row is byte identical (id, price, updatedAt)
    for (const b of before) expect(byCode.has(b.code), b.code).toBe(true);
    expect(priceRows(after.filter((i) => i.code !== newCode))).toEqual(priceRows(before));

    // the same file again is an empty diff for the written rows
    const again = await preview(orgB, slug, f, false);
    expect(again.counts).toMatchObject({ added: 0, changed: 0, unchanged: 3 });
  });

  test("AC5: a stale preview is 409 IMPORT_STALE and writes nothing; a bad file, 2001 items and a body over 2 MB are 400", async ({ orgB, run }) => {
    const slug = run.orgB.slug;
    const a = await createItem(orgB, run, { name: "stale base" });
    const f = file([{ code: a.code, name: "stale new", measurementUnit: "pieces" }]);
    const p = await preview(orgB, slug, f);
    expect(p.counts.changed).toBe(1);
    // the org changes between preview and apply (the unit now differs too, so the diff differs)
    await ok(await orgB.patch(orgApi(slug, `/inventory/${a.id}`), { data: { measurementUnit: "metres" } }));
    const stale = await apply(orgB, slug, f, p.hash);
    const staleText = await stale.text();
    expect(stale.status(), staleText).toBe(409);
    expect(JSON.parse(staleText)).toMatchObject({ code: "IMPORT_STALE" });
    const one = (await listItems(orgB, slug)).find((i) => i.id === a.id)!;
    expect(one).toMatchObject({ name: "stale base", measurementUnit: "metres" });

    const post = (data: unknown) => orgB.post(orgApi(slug, "/inventory/import/preview"), { data });
    expect((await post({ file: { formatVersion: 1, items: new Array(2001).fill({ code: "x", name: "x", measurementUnit: "pieces" }) } })).status()).toBe(400);
    expect((await post({ file: file([{ code: `${run.prefix}big`, name: "x".repeat(2.2 * 1024 * 1024), measurementUnit: "pieces" }]) })).status()).toBe(400);
    const bigApply = await orgB.post(orgApi(slug, "/inventory/import"), {
      data: { file: file([{ code: `${run.prefix}big`, name: "x".repeat(2.2 * 1024 * 1024), measurementUnit: "pieces" }]), hash: p.hash },
    });
    expect(bigApply.status()).toBe(400);
    expect((await listItems(orgB, slug)).some((i) => i.code === `${run.prefix}big`)).toBe(false);
  });

  test("AC6: one bad row of each kind refuses the whole apply (422) and writes nothing; the errors are listed per code", async ({ orgB, run }) => {
    const slug = run.orgB.slug;
    const { typeA } = await orgBTypes(orgB, run);
    const keep = await createItem(orgB, run, { componentTypeId: typeA.id, name: "keep" });
    const p = (s: string) => `${run.prefix}imp-bad-${s}-${tag()}`;
    const dup = p("dup");
    const goodCode = p("good");
    const codes = { type: p("type"), part: p("part"), unit: p("unit"), num: p("num"), match: p("match") };
    const f = file([
      { code: goodCode, name: "good", measurementUnit: "pieces" },
      { code: keep.code, name: "renamed", measurementUnit: "pieces", componentType: typeA.code },
      { code: codes.type, name: "n", measurementUnit: "pieces", componentType: "NOPE_TYPE" },
      { code: codes.part, name: "n", measurementUnit: "pieces", componentType: typeA.code, partKey: "grade" },
      { code: codes.unit, name: "n", measurementUnit: "meter" },
      { code: dup, name: "n", measurementUnit: "pieces" },
      { code: dup, name: "n2", measurementUnit: "pieces" },
      { code: codes.num, name: "n", measurementUnit: "pieces", perUnitQuantity: "3,5" },
      { code: codes.match, name: "n", measurementUnit: "pieces", componentType: typeA.code, attributes: { grade: "ID9" } },
    ]);
    const before = await listItems(orgB, slug);
    const pv = await preview(orgB, slug, f);
    expect(pv.canApply).toBe(false);
    const byCode = new Map<string, string[]>();
    for (const e of pv.errors) byCode.set(e.code, [...(byCode.get(e.code) ?? []), e.message]);
    expect(byCode.get(codes.type)?.[0]).toMatch(/Component type NOPE_TYPE does not exist/);
    expect(byCode.get(codes.part)?.[0]).toMatch(/Part grade is not an Inventory field/);
    expect(byCode.get(codes.unit)?.[0]).toMatch(/Unit "meter" is not a known unit/);
    expect(byCode.get(codes.num)?.[0]).toBe('Pack size "3,5" is not a number.');
    expect(byCode.get(codes.match)?.[0]).toMatch(/"ID9" is not a value this organization offers/);
    expect(pv.errors.filter((e) => e.code === dup).map((e) => e.row)).toEqual([6, 7]);
    expect(byCode.has(goodCode)).toBe(false);

    const res = await apply(orgB, slug, f, pv.hash);
    const text = await res.text();
    expect(res.status(), text).toBe(422);
    expect((JSON.parse(text) as { errors: ImportError[] }).errors).toEqual(pv.errors);
    const after = await listItems(orgB, slug);
    expect(after.length).toBe(before.length);
    expect(after.some((i) => i.code === goodCode)).toBe(false);
    expect(after.find((i) => i.id === keep.id)!.name).toBe("keep");
  });

  test("a 2000 item apply fits the transaction: timed create then rename of every item", async ({ orgB, run }) => {
    test.setTimeout(240_000);
    const slug = run.orgB.slug;
    const stamp = tag();
    const rows = (suffix: string) =>
      Array.from({ length: 2000 }, (_, i) => ({ code: `${run.prefix}imp-bulk-${stamp}-${i}`, name: `bulk ${i} ${suffix}`, measurementUnit: "pieces", perUnitQuantity: 1 + (i % 5) }));
    const run1 = file(rows("a"));
    const p1 = await preview(orgB, slug, run1);
    expect(p1.counts.added).toBe(2000);
    const t1 = Date.now();
    const r1 = await apply(orgB, slug, run1, p1.hash);
    const ms1 = Date.now() - t1;
    expect(r1.status(), await r1.text()).toBe(200);
    expect(((await r1.json()) as Applied).created).toBe(2000);

    const run2 = file(rows("b"));
    const p2 = await preview(orgB, slug, run2);
    expect(p2.counts).toMatchObject({ added: 0, changed: 2000 });
    const t2 = Date.now();
    const r2 = await apply(orgB, slug, run2, p2.hash);
    const ms2 = Date.now() - t2;
    expect(r2.status(), await r2.text()).toBe(200);
    expect(((await r2.json()) as Applied).updated).toBe(2000);
    test.info().annotations.push({ type: "timing", description: `2000 creates ${ms1} ms, 2000 distinct updates ${ms2} ms` });
    console.log(`[inventory-import] 2000 creates ${ms1} ms, 2000 distinct updates ${ms2} ms`);
  });
});
