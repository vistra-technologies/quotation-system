/**
 * Catalog: component categories, component types (org-facing routes) and their org-level field values
 * (`field-values`, Stage 20's ComponentTypeOrgConfig — the cascading-dropdown value lists).
 *
 * Gates (route source): GET component-categories / GET component-types (the configurator palette) → any
 * authenticated member; POST component-types, GET/PATCH component-types/[typeId], GET/PUT field-values →
 * MANAGE_FEATURES (admin only among the default roles).
 *
 * Shared state. The Test Org's ComponentTypes (GLASS, DOOR) and their field values are what every other
 * spec's projects freeze into `configSnapshot`, and there is no org-facing DELETE for a type. So:
 *   - Every Test-Org WRITE here (a DOOR rename, an identity field-values PUT) runs inside
 *     withRecordedGlobalState (original read first, restored exactly, verified; a failed revert is written
 *     to global-state-failures.json and fails the run) AND under TEST_ORG_CONFIG_LOCK, the cross-worker lock
 *     that projects.spec.ts's GLASS rename and its exact config-update diffs also hold.
 *   - Creating types, real field-value edits, validation 400s that sit AFTER the type lookup, the
 *     formula-set guard 409s and other edits run in throwaway org B (types created there go with org B).
 *   - Matrix `invalid` cases on Test-Org paths are only the ones rejected BEFORE any lookup/write.
 *   - ComponentType NAMES are never asserted for GLASS (projects.spec renames it for a short window).
 */
import { expect } from "../fixtures/test";
import { test, SA, json, expectStatus, listOrgs, postFormulaSet, tag as saTag } from "./sa-helpers";
import { covers } from "../fixtures/covers";
import type { Guarded } from "../fixtures/clients";
import { globalStateFailuresFile, withRecordedGlobalState } from "../fixtures/global-state";
import { withTestOrgConfigLock } from "../fixtures/config-window";
import { pending, restorePendingRenames } from "../fixtures/pending-restore";
import type { RunState } from "../fixtures/run-state";
import { registerNegatives, GHOST, type Ctx } from "./api-matrix";
import { orgApi, tag } from "./project-helpers";
import { ok, rejected } from "./design-helpers";
import { readConfigSnapshot } from "../../e2e/db-helpers";

covers("GET /api/v1/orgs/[orgSlug]/component-categories");
covers("GET /api/v1/orgs/[orgSlug]/component-types");
covers("POST /api/v1/orgs/[orgSlug]/component-types");
covers("GET /api/v1/orgs/[orgSlug]/component-types/[typeId]");
covers("PATCH /api/v1/orgs/[orgSlug]/component-types/[typeId]");
covers("GET /api/v1/orgs/[orgSlug]/component-types/[typeId]/field-values");
covers("PUT /api/v1/orgs/[orgSlug]/component-types/[typeId]/field-values");

type Field = { key: string; label: string; type: string; required?: boolean; basic?: boolean; options?: string[]; dependsOn?: string; hint?: string; showWhen?: { field: string; in: string[] }; inventoryLinked?: boolean; productSpec?: boolean };
type Entry = { options: string[] } | { valueMap: Record<string, string[]> };
type Config = Record<string, Entry>;
type Category = { id: string; organizationId: string; name: string };
type CT = {
  id: string;
  organizationId: string;
  code: string;
  name: string;
  categoryId: string;
  fieldsSchema: Field[];
  active: boolean;
  sortOrder: number;
  category?: Category;
  fieldOptionsConfig?: Config | null;
};

/** Per-worker memo; a REJECTED promise is evicted so a transient failure is retried by the next caller. */
const memo = new Map<string, Promise<unknown>>();
function once<T>(key: string, make: () => Promise<T>): Promise<T> {
  let p = memo.get(key) as Promise<T> | undefined;
  if (!p) {
    p = make();
    memo.set(key, p);
    p.catch(() => {
      if (memo.get(key) === p) memo.delete(key);
    });
  }
  return p;
}

async function listTypes(g: Guarded, slug: string): Promise<CT[]> {
  return (await ok<{ componentTypes: CT[] }>(await g.get(orgApi(slug, "/component-types")))).componentTypes;
}
async function listTypesWithIssues(g: Guarded, slug: string): Promise<CT[]> {
  return (await ok<{ componentTypes: CT[] }>(await g.get(`${orgApi(slug, "/component-types")}?include=inventoryLinkIssues`))).componentTypes;
}
/** Stage 35 B8: the list (opt-in) also carries `inventoryLinkCodes`; by-id / field-values do not, so compare without it. */
function withoutLinkCodes(t: CT | undefined): unknown {
  if (!t) return t;
  const copy: Record<string, unknown> = { ...(t as unknown as Record<string, unknown>) };
  delete copy.inventoryLinkCodes;
  return copy;
}
async function typeId(g: Guarded, slug: string, code: string): Promise<string> {
  const id = (await listTypes(g, slug)).find((t) => t.code === code)?.id;
  if (!id) throw new Error(`org ${slug} has no ComponentType ${code}`);
  return id;
}
const testOrgTypeId = (c: Pick<Ctx, "run" | "as">, code: string) => once(`t-${code}`, () => typeId(c.as.admin, c.run.testOrg.slug, code));
const orgBTypeId = (c: Pick<Ctx, "run" | "orgB">, code: string) => once(`b-${code}`, () => typeId(c.orgB, c.run.orgB.slug, code));

async function firstCategoryId(g: Guarded, slug: string): Promise<string> {
  const cats = (await ok<{ categories: Category[] }>(await g.get(orgApi(slug, "/component-categories")))).categories;
  if (!cats[0]) throw new Error(`org ${slug} has no ComponentCategory`);
  return cats[0].id;
}

/** A field set with a 3-level cascade (frame → finish → edge) plus two non-choice fields. */
const CASCADE: Field[] = [
  { key: "frame", label: "Frame", type: "dropdown", required: true, basic: true },
  { key: "finish", label: "Finish", type: "dropdown", required: true, basic: true, dependsOn: "frame" },
  { key: "edge", label: "Edge", type: "radio", required: false, basic: false, dependsOn: "finish" },
  { key: "note", label: "Note", type: "field", required: false, basic: false },
  { key: "flag", label: "Flag", type: "checkbox", required: false, basic: false },
];

const newCode = () => `RGR${tag().toUpperCase()}`;

/** Create a type in org B through the ORG route (org B's admin has MANAGE_FEATURES). Goes with org B. */
async function mkBType(c: { run: RunState; orgB: Guarded }, fieldsSchema: unknown = CASCADE, over: Record<string, unknown> = {}): Promise<CT> {
  const categoryId = await firstCategoryId(c.orgB, c.run.orgB.slug);
  const r = await c.orgB.post(orgApi(c.run.orgB.slug, "/component-types"), {
    data: { code: newCode(), name: `${c.run.prefix}ct-${tag()}`, categoryId, fieldsSchema, ...over },
  });
  return (await ok<{ componentType: CT }>(r, 201)).componentType;
}

/** The cascading-dropdown contract of a stored config, checked against its fieldsSchema. */
function expectCascadeContract(t: CT, requireComplete: boolean): void {
  const cfg = t.fieldOptionsConfig ?? {};
  const byKey = new Map(t.fieldsSchema.map((f) => [f.key, f]));
  const values = (e: Entry | undefined): string[] => (!e ? [] : "options" in e ? e.options : [...new Set(Object.values(e.valueMap).flat())]);
  for (const key of Object.keys(cfg)) {
    const fld = byKey.get(key);
    expect(fld, `${t.code}: config key "${key}" is in fieldsSchema`).toBeTruthy();
    expect(["dropdown", "radio"], `${t.code}.${key} is a choice field`).toContain(fld!.type);
  }
  for (const fld of t.fieldsSchema) {
    if (fld.type !== "dropdown" && fld.type !== "radio") continue;
    const e = cfg[fld.key];
    if (!e) {
      if (requireComplete) throw new Error(`${t.code}.${fld.key} has no configured values`);
      continue;
    }
    if (fld.dependsOn) {
      expect(e, `${t.code}.${fld.key} depends on ${fld.dependsOn} → valueMap`).toHaveProperty("valueMap");
      const parent = values(cfg[fld.dependsOn]);
      for (const k of Object.keys((e as { valueMap: Record<string, string[]> }).valueMap)) {
        expect(parent, `${t.code}.${fld.key}: valueMap key "${k}" is a value of ${fld.dependsOn}`).toContain(k);
      }
    } else {
      expect(e, `${t.code}.${fld.key} has no dependsOn → options`).toHaveProperty("options");
    }
  }
}

registerNegatives([
  { key: "GET /api/v1/orgs/[orgSlug]/component-categories", method: "GET", path: () => "/component-categories" },
  { key: "GET /api/v1/orgs/[orgSlug]/component-types", method: "GET", path: () => "/component-types" },
  {
    key: "POST /api/v1/orgs/[orgSlug]/component-types",
    method: "POST",
    path: () => "/component-types",
    permission: "MANAGE_FEATURES",
    body: (c) => ({ name: `${c.run.prefix}neg-ct-auth` }), // no code/categoryId → a leaked gate still creates nothing
    // all rejected before the insert (a GHOST category fails the in-org check; the FK would refuse it anyway)
    invalid: [
      { name: "{} (code, name, categoryId required)", body: {}, status: 400 },
      { name: "missing categoryId", body: (c: Ctx) => ({ code: "RGRNEG", name: `${c.run.prefix}neg-ct` }), status: 400 },
      { name: "blank code", body: (c: Ctx) => ({ code: "   ", name: `${c.run.prefix}neg-ct`, categoryId: GHOST }), status: 400 },
      { name: "code 5 (not a string)", body: (c: Ctx) => ({ code: 5, name: `${c.run.prefix}neg-ct`, categoryId: GHOST }), status: 400 },
      { name: "blank name", body: { code: "RGRNEG", name: "  ", categoryId: GHOST }, status: 400 },
      { name: "unknown categoryId", body: (c: Ctx) => ({ code: "RGRNEG", name: `${c.run.prefix}neg-ct`, categoryId: GHOST }), status: 400 },
      { name: "JSON null body", body: null, status: 400 },
    ],
  },
  {
    key: "GET /api/v1/orgs/[orgSlug]/component-types/[typeId]",
    method: "GET",
    path: async (c) => `/component-types/${await testOrgTypeId(c, "GLASS")}`,
    permission: "MANAGE_FEATURES",
    unknownId: () => `/component-types/${GHOST}`,
    foreignId: async (c) => `/component-types/${await orgBTypeId(c, "GLASS")}`,
  },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/component-types/[typeId]",
    method: "PATCH",
    path: () => `/component-types/${GHOST}`, // never a live row: a leaked gate updates nothing
    permission: "MANAGE_FEATURES",
    body: (c) => ({ name: `${c.run.prefix}neg-ct` }),
    unknownId: () => `/component-types/${GHOST}`,
    foreignId: async (c) => `/component-types/${await orgBTypeId(c, "GLASS")}`,
    invalid: [
      { name: "{} (no updatable fields)", body: {}, status: 400 },
      { name: "only wrongly-typed fields (name 5, active \"yes\", fieldsSchema {})", body: { name: 5, active: "yes", fieldsSchema: {} }, status: 400 },
    ],
  },
  {
    key: "GET /api/v1/orgs/[orgSlug]/component-types/[typeId]/field-values",
    method: "GET",
    path: async (c) => `/component-types/${await testOrgTypeId(c, "GLASS")}/field-values`,
    permission: "MANAGE_FEATURES",
    unknownId: () => `/component-types/${GHOST}/field-values`,
    foreignId: async (c) => `/component-types/${await orgBTypeId(c, "GLASS")}/field-values`,
  },
  {
    key: "PUT /api/v1/orgs/[orgSlug]/component-types/[typeId]/field-values",
    method: "PUT",
    path: () => `/component-types/${GHOST}/field-values`,
    permission: "MANAGE_FEATURES",
    body: () => ({ fieldOptionsConfig: {} }),
    unknownId: () => `/component-types/${GHOST}/field-values`,
    foreignId: async (c) => `/component-types/${await orgBTypeId(c, "GLASS")}/field-values`,
    invalid: [
      { name: "{} (fieldOptionsConfig required)", body: {}, status: 400 },
      { name: "fieldOptionsConfig []", body: { fieldOptionsConfig: [] }, status: 400 },
      { name: "fieldOptionsConfig null", body: { fieldOptionsConfig: null }, status: 400 },
      { name: 'fieldOptionsConfig "x"', body: { fieldOptionsConfig: "x" }, status: 400 },
    ],
  },
]);

test.describe("catalog: reads (Test Org)", () => {
  test("categories: any member lists the org's own categories A→Z; org B sees only its own", async ({ as, url, run, orgB }) => {
    const cats = (await ok<{ categories: Category[] }>(await as.architect.get(url("/component-categories")))).categories;
    expect(cats.length).toBeGreaterThan(0);
    for (const c of cats) expect(c.organizationId).toBe(run.testOrg.id);
    expect(cats.map((c) => c.name)).toEqual([...cats.map((c) => c.name)].sort((a, b) => a.localeCompare(b)));
    const glass = (await listTypes(as.admin, run.testOrg.slug)).find((t) => t.code === "GLASS")!;
    expect(cats.map((c) => c.id)).toContain(glass.categoryId);
    const bCats = (await ok<{ categories: Category[] }>(await orgB.get(orgApi(run.orgB.slug, "/component-categories")))).categories;
    for (const c of bCats) expect(c.organizationId).toBe(run.orgB.id);
    expect(bCats.map((c) => c.id).filter((id) => cats.some((c) => c.id === id))).toEqual([]);
  });

  test("component types: every role gets the same palette (GLASS, DOOR, … with fieldsSchema), in sortOrder order", async ({ as, run, orgB }) => {
    const admin = await listTypes(as.admin, run.testOrg.slug);
    expect(admin.map((t) => t.code)).toEqual(expect.arrayContaining(["GLASS", "DOOR"]));
    for (const t of admin) {
      expect(t.organizationId).toBe(run.testOrg.id);
      expect(t.category).toMatchObject({ id: t.categoryId, organizationId: run.testOrg.id });
      expect(Array.isArray(t.fieldsSchema)).toBe(true);
      for (const fld of t.fieldsSchema) expect(fld).toMatchObject({ key: expect.any(String), label: expect.any(String), type: expect.any(String) });
      expect(t).toHaveProperty("fieldOptionsConfig");
    }
    const glass = admin.find((t) => t.code === "GLASS")!;
    expect(glass.fieldsSchema.length).toBeGreaterThan(0);
    // sortOrder ascending, code as the tie-break
    const order = [...admin].sort((a, b) => a.sortOrder - b.sortOrder || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    expect(admin.map((t) => t.id)).toEqual(order.map((t) => t.id));

    for (const role of ["member", "distributor", "architect"] as const) {
      expect((await listTypes(as[role], run.testOrg.slug)).map((t) => t.id), role).toEqual(admin.map((t) => t.id));
    }
    // Batch 8 review: the opt-in (it carries the org's active inventory codes) needs MANAGE_FEATURES; the plain list does not
    for (const role of ["distributor", "architect"] as const) {
      await rejected(await as[role].get(`${orgApi(run.testOrg.slug, "/component-types")}?include=inventoryLinkIssues`), 403, /MANAGE_FEATURES|permission/i);
    }
    expect((await listTypesWithIssues(as.admin, run.testOrg.slug)).length).toBe(admin.length);
    const b = await listTypes(orgB, run.orgB.slug);
    expect(b.map((t) => t.id).filter((id) => admin.some((t) => t.id === id))).toEqual([]);
  });

  test("GET by id and field-values GET return the same row as the list (DOOR)", async ({ as, url, run }) => {
    const id = await testOrgTypeId({ run, as }, "DOOR");
    // by-id always carries inventoryLinkIssues; the list does only with ?include=inventoryLinkIssues (Stage 35 B6)
    const fromList = (await listTypesWithIssues(as.admin, run.testOrg.slug)).find((t) => t.id === id);
    const one = (await ok<{ componentType: CT }>(await as.admin.get(url(`/component-types/${id}`)))).componentType;
    const fv = (await ok<{ componentType: CT }>(await as.admin.get(url(`/component-types/${id}/field-values`)))).componentType;
    expect(one).toEqual(withoutLinkCodes(fromList));
    expect(fv).toEqual(withoutLinkCodes(fromList));
  });

  test("cascading-dropdown contract: GLASS and DOOR are fully configured; a dependent field's valueMap is keyed by its parent's values", async ({ as, run }) => {
    const types = await listTypes(as.admin, run.testOrg.slug);
    for (const code of ["GLASS", "DOOR"]) {
      const t = types.find((x) => x.code === code)!;
      expect(t.fieldOptionsConfig, `${code} has an org config`).toBeTruthy();
      expect(t.fieldsSchema.some((f) => f.dependsOn), `${code} has at least one dependent field`).toBe(true);
      expectCascadeContract(t, true);
    }
  });
});

test.describe("catalog: Test-Org writes (shared state, locked + reverted)", () => {
  // Restores a DOOR rename whose in-test revert never ran (timeout); reports what it cannot restore.
  test.afterAll(async () => {
    await restorePendingRenames();
  });

  test("field-values PUT → GET round-trip on DOOR (identity write: the exact current config is PUT back)", async ({ as, url, run }) => {
    await withTestOrgConfigLock(run, async () => {
      const id = await testOrgTypeId({ run, as }, "DOOR");
      const path = url(`/component-types/${id}/field-values`);
      const read = async () => (await ok<{ componentType: CT }>(await as.admin.get(path))).componentType.fieldOptionsConfig;
      const write = async (v: unknown) => {
        const r = await as.admin.put(path, { data: { fieldOptionsConfig: v } });
        if (r.status() !== 200) throw new Error(`PUT DOOR field-values → HTTP ${r.status()} ${await r.text()}`);
      };
      const original = await read();
      expect(original).toBeTruthy();
      await withRecordedGlobalState(
        { key: `Test Org ComponentType DOOR (${id}).fieldOptionsConfig`, read, write },
        async () => {
          const r = await as.admin.put(path, { data: { fieldOptionsConfig: original } });
          const ct = (await ok<{ componentType: CT }>(r)).componentType;
          expect(ct.fieldOptionsConfig).toEqual(original);
          expect(ct.code).toBe("DOOR");
        },
        async () => {
          expect(await read()).toEqual(original);
          const listed = (await listTypes(as.member, run.testOrg.slug)).find((t) => t.id === id)!;
          expect(listed.fieldOptionsConfig).toEqual(original);
        },
        globalStateFailuresFile(run.storageDir),
      );
    });
  });

  test("PATCH renames DOOR (name trimmed; code/schema untouched); projects created meanwhile freeze the new label; then restored", async ({ as, f, url, run }) => {
    await withTestOrgConfigLock(run, async () => {
      const id = await testOrgTypeId({ run, as }, "DOOR");
      const path = url(`/component-types/${id}`);
      const readRow = async () => (await ok<{ componentType: CT }>(await as.admin.get(path))).componentType;
      const writeName = async (name: unknown) => {
        const r = await as.admin.patch(path, { data: { name } });
        if (r.status() !== 200) throw new Error(`PATCH DOOR name → HTTP ${r.status()} ${await r.text()}`);
      };
      const before = await readRow();
      const temp = `${run.prefix}DOOR-renamed`;
      const doorIn = async (projectId: string) => (await readConfigSnapshot(projectId))!.componentTypes.find((t) => t.code === "DOOR")!;
      const key = `Test Org ComponentType DOOR (${id}).name`;
      // afterAll safety net in case this test times out inside the window (never for a stuck rgr- name)
      if (!/^rgr-/.test(before.name)) pending.set({ key, typeId: id, original: before.name, temp });
      await withRecordedGlobalState(
        { key, read: async () => (await readRow()).name, write: writeName },
        async () => {
          const r = await as.admin.patch(path, { data: { name: `   ${temp}   ` } });
          const ct = (await ok<{ componentType: CT }>(r)).componentType;
          expect(ct).toMatchObject({ id, name: temp, code: "DOOR", categoryId: before.categoryId, active: before.active, sortOrder: before.sortOrder });
        },
        async () => {
          const now = await readRow();
          expect(now).toEqual({ ...before, name: temp, updatedAt: expect.any(String) });
          expect((await listTypes(as.architect, run.testOrg.slug)).find((t) => t.id === id)!.name).toBe(temp);
          const p = await f.project();
          expect((await doorIn(p.id)).name).toBe(temp);
        },
        globalStateFailuresFile(run.storageDir),
        { forbidOriginal: /^rgr-/ },
      );
      pending.clear(id);
      const after = await readRow();
      expect(after).toEqual({ ...before, updatedAt: expect.any(String) });
    });
  });
});

test.describe("catalog: create / edit / field values (throwaway org B)", () => {
  test("POST creates a type: code trimmed + upper-cased, name trimmed, active defaults true, sortOrder appended; invisible to the Test Org", async ({ as, url, run, orgB }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const maxBefore = Math.max(-1, ...(await listTypes(orgB, run.orgB.slug)).map((t) => t.sortOrder));
    const categoryId = await firstCategoryId(orgB, run.orgB.slug);
    const raw = `  rgr${tag()} `;
    const name = `${run.prefix}ct-${tag()}`;
    const ct = (await ok<{ componentType: CT }>(await orgB.post(B("/component-types"), { data: { code: raw, name: ` ${name} `, categoryId, fieldsSchema: CASCADE } }), 201)).componentType;
    expect(ct).toMatchObject({ code: raw.trim().toUpperCase(), name, categoryId, active: true, organizationId: run.orgB.id, fieldsSchema: CASCADE });
    expect(ct.sortOrder).toBeGreaterThan(maxBefore);

    const listed = (await listTypesWithIssues(orgB, run.orgB.slug)).find((t) => t.id === ct.id)!;
    expect(listed).toMatchObject({ code: ct.code, fieldOptionsConfig: null, category: { id: categoryId } });
    expect(listed.fieldsSchema.map((x) => x.key)).toEqual(CASCADE.map((x) => x.key));
    const one = (await ok<{ componentType: CT }>(await orgB.get(B(`/component-types/${ct.id}`)))).componentType;
    expect(one).toEqual(withoutLinkCodes(listed));

    await rejected(await as.admin.get(url(`/component-types/${ct.id}`)), 404, "Component type not found");
    expect((await listTypes(as.admin, run.testOrg.slug)).map((t) => t.id)).not.toContain(ct.id);

    const inactive = await mkBType({ run, orgB }, "not-an-array", { active: false });
    expect(inactive).toMatchObject({ active: false, fieldsSchema: [] }); // a non-array fieldsSchema is stored as []
  });

  test("POST / PATCH refuse the other org's category (FK-injection guard); PATCH unknown category → 404", async ({ run, orgB, as }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const testCat = await firstCategoryId(as.admin, run.testOrg.slug);
    await rejected(
      await orgB.post(B("/component-types"), { data: { code: newCode(), name: `${run.prefix}ct-x`, categoryId: testCat, fieldsSchema: [] } }),
      400,
      "Category not found or access denied",
    );
    const ct = await mkBType({ run, orgB });
    // the route maps the DAL's "not found" to 404 on PATCH (400 on POST)
    await rejected(await orgB.patch(B(`/component-types/${ct.id}`), { data: { categoryId: testCat } }), 404, "Category not found or access denied");
    await rejected(await orgB.patch(B(`/component-types/${ct.id}`), { data: { categoryId: GHOST } }), 404, "Category not found or access denied");
    expect((await ok<{ componentType: CT }>(await orgB.get(B(`/component-types/${ct.id}`)))).componentType.categoryId).toBe(ct.categoryId);
  });

  test("PATCH is partial; a taken code → 409; code is upper-cased; active can be toggled on a type outside the formula set", async ({ run, orgB }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const a = await mkBType({ run, orgB });
    const b = await mkBType({ run, orgB });
    const p1 = (await ok<{ componentType: CT }>(await orgB.patch(B(`/component-types/${a.id}`), { data: { name: `${a.name}-2` } }))).componentType;
    expect(p1).toMatchObject({ name: `${a.name}-2`, code: a.code, categoryId: a.categoryId, fieldsSchema: CASCADE, active: true, sortOrder: a.sortOrder });

    await rejected(await orgB.patch(B(`/component-types/${a.id}`), { data: { code: b.code.toLowerCase() } }), 409, "code already in use in this org");
    expect((await ok<{ componentType: CT }>(await orgB.get(B(`/component-types/${a.id}`)))).componentType.code).toBe(a.code);

    const fresh = newCode();
    const p2 = (await ok<{ componentType: CT }>(await orgB.patch(B(`/component-types/${a.id}`), { data: { code: ` ${fresh.toLowerCase()} `, active: false } }))).componentType;
    expect(p2).toMatchObject({ code: fresh, active: false });
  });

  test("formula-set guard (org B runs the same active set): GLASS cannot be deactivated, re-coded or lose a referenced field (409); nothing changes", async ({ run, orgB }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const id = await orgBTypeId({ run, orgB }, "GLASS");
    const before = (await ok<{ componentType: CT }>(await orgB.get(B(`/component-types/${id}`)))).componentType;
    const tail = /in formula set .+ v\d+, currently assigned to this organization\.$/;

    // if a probe is wrongly ACCEPTED, put org B's GLASS back before asserting (other workers' org-B probes use it)
    let leaked = false;
    const probe = async (data: Record<string, unknown>) => {
      const r = await orgB.patch(B(`/component-types/${id}`), { data });
      if (r.ok()) leaked = true;
      return r;
    };
    try {
      await rejected(await probe({ active: false }), 409, /^Cannot deactivate component type GLASS — it is slot "GLASS" in formula set .+ v\d+, currently assigned to this organization\.$/);
      const nc = newCode();
      await rejected(await probe({ code: nc }), 409, new RegExp(`^Cannot change the code of component type GLASS to ${nc} — it is slot "GLASS" ${tail.source}`));
      await rejected(await probe({ fieldsSchema: [] }), 409, new RegExp(`^Cannot remove or rename field "[^"]+" on component type GLASS — it is a (summary|formula) parameter referenced by slot "GLASS" ${tail.source}`));
    } finally {
      if (leaked) {
        const back = await orgB.patch(B(`/component-types/${id}`), { data: { code: before.code, active: before.active, fieldsSchema: before.fieldsSchema } });
        expect(back.status(), `restoring org B's GLASS after a leaked guard probe: ${await back.text()}`).toBe(200);
      }
    }

    expect((await ok<{ componentType: CT }>(await orgB.get(B(`/component-types/${id}`)))).componentType).toEqual(before);
  });

  test("field-values PUT → GET round-trip with a 3-level cascade; values trimmed, blanks dropped; whole-blob replace; {} clears", async ({ run, orgB, as, url }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const ct = await mkBType({ run, orgB });
    const fv = B(`/component-types/${ct.id}/field-values`);
    expect((await ok<{ componentType: CT }>(await orgB.get(fv))).componentType.fieldOptionsConfig).toBeNull(); // never configured

    const put = await orgB.put(fv, {
      data: {
        fieldOptionsConfig: {
          frame: { options: [" Alu ", "Steel", "", "  "] },
          finish: { valueMap: { Alu: ["Matt", " Gloss "], Steel: ["Raw", ""] } },
          edge: { valueMap: { Matt: ["Round"], Gloss: ["Flat"], Raw: ["Flat", "Round"] } },
        },
      },
    });
    const stored: Config = {
      frame: { options: ["Alu", "Steel"] },
      finish: { valueMap: { Alu: ["Matt", "Gloss"], Steel: ["Raw"] } },
      edge: { valueMap: { Matt: ["Round"], Gloss: ["Flat"], Raw: ["Flat", "Round"] } },
    };
    const echoed = (await ok<{ componentType: CT }>(put)).componentType;
    expect(echoed).toMatchObject({ id: ct.id, code: ct.code, fieldOptionsConfig: stored });
    const got = (await ok<{ componentType: CT }>(await orgB.get(fv))).componentType;
    expect(got.fieldOptionsConfig).toEqual(stored);
    expectCascadeContract(got, true);
    expect((await listTypes(orgB, run.orgB.slug)).find((t) => t.id === ct.id)!.fieldOptionsConfig).toEqual(stored);
    // the Test Org never sees it
    await rejected(await as.admin.get(url(`/component-types/${ct.id}/field-values`)), 404, "Component type not found");

    // whole-blob replace: entries not sent are gone
    const replaced = (await ok<{ componentType: CT }>(await orgB.put(fv, { data: { fieldOptionsConfig: { frame: { options: ["Wood"] } } } }))).componentType;
    expect(replaced.fieldOptionsConfig).toEqual({ frame: { options: ["Wood"] } });

    // {} clears every value (the config row stays, so it reads back as {} rather than null)
    const cleared = (await ok<{ componentType: CT }>(await orgB.put(fv, { data: { fieldOptionsConfig: {} } }))).componentType;
    expect(cleared.fieldOptionsConfig).toEqual({});
  });

  test("field-values PUT validation: each malformed payload → 400 with its exact message; nothing is written", async ({ run, orgB }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const ct = await mkBType({ run, orgB });
    const fv = B(`/component-types/${ct.id}/field-values`);
    const base: Config = { frame: { options: ["Alu"] }, finish: { valueMap: { Alu: ["Matt"] } } };
    await ok(await orgB.put(fv, { data: { fieldOptionsConfig: base } }));

    const cases: [string, Record<string, unknown>, string][] = [
      ["unknown key", { nope: { options: [] } }, 'Unknown field key "nope" — not present in this ComponentType\'s fieldsSchema.'],
      ["a text field", { note: { options: ["x"] } }, 'Field "note" is type "field" — only dropdown/radio fields accept configured values.'],
      ["a checkbox field", { flag: { options: ["x"] } }, 'Field "flag" is type "checkbox" — only dropdown/radio fields accept configured values.'],
      ["entry not an object", { frame: ["Alu"] }, 'Field "frame": entry must be an object.'],
      ["dependsOn in an entry", { frame: { options: ["Alu"], dependsOn: "finish" } }, 'Field "frame": "dependsOn" cannot be set from this endpoint — the dependency wiring is authored by SuperAdmin only.'],
      ["flat field sent as valueMap", { frame: { valueMap: { x: ["y"] } } }, 'Field "frame": expected an "options" array of strings.'],
      ["flat field with a non-string option", { frame: { options: ["Alu", 3] } }, 'Field "frame": expected an "options" array of strings.'],
      ["dependent field sent as options", { finish: { options: ["Matt"] } }, 'Field "finish" depends on "frame" — expected a "valueMap" object keyed by the parent field\'s values.'],
      ["valueMap value not an array", { frame: { options: ["Alu"] }, finish: { valueMap: { Alu: "Matt" } } }, 'Field "finish": valueMap["Alu"] must be an array of strings.'],
      ["valueMap key not a parent value", { frame: { options: ["Alu"] }, finish: { valueMap: { Wood: ["Matt"] } } }, 'Field "finish": valueMap key "Wood" is not one of "frame"\'s currently configured values.'],
      [
        "grandchild keyed by a value its parent does not offer",
        { frame: { options: ["Alu"] }, finish: { valueMap: { Alu: ["Matt"] } }, edge: { valueMap: { Gloss: ["Flat"] } } },
        'Field "edge": valueMap key "Gloss" is not one of "finish"\'s currently configured values.',
      ],
    ];
    for (const [what, cfg, msg] of cases) {
      const r = await orgB.put(fv, { data: { fieldOptionsConfig: cfg } });
      expect(r.status(), `${what}: ${await r.text()}`).toBe(400);
      expect(await r.json(), what).toEqual({ error: msg });
    }
    expect((await ok<{ componentType: CT }>(await orgB.get(fv))).componentType.fieldOptionsConfig).toEqual(base);

    // documented leniency: the parent-key check only runs when the parent's entry is in the same payload
    const lenient = (await ok<{ componentType: CT }>(await orgB.put(fv, { data: { fieldOptionsConfig: { finish: { valueMap: { Wood: ["Matt"] } } } } }))).componentType;
    expect(lenient.fieldOptionsConfig).toEqual({ finish: { valueMap: { Wood: ["Matt"] } } });
  });

  test("cross-tenant from org B's side: GET / PATCH / PUT on a Test-Org type through org B's slug → 404; the Test-Org type is untouched", async ({ as, url, run, orgB }) => {
    const id = await testOrgTypeId({ run, as }, "GLASS");
    const before = (await ok<{ componentType: CT }>(await as.admin.get(url(`/component-types/${id}/field-values`)))).componentType;
    const B = (p: string) => orgApi(run.orgB.slug, p);
    await rejected(await orgB.get(B(`/component-types/${id}`)), 404, "Component type not found");
    await rejected(await orgB.get(B(`/component-types/${id}/field-values`)), 404, "Component type not found");
    // harmless bodies (a no-op active:true; the type's own current values) in case tenancy ever leaks
    await rejected(await orgB.patch(B(`/component-types/${id}`), { data: { active: true } }), 404, "ComponentType not found or access denied");
    await rejected(await orgB.put(B(`/component-types/${id}/field-values`), { data: { fieldOptionsConfig: before.fieldOptionsConfig } }), 404, "Component type not found");
    const after = (await ok<{ componentType: CT }>(await as.admin.get(url(`/component-types/${id}/field-values`)))).componentType;
    // name excluded: projects.spec.ts may rename GLASS concurrently
    expect({ ...after, name: "", updatedAt: "" }).toEqual({ ...before, name: "", updatedAt: "" });
  });

  // Stage 31 S31-8: the ORG-side create/PATCH run the same fieldsSchema gate as the SuperAdmin routes
  // (checkFieldsSchemaForWrite): junk entries, `options` keys and a dangling `dependsOn` are 400, nothing stored.
  test("org POST / PATCH validate fieldsSchema (junk entries, options keys, dependsOn to a missing key → 400; nothing stored)", async ({ run, orgB }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const categoryId = await firstCategoryId(orgB, run.orgB.slug);
    const post = (fieldsSchema: unknown) =>
      orgB.post(B("/component-types"), { data: { code: newCode(), name: `${run.prefix}ct-${tag()}`, categoryId, fieldsSchema } });
    const before = (await listTypes(orgB, run.orgB.slug)).length;
    await rejected(await post([{ bogus: 1 }]), 400, 'Field "#1": unknown type "undefined".');
    await rejected(await post([{ key: "a", label: "A", type: "dropdown", required: false, basic: true, options: ["x"] }]), 400, /"options" is no longer accepted here/);
    await rejected(await post([{ key: "a", label: "A", type: "dropdown", required: false, basic: true, dependsOn: "nope" }]), 400, 'Field "A": dependsOn references unknown field key "nope".');
    // Stage 35 S35-2 / G0-a: showWhen is one { field, in[] } controller (earlier dropdown/radio); inventoryLinked only on dropdown/radio
    const sw = (showWhen: unknown, extra: Record<string, unknown> = {}) => [
      { key: "a", label: "A", type: "dropdown", required: false, basic: true, ...extra },
      { key: "b", label: "B", type: "field", required: false, basic: true, showWhen },
    ];
    await rejected(await post(sw({ field: "zz", in: ["x"] })), 400, /showWhen references unknown field key "zz"/);
    await rejected(await post(sw({ field: "b", in: ["x"] })), 400, /showWhen cannot reference the field itself/);
    await rejected(await post(sw({ field: "a", in: [] })), 400, /showWhen\.in must be a non-empty array/);
    await rejected(await post(sw({ field: "a", in: ["x"], and: { field: "a", in: ["y"] } })), 400, /exactly one controller/);
    await rejected(await post(sw([{ field: "a", in: ["x"] }])), 400, /"showWhen" must be an object/);
    await rejected(await post([{ key: "a", label: "A", type: "field", required: false, basic: true, inventoryLinked: true }]), 400, /"inventoryLinked" is only valid on dropdown\/radio/);
    // Stage 35 G0-e: a dependsOn child of a gated parent needs a showWhen on the parent, or on its controller with an `in` subset
    const gp = (child: Record<string, unknown>) => [
      { key: "a", label: "A", type: "dropdown", required: false, basic: true },
      { key: "g", label: "G", type: "dropdown", required: false, basic: true, showWhen: { field: "a", in: ["x", "y"] } },
      { key: "c", label: "C", type: "dropdown", required: false, basic: true, dependsOn: "g", ...child },
    ];
    await rejected(await post(gp({})), 400, /Field "C": its dependsOn parent "g" is only shown when "a"/);
    await rejected(await post(gp({ showWhen: { field: "a", in: ["x", "z"] } })), 400, /its dependsOn parent "g"/);
    expect((await listTypes(orgB, run.orgB.slug)).length).toBe(before);
    // review-b2-1 MINOR 1: org POST also ACCEPTS a valid showWhen / inventoryLinked, stores it and returns it
    // (`inventoryLinked: false` is stored absent, S35-1)
    const gatedPost = sw({ field: "a", in: ["x", "y"] }, { inventoryLinked: true });
    const posted = (await ok<{ componentType: CT }>(await post(gatedPost), 201)).componentType;
    expect(posted.fieldsSchema).toEqual(gatedPost);
    expect((await listTypes(orgB, run.orgB.slug)).find((t) => t.id === posted.id)!.fieldsSchema).toEqual(gatedPost);
    const unlinked = (await ok<{ componentType: CT }>(await post(sw({ field: "a", in: ["x"] }, { inventoryLinked: false })), 201)).componentType;
    expect(unlinked.fieldsSchema).toEqual(sw({ field: "a", in: ["x"] }));

    const ct = await mkBType({ run, orgB });
    const rewired = CASCADE.map((f) => (f.key === "finish" ? { ...f, dependsOn: "doesNotExist" } : f));
    await rejected(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: rewired } }), 400, 'Field "Finish": dependsOn references unknown field key "doesNotExist".');
    await rejected(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: [{ ...CASCADE[0], options: ["Alu"] }] } }), 400, /"options" is no longer accepted here/);
    const stored = (await listTypes(orgB, run.orgB.slug)).find((t) => t.id === ct.id)!;
    expect(stored.fieldsSchema.find((f) => f.key === "finish")!.dependsOn).toBe("frame");
    await rejected(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: sw({ field: "b", in: ["x"] }) } }), 400, /showWhen cannot reference the field itself/);
    // a valid showWhen / inventoryLinked is accepted, stored and returned (Stage 35)
    const gated = sw({ field: "a", in: ["x", "y"] }, { inventoryLinked: true });
    const stored35 = (await ok<{ componentType: CT }>(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: gated } }))).componentType;
    expect(stored35.fieldsSchema).toEqual(gated);
    expect((await listTypes(orgB, run.orgB.slug)).find((t) => t.id === ct.id)!.fieldsSchema).toEqual(gated);
    // Stage 36 S36-1/S36-2 (org PATCH + POST): productSpec only on dropdown/radio, boolean, flagged child needs a flagged parent
    const ps = (extra: Record<string, unknown>, childExtra: Record<string, unknown> = {}) => [
      { key: "a", label: "Glass type", type: "dropdown", required: false, basic: true, ...extra },
      { key: "b", label: "Thickness", type: "dropdown", required: false, basic: true, ...childExtra },
    ];
    await rejected(await post([{ key: "a", label: "A", type: "field", required: false, basic: true, productSpec: true }]), 400, /"productSpec" is only valid on dropdown\/radio/);
    await rejected(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: ps({ productSpec: "yes" }) } }), 400, /"productSpec" must be a boolean/);
    await rejected(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: ps({}, { dependsOn: "a", productSpec: true }) } }), 400, /"Thickness": a Product spec field that depends on "Glass type"/);
    // accepted (flagged parent, and a showWhen on a non-spec controller, O-2), stored and returned; `false` is stored absent
    const specSchema = [
      { key: "c", label: "Category", type: "dropdown", required: false, basic: true },
      { key: "a", label: "Glass type", type: "dropdown", required: false, basic: true, productSpec: true, showWhen: { field: "c", in: ["Partition"] } },
      { key: "b", label: "Thickness", type: "dropdown", required: false, basic: true, dependsOn: "a", productSpec: true, showWhen: { field: "a", in: ["x"] } }, // G0-e: a child of a gated parent needs a showWhen
    ];
    const storedSpec = (await ok<{ componentType: CT }>(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: specSchema } }))).componentType;
    expect(storedSpec.fieldsSchema).toEqual(specSchema);
    expect((await listTypes(orgB, run.orgB.slug)).find((t) => t.id === ct.id)!.fieldsSchema).toEqual(specSchema);
    const specOff = (await ok<{ componentType: CT }>(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: ps({ productSpec: false }) } }))).componentType;
    expect(specOff.fieldsSchema.map((f) => Object.prototype.hasOwnProperty.call(f, "productSpec"))).toEqual([false, false]);
    const specPosted = (await ok<{ componentType: CT }>(await post(ps({ productSpec: true })), 201)).componentType;
    expect(specPosted.fieldsSchema).toEqual(ps({ productSpec: true }));
    // a valid schema (and a PATCH without fieldsSchema) still works
    await ok(await orgB.patch(B(`/component-types/${ct.id}`), { data: { fieldsSchema: CASCADE } }));
    await ok(await orgB.patch(B(`/component-types/${ct.id}`), { data: { active: true } }));
  });

  // Stage 35 S35-7/S35-8 (Batch 5): the Catalog read lists, per inventoryLinked field, the producible values that
  // have no ACTIVE same-type InventoryItem. Org B only (throwaway), so no shared Test-Org data is touched.
  test("component-types GET ?include=inventoryLinkIssues carries inventoryLinkIssues (absent without the flag): inactive / other-type / NULL-type items count as missing; fixing each clears it; list = by-id = field-values", async ({ run, orgB }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const sfx = tag();
    const [c1, c2, c3, c4, plainCode] = ["c1", "c2", "c3", "c4", "pl"].map((k) => `${run.prefix}lnk-${k}-${sfx}`);
    const fields: Field[] = [
      { key: "kind", label: "Kind", type: "dropdown", required: true, basic: true },
      // the B branch is hidden-only (showWhen kind in [A]); it is still producible, so it is still checked
      { key: "code", label: "Code", type: "dropdown", required: true, basic: true, dependsOn: "kind", inventoryLinked: true, showWhen: { field: "kind", in: ["A"] } },
      { key: "plain", label: "Plain", type: "dropdown", required: false, basic: false },
      { key: "note", label: "Note", type: "field", required: false, basic: false },
    ];
    const ct = await mkBType({ run, orgB }, fields);
    const other = await mkBType({ run, orgB }, CASCADE);
    const config: Config = {
      kind: { options: ["A", "B"] },
      code: { valueMap: { A: [c1, c2, c3], B: [c4, c1] } },
      plain: { options: [plainCode] },
    };
    await ok(await orgB.put(B(`/component-types/${ct.id}/field-values`), { data: { fieldOptionsConfig: config } }));

    // no item exists yet: every producible value is missing (A branch, then the B branch's new value; c1 once).
    // (A valueMap key the parent cannot produce is refused at write time, so an unreachable branch cannot be stored.)
    // opt-in (review-b5-1 MINOR): the plain list (layout palette, Inventory page) pays no extra read and has no such key
    expect((await listTypes(orgB, run.orgB.slug)).find((x) => x.id === ct.id)).not.toHaveProperty("inventoryLinkIssues");
    const first = (await listTypesWithIssues(orgB, run.orgB.slug)).find((x) => x.id === ct.id) as CT & { inventoryLinkIssues: Record<string, string[]> };
    expect(first.inventoryLinkIssues).toEqual({ code: [c1, c2, c3, c4] });
    expect((first as unknown as { inventoryLinkCodes: string[] }).inventoryLinkCodes).toEqual([]); // Batch 8: no active same-type item yet

    const mkItem = async (code: string, over: Record<string, unknown>) =>
      (await ok<{ item: { id: string } }>(await orgB.post(B("/inventory"), { data: { code, name: `${code} n`, measurementUnit: "pieces", ...over } }), 201)).item.id;
    await mkItem(c1, { componentTypeId: ct.id });
    const inactiveId = await mkItem(c2, { componentTypeId: ct.id, active: false });
    await mkItem(c3, { componentTypeId: other.id });
    const nullTypeId = await mkItem(c4, {});
    await mkItem(plainCode, {}); // not linked: never checked

    const issuesOf = async () => {
      const t = (await listTypesWithIssues(orgB, run.orgB.slug)).find((x) => x.id === ct.id) as CT & { inventoryLinkIssues: Record<string, string[]> };
      return t.inventoryLinkIssues;
    };
    expect(await issuesOf()).toEqual({ code: [c2, c3, c4] }); // c1 is present once (also under B), in branch order
    // Batch 8: the list carries the ACTIVE same-type codes (so the editor can flag an unsaved value); inactive / other-type / NULL-type are absent
    const withCodes = (await listTypesWithIssues(orgB, run.orgB.slug)).find((x) => x.id === ct.id) as unknown as { inventoryLinkCodes: string[] };
    expect(withCodes.inventoryLinkCodes).toEqual([c1]);
    expect((await listTypes(orgB, run.orgB.slug)).find((x) => x.id === ct.id)).not.toHaveProperty("inventoryLinkCodes");

    for (const read of [
      (await ok<{ componentType: CT }>(await orgB.get(B(`/component-types/${ct.id}`)))).componentType,
      (await ok<{ componentType: CT }>(await orgB.get(B(`/component-types/${ct.id}/field-values`)))).componentType,
    ]) {
      expect((read as CT & { inventoryLinkIssues: unknown }).inventoryLinkIssues).toEqual({ code: [c2, c3, c4] });
    }
    // a type with no linked field answers {}
    expect(((await listTypesWithIssues(orgB, run.orgB.slug)).find((x) => x.id === other.id) as CT & { inventoryLinkIssues: unknown }).inventoryLinkIssues).toEqual({});

    await ok(await orgB.patch(B(`/inventory/${nullTypeId}`), { data: { componentTypeId: ct.id } }));
    expect(await issuesOf()).toEqual({ code: [c2, c3] });
    await ok(await orgB.patch(B(`/inventory/${inactiveId}`), { data: { active: true } }));
    expect(await issuesOf()).toEqual({ code: [c3] });
  });

  // Stage 37 B2 (Q1, Q-D27, API AC5): a linked field with Matches rows is a combination field; a combination covered
  // only by an item with an extra non-linked row (Film) is reported; covered by a plain item it is not. Org B only.
  test("component-types ?include=inventoryLinkIssues carries inventoryCombinationIssues: a film-only item does not cover a combination, a plain item does; combination fields leave the per-code issues", async ({ run, orgB }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const sfx = tag();
    const fields: Field[] = [
      { key: "grade", label: "Grade", type: "dropdown", required: true, basic: true, inventoryLinked: true },
      { key: "size", label: "Size", type: "dropdown", required: true, basic: true, dependsOn: "grade", inventoryLinked: true },
      { key: "hinge", label: "Hinge", type: "dropdown", required: false, basic: false, inventoryLinked: true },
      { key: "film", label: "Film", type: "checkbox", required: false, basic: false },
    ];
    const ct = await mkBType({ run, orgB }, fields);
    const hingeCode = `${run.prefix}cmb-h-${sfx}`;
    const config: Config = {
      grade: { options: ["G1", "G2"] },
      size: { valueMap: { G1: ["S1"], G2: ["S2"] } },
      hinge: { options: [hingeCode] },
    };
    await ok(await orgB.put(B(`/component-types/${ct.id}/field-values`), { data: { fieldOptionsConfig: config } }));
    type Row = CT & { inventoryLinkIssues: Record<string, string[]>; inventoryCombinationIssues: Array<Record<string, string>>; inventoryMatchLinkedKeys: string[] };
    const read = async () => (await listTypesWithIssues(orgB, run.orgB.slug)).find((x) => x.id === ct.id) as Row;
    const mkItem = async (suffix: string, attributes: Record<string, string>) =>
      (await ok<{ item: { id: string } }>(
        await orgB.post(B("/inventory"), { data: { code: `${run.prefix}cmb-${suffix}-${sfx}`, name: "n", measurementUnit: "m²", componentTypeId: ct.id, attributes } }),
        201,
      )).item.id;

    // no rows anywhere: every linked field is a code field, no combination issue
    const before = await read();
    expect(before.inventoryMatchLinkedKeys).toEqual([]);
    expect(before.inventoryCombinationIssues).toEqual([]);
    expect(Object.keys(before.inventoryLinkIssues).sort()).toEqual(["grade", "hinge", "size"]);

    // one item with rows covers G1/S1; G2/S2 is uncovered; grade and size are now combination fields (not code fields)
    await mkItem("a", { grade: "G1", size: "S1" });
    const afterA = await read();
    expect(afterA.inventoryMatchLinkedKeys.sort()).toEqual(["grade", "size"]);
    expect(afterA.inventoryCombinationIssues).toEqual([{ grade: "G2", size: "S2" }]);
    expect(afterA.inventoryLinkIssues).toEqual({ hinge: [hingeCode] }); // the per-code check is unchanged for a code field

    // an item whose rows include Film (not a linked field) does not cover the combination
    await mkItem("film", { grade: "G2", size: "S2", film: "Yes" });
    expect((await read()).inventoryCombinationIssues).toEqual([{ grade: "G2", size: "S2" }]);

    // a plain item covers it
    await mkItem("plain", { grade: "G2", size: "S2" });
    expect((await read()).inventoryCombinationIssues).toEqual([]);

    // by-id carries the same combination data (list = by-id)
    const one = (await ok<{ componentType: Row }>(await orgB.get(B(`/component-types/${ct.id}`)))).componentType;
    expect(one.inventoryCombinationIssues).toEqual([]);
    expect(one.inventoryMatchLinkedKeys.sort()).toEqual(["grade", "size"]);
  });

  // Stage 42a B0 (AC3): with the org's active formula set declaring materialMatch.exactKeys for the type, an item
  // with a SUBSET of the keys no longer covers a combination (list and by-id); without an assigned exactKeys set the
  // result is today's. Org B only: its own type and set (rgr- names, ledgered), the set assigned through
  // withRecordedGlobalState and reverted; no project is pinned to it, so the Cleaner can delete it.
  test("inventoryCombinationIssues honours the active set's exactKeys: a subset item stops covering; no exactKeys keeps today's result", async ({ run, orgB, sa, ledger }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const sfx = tag();
    const fields: Field[] = [
      { key: "grade", label: "Grade", type: "dropdown", required: true, basic: true, inventoryLinked: true },
      { key: "size", label: "Size", type: "dropdown", required: true, basic: true, dependsOn: "grade", inventoryLinked: true },
    ];
    const ct = await mkBType({ run, orgB }, fields);
    await ok(await orgB.put(B(`/component-types/${ct.id}/field-values`), {
      data: { fieldOptionsConfig: { grade: { options: ["G1", "G2"] }, size: { valueMap: { G1: ["S1"], G2: ["S2"] } } } satisfies Config },
    }));
    const mkItem = async (suffix: string, attributes: Record<string, string>) =>
      ok<{ item: { id: string } }>(await orgB.post(B("/inventory"), { data: { code: `${run.prefix}ek-${suffix}-${sfx}`, name: "n", measurementUnit: "m²", componentTypeId: ct.id, attributes } }), 201);
    await mkItem("full", { grade: "G1", size: "S1" });
    await mkItem("sub", { grade: "G2" }); // grade only: covers G2/S2 under the Stage 37 rule

    type Row = CT & { inventoryCombinationIssues: Array<Record<string, string>> };
    const fromList = async () => (await listTypesWithIssues(orgB, run.orgB.slug)).find((x) => x.id === ct.id) as Row;
    const fromId = async () => (await ok<{ componentType: Row }>(await orgB.get(B(`/component-types/${ct.id}`)))).componentType;
    // baseline: org B's active set has no exactKeys for this type's code
    expect((await fromList()).inventoryCombinationIssues).toEqual([]);
    expect((await fromId()).inventoryCombinationIssues).toEqual([]);

    const body = {
      schemaVersion: 2,
      slots: { [ct.code]: { role: "glass", summaryParams: { glassType: "grade", thickness: "size" } } },
      formulas: [{ id: "pane", slot: ct.code, grain: "CELL", materialMatch: { itemType: ct.code, exactKeys: ["grade", "size"] }, unit: "m²", quantity: "cell.widthMm * cell.heightMm / 1000000" }],
    };
    const setId = (await json<{ formulaSet: { id: string } }>(await postFormulaSet(sa, ledger, { name: `${run.prefix}fs-ek-${saTag()}`, body }), 201)).formulaSet.id;
    const spec = {
      key: `org ${run.orgB.slug}.activeFormulaSetId`,
      read: async () => (await listOrgs(sa)).find((o) => o.id === run.orgB.id)?.activeFormulaSetId ?? null,
      write: async (v: unknown) => {
        await expectStatus(await sa.patch(`${SA}/orgs/${run.orgB.id}`, { data: { formulaSetId: v } }), 200, "revert org B assignment");
      },
    };
    await withRecordedGlobalState(
      spec,
      async () => {
        await expectStatus(await sa.patch(`${SA}/orgs/${run.orgB.id}`, { data: { formulaSetId: setId } }), 200, "assign the exactKeys set to org B");
      },
      async () => {
        expect((await fromList()).inventoryCombinationIssues).toEqual([{ grade: "G2", size: "S2" }]);
        expect((await fromId()).inventoryCombinationIssues).toEqual([{ grade: "G2", size: "S2" }]);
        const exact = (await mkItem("exact", { size: "S2", grade: "G2" })).item.id; // exactly both keys: covers
        expect((await fromList()).inventoryCombinationIssues).toEqual([]);
        expect((await fromId()).inventoryCombinationIssues).toEqual([]);
        await ok(await orgB.patch(B(`/inventory/${exact}`), { data: { active: false } })); // inactive covers nothing
        expect((await fromList()).inventoryCombinationIssues).toEqual([{ grade: "G2", size: "S2" }]);
      },
      globalStateFailuresFile(run.storageDir),
    );
    expect(await spec.read()).toBe(run.formulaSetId);
    // back on the seeded set (no exactKeys for this type): the subset item covers again, same as the baseline
    expect((await fromList()).inventoryCombinationIssues).toEqual([]);
  });

  // Stage 31 S31-10: POST with a code the org already has maps the P2002 to 409 (was a 500, backlog).
  test("POST with a duplicate code → 409 (Code already in use in this organization); no second row", async ({ run, orgB }) => {
    const a = await mkBType({ run, orgB });
    const categoryId = await firstCategoryId(orgB, run.orgB.slug);
    const r = await orgB.post(orgApi(run.orgB.slug, "/component-types"), {
      data: { code: a.code.toLowerCase(), name: `${run.prefix}ct-dup`, categoryId, fieldsSchema: [] },
    });
    expect(r.status(), await r.text()).toBe(409);
    expect(await r.json()).toEqual({ error: "Code already in use in this organization" });
    expect((await listTypes(orgB, run.orgB.slug)).filter((t) => t.code === a.code)).toHaveLength(1);
  });
});
