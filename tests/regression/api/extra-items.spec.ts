/**
 * Other-section items API, Summary family (Stage 40 Batch 4; Stage 41 Batch 1: row-level routes replace the whole-list PUT, D1):
 * GET|POST /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items, PATCH|DELETE .../extra-items/[rowId],
 * GET .../extra-items/options.
 *
 * This file covers: role/tenancy matrix, store/retrieve, row rules, the Draft gate, the options read gate.
 * Tests that write Test Org item prices, and the quotation family (`.../quotation/other-items`), live in
 * quotations.spec.ts per the ONE-WORKER RULE.
 */
import { test, expect } from "../fixtures/test";
import { covers } from "../fixtures/covers";
import { registerNegatives, GHOST, type Ctx } from "./api-matrix";
import { foreignProjectId, createLedgered, distributorCompanyId, tag } from "./project-helpers";
import { body } from "./quotation-helpers";
import { rgrSetProjectStatus } from "../../e2e/db-helpers";

covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items");
covers("PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId]");
covers("DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId]");
covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/options");

// No RBAC gate on the Summary family (Q-D46): any org member can read/write.
// The matrix still tests: 401 anon, 403 cross-tenant, 404 unknown slug, 404/404 unknown/foreign id.
const P = async (c: Ctx) => (await c.f.project()).id;
const FREE = { kind: "FREE", name: "x", quantity: 1, unit: "pieces" };
registerNegatives([
  {
    // Stage 40 Batch 5 (Q-D65): the picker list. Same ownership filter as the writes; no permission gate.
    key: "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/options",
    method: "GET",
    path: async (c) => `/projects/${await P(c)}/extra-items/options`,
    unknownId: () => `/projects/${GHOST}/extra-items/options`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}/extra-items/options`,
  },
  {
    key: "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items",
    method: "GET",
    path: async (c) => `/projects/${await P(c)}/extra-items`,
    unknownId: () => `/projects/${GHOST}/extra-items`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}/extra-items`,
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items",
    method: "POST",
    path: async (c) => `/projects/${await P(c)}/extra-items`,
    body: () => FREE,
    unknownId: () => `/projects/${GHOST}/extra-items`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}/extra-items`,
    invalid: [
      { name: "price key on row", body: { ...FREE, price: "1.00" }, status: 400 },
      { name: "unitPrice is not a Summary field", body: { ...FREE, unitPrice: "1.00" }, status: 400 },
      { name: "unknown kind", body: { kind: "CUSTOM", name: "x", quantity: 1 }, status: 400 },
      { name: "no kind", body: { name: "x", quantity: 1, unit: "pieces" }, status: 400 },
      { name: "FREE missing name", body: { kind: "FREE", quantity: 1, unit: "pieces" }, status: 400 },
      { name: "FREE name too long", body: { ...FREE, name: "x".repeat(121) }, status: 400 },
      { name: "FREE unknown unit", body: { ...FREE, unit: "lightyears" }, status: 400 },
      { name: "FREE row missing unit", body: { kind: "FREE", name: "x", quantity: 1 }, status: 400 },
      { name: "FREE zero quantity", body: { ...FREE, quantity: 0 }, status: 400 },
      { name: "FREE negative quantity", body: { ...FREE, quantity: -2 }, status: 400 },
      { name: "FREE 4 decimals", body: { ...FREE, quantity: 1.0001 }, status: 400 },
      { name: "quantity as text", body: { ...FREE, quantity: "2" }, status: 400 },
      { name: "INVENTORY missing code", body: { kind: "INVENTORY", quantity: 1 }, status: 400 },
      { name: "INVENTORY zero quantity", body: { kind: "INVENTORY", code: "X", quantity: 0 }, status: 400 },
      { name: "non-UUID row id", body: { ...FREE, id: "not-a-uuid" }, status: 400 },
      { name: "an array body", body: [], status: 400 },
    ],
  },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId]",
    method: "PATCH",
    path: async (c) => `/projects/${await P(c)}/extra-items/${GHOST}`,
    body: () => ({ quantity: 2 }),
    unknownId: () => `/projects/${GHOST}/extra-items/${GHOST}`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}/extra-items/${GHOST}`,
    invalid: [
      { name: "{} (nothing to change)", body: {}, status: 400 },
      { name: "an array body", body: [], status: 400 },
      { name: "unknown field (code is never editable)", body: { code: "X" }, status: 400 },
      { name: "unknown field (kind is never editable)", body: { kind: "FREE" }, status: 400 },
      { name: "price key", body: { price: "1.00" }, status: 400 },
      { name: "unitPrice is not a Summary field", body: { unitPrice: "1.00" }, status: 400 },
      { name: "zero quantity", body: { quantity: 0 }, status: 400 },
      { name: "4 decimals", body: { quantity: 0.0005 }, status: 400 },
      { name: "empty name", body: { name: "  " }, status: 400 },
      { name: "name too long", body: { name: "x".repeat(121) }, status: 400 },
      { name: "unknown unit", body: { unit: "lightyears" }, status: 400 },
    ],
  },
  {
    key: "DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items/[rowId]",
    method: "DELETE",
    path: async (c) => `/projects/${await P(c)}/extra-items/${GHOST}`,
    unknownId: () => `/projects/${GHOST}/extra-items/${GHOST}`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}/extra-items/${GHOST}`,
  },
]);

const eiUrl = (url: (p: string) => string, projectId: string) => url(`/projects/${projectId}/extra-items`);

type EI = { id: string; kind: "INVENTORY" | "FREE"; code?: string; quantity: number; name?: string; unit?: string; itemName?: string; itemUnit?: string };

test.describe("extra-items: Summary row-level writes (D1, S41-1)", () => {
  test("POST adds, PATCH edits, DELETE removes; GET returns the enriched list; ids come from the responses", async ({ as, f, url }) => {
    test.setTimeout(120_000);
    const projectId = (await f.project()).id;
    const item = await f.inventoryItem({ measurementUnit: "metres" });
    const base = eiUrl(url, projectId);

    expect((await body<{ extraItems: EI[] }>(await as.member.get(base), 200)).extraItems).toHaveLength(0);

    const r1 = await body<{ extraItems: EI[] }>(await as.admin.post(base, { data: { kind: "INVENTORY", code: item.code, quantity: 3 } }), 201);
    expect(r1.extraItems).toHaveLength(1);
    const inv = r1.extraItems[0];
    expect(inv.code).toBe(item.code);
    expect(inv.itemName).toBeTruthy();
    expect(inv.itemUnit).toBe("metres");
    expect(inv.id).toMatch(/^[0-9a-f-]{36}$/);

    const r2 = await body<{ extraItems: EI[] }>(await as.admin.post(base, { data: { kind: "FREE", name: "  Delivery fee ", quantity: 1, unit: "pieces" } }), 201);
    expect(r2.extraItems).toHaveLength(2);
    const free = r2.extraItems.find((e) => e.kind === "FREE")!;
    expect(free.name).toBe("Delivery fee"); // trimmed
    expect(r2.extraItems.map((e) => e.id)).toEqual([inv.id, free.id]); // order kept, the first row untouched
    expect(JSON.stringify(r2)).not.toMatch(/price/i); // no price field anywhere

    // edit: an Inventory row takes a quantity, a custom row name, quantity and unit
    const e1 = await body<{ extraItems: EI[] }>(await as.admin.patch(`${base}/${inv.id}`, { data: { quantity: 4.25 } }), 200);
    expect(e1.extraItems.find((e) => e.id === inv.id)!.quantity).toBe(4.25);
    expect(e1.extraItems.find((e) => e.id === inv.id)!.code).toBe(item.code);
    const e2 = await body<{ extraItems: EI[] }>(await as.admin.patch(`${base}/${free.id}`, { data: { name: "Express delivery", quantity: 2, unit: "set" } }), 200);
    expect(e2.extraItems.find((e) => e.id === free.id)).toMatchObject({ name: "Express delivery", quantity: 2, unit: "set" });
    // an Inventory row cannot change name or unit
    expect((await as.admin.patch(`${base}/${inv.id}`, { data: { name: "Other" } })).status()).toBe(400);
    expect((await as.admin.patch(`${base}/${inv.id}`, { data: { unit: "set" } })).status()).toBe(400);

    // GET returns the same list
    const g = await body<{ extraItems: EI[] }>(await as.member.get(base), 200);
    expect(g.extraItems.map((e) => e.id)).toEqual([inv.id, free.id]);
    expect(g.extraItems.find((e) => e.id === free.id)!.name).toBe("Express delivery");

    // remove one, then the other; a second remove of the same row is 404 (Summary family)
    const d1 = await body<{ extraItems: EI[] }>(await as.admin.delete(`${base}/${inv.id}`), 200);
    expect(d1.extraItems.map((e) => e.id)).toEqual([free.id]);
    expect((await as.admin.delete(`${base}/${inv.id}`)).status()).toBe(404);
    expect((await as.admin.patch(`${base}/${inv.id}`, { data: { quantity: 1 } })).status()).toBe(404);
    expect((await body<{ extraItems: EI[] }>(await as.admin.delete(`${base}/${free.id}`), 200)).extraItems).toHaveLength(0);
  });

  test("POST keeps a client UUID id; a duplicate id, a code already in Other (D4) and a 51st row are 400", async ({ as, f, url }) => {
    test.setTimeout(240_000);
    const projectId = (await f.project()).id;
    const item = await f.inventoryItem({ measurementUnit: "pieces" });
    const base = eiUrl(url, projectId);
    const id = "99999999-9999-4999-8999-999999999999";
    const r = await body<{ extraItems: EI[] }>(await as.admin.post(base, { data: { id, kind: "FREE", name: "Kept id", quantity: 1, unit: "pieces" } }), 201);
    expect(r.extraItems[0].id).toBe(id);
    expect((await as.admin.post(base, { data: { id, kind: "FREE", name: "Same id", quantity: 1, unit: "pieces" } })).status()).toBe(400);

    await body(await as.admin.post(base, { data: { kind: "INVENTORY", code: item.code, quantity: 1 } }), 201);
    const dup = await as.admin.post(base, { data: { kind: "INVENTORY", code: item.code, quantity: 2 } });
    expect(dup.status(), await dup.text()).toBe(400);

    // fill to 50 (2 rows so far), then the 51st is refused and nothing is written
    let last: EI[] = [];
    for (let i = 0; i < 48; i++) last = (await body<{ extraItems: EI[] }>(await as.admin.post(base, { data: { kind: "FREE", name: `Row ${i}`, quantity: 1, unit: "pieces" } }), 201)).extraItems;
    expect(last).toHaveLength(50);
    const over = await as.admin.post(base, { data: { kind: "FREE", name: "Row 51", quantity: 1, unit: "pieces" } });
    expect(over.status(), await over.text()).toBe(400);
    expect((await body<{ extraItems: EI[] }>(await as.admin.get(base), 200)).extraItems).toHaveLength(50);
    // a removal makes room again
    await body(await as.admin.delete(`${base}/${id}`), 200);
    await body(await as.admin.post(base, { data: { kind: "FREE", name: "Row 51", quantity: 1, unit: "pieces" } }), 201);
  });

  test("POST error: nonexistent and inactive inventory codes return 400 and write nothing", async ({ as, f, url }) => {
    test.setTimeout(120_000);
    const projectId = (await f.project()).id;
    const base = eiUrl(url, projectId);
    const ghost = await as.admin.post(base, { data: { kind: "INVENTORY", code: "nonexistent-code-zzz-404", quantity: 1 } });
    expect(ghost.status(), await ghost.text()).toBe(400);
    const item = await f.inventoryItem({ measurementUnit: "pieces" });
    try {
      const deactivate = await as.admin.patch(url(`/inventory/${item.id}`), { data: { active: false } });
      expect(deactivate.status(), await deactivate.text()).toBe(200);
      const r = await as.admin.post(base, { data: { kind: "INVENTORY", code: item.code, quantity: 1 } });
      expect(r.status(), await r.text()).toBe(400);
    } finally {
      await as.admin.patch(url(`/inventory/${item.id}`), { data: { active: true } });
    }
    expect((await body<{ extraItems: EI[] }>(await as.admin.get(base), 200)).extraItems).toHaveLength(0);
  });

  test("the Draft gate (S40-D5): a project that is not Draft refuses POST, PATCH and DELETE with 409 NOT_DRAFT and changes nothing", async ({ as, f, url }) => {
    test.setTimeout(90_000);
    const projectId = (await f.project()).id;
    const base = eiUrl(url, projectId);
    const row = (await body<{ extraItems: EI[] }>(await as.admin.post(base, { data: FREE_ROW }), 201)).extraItems[0];
    try {
      await rgrSetProjectStatus(projectId, "SUBMITTED");
      for (const [what, r] of [
        ["POST", await as.admin.post(base, { data: FREE_ROW })],
        ["PATCH", await as.admin.patch(`${base}/${row.id}`, { data: { quantity: 9 } })],
        ["DELETE", await as.admin.delete(`${base}/${row.id}`)],
      ] as const) {
        expect(r.status(), `${what}: ${await r.text()}`).toBe(409);
        expect(((await r.json()) as { code?: string }).code, what).toBe("NOT_DRAFT");
      }
      // reads stay open, and nothing changed
      const g = await body<{ extraItems: EI[] }>(await as.member.get(base), 200);
      expect(g.extraItems).toHaveLength(1);
      expect(g.extraItems[0].quantity).toBe(1);
    } finally {
      await rgrSetProjectStatus(projectId, "DRAFT");
    }
  });
});

const FREE_ROW = { kind: "FREE", name: "Held", quantity: 1, unit: "pieces" };

test.describe("extra-items options: the Inventory picker list (Q-D65)", () => {
  type Opt = { code: string; name: string; unit: string; componentTypeId: string | null };

  test("every role that can open the project reads active items as code, name, unit, componentTypeId only (no price); inactive items are absent", async ({ as, f, url }) => {
    test.setTimeout(120_000);
    const projectId = (await f.project()).id;
    const active = await f.inventoryItem({ measurementUnit: "metres" });
    const inactive = await f.inventoryItem({ measurementUnit: "pieces" });
    try {
      const off = await as.admin.patch(url(`/inventory/${inactive.id}`), { data: { active: false } });
      expect(off.status(), await off.text()).toBe(200);
      for (const role of ["admin", "member"] as const) {
        const r = await body<{ items: Opt[] }>(await as[role].get(`${eiUrl(url, projectId)}/options`), 200);
        const mine = r.items.find((i) => i.code === active.code);
        expect(mine, `${role}: active item listed`).toBeTruthy();
        expect(mine!.unit).toBe("metres");
        expect(r.items.some((i) => i.code === inactive.code), `${role}: inactive item hidden`).toBe(false);
        // The payload carries exactly these four keys: no price, no pack size, no Matches rows.
        for (const item of r.items) expect(Object.keys(item).sort()).toEqual(["code", "componentTypeId", "name", "unit"]);
      }
    } finally {
      await as.admin.patch(url(`/inventory/${inactive.id}`), { data: { active: true } });
    }
  });

  test("Q-D65: a distributor and an architect (no MANAGE_PRICING) read the options on their own company's project and write Other rows", async ({ as, run, ledger, url }) => {
    test.setTimeout(120_000);
    const co = await distributorCompanyId({ run, as });
    for (const who of ["distributor", "architect"] as const) {
      const g = as[who];
      const { id: projectId, body: pb } = await createLedgered(g, { run, ledger }, "project", { name: `${run.prefix}opt-${who}-${tag()}`, currency: "AED" });
      expect(projectId, JSON.stringify(pb)).not.toBeNull();
      expect((pb.project as { externalCompanyId: string }).externalCompanyId).toBe(co);
      // the pricing-gated list stays closed to them; the options list is open
      expect((await g.get(url("/inventory"))).status(), `${who}: GET /inventory`).toBe(403);
      const r = await body<{ items: Opt[] }>(await g.get(`${eiUrl(url, projectId!)}/options`), 200);
      expect(r.items.length, `${who}: options not empty`).toBeGreaterThan(0);
      for (const item of r.items) expect(Object.keys(item).sort(), who).toEqual(["code", "componentTypeId", "name", "unit"]);
      // and they can add an Inventory row picked from it
      const first = r.items[0];
      const put = await body<{ extraItems: EI[] }>(await g.post(eiUrl(url, projectId!), { data: { kind: "INVENTORY", code: first.code, quantity: 1 } }), 201);
      expect(put.extraItems[0].code, who).toBe(first.code);
    }
  });

  test("S41-1: a project that is not Draft returns 409 NOT_DRAFT to a user without QUOTE and 200 to a QUOTE holder", async ({ as, run, ledger, url }) => {
    test.setTimeout(120_000);
    // The distributor company's projects: the architect (no QUOTE) and the distributor (QUOTE) both own-filter in.
    await distributorCompanyId({ run, as });
    const mk = async (who: "distributor" | "architect") => {
      const { id, body: pb } = await createLedgered(as[who], { run, ledger }, "project", { name: `${run.prefix}opt-nd-${who}-${tag()}`, currency: "AED" });
      expect(id, JSON.stringify(pb)).not.toBeNull();
      return id!;
    };
    const dist = await mk("distributor");
    const arch = await mk("architect");
    try {
      await rgrSetProjectStatus(dist, "SUBMITTED");
      await rgrSetProjectStatus(arch, "SUBMITTED");
      const ok = await body<{ items: Opt[] }>(await as.distributor.get(`${eiUrl(url, dist)}/options`), 200);
      expect(ok.items.length).toBeGreaterThan(0);
      for (const item of ok.items) expect(Object.keys(item).sort()).toEqual(["code", "componentTypeId", "name", "unit"]);
      const admin = await body<{ items: Opt[] }>(await as.admin.get(`${eiUrl(url, dist)}/options`), 200);
      expect(admin.items.length).toBeGreaterThan(0);
      const no = await as.architect.get(`${eiUrl(url, arch)}/options`);
      expect(no.status(), await no.text()).toBe(409);
      expect(((await no.json()) as { code?: string }).code).toBe("NOT_DRAFT");
    } finally {
      await rgrSetProjectStatus(dist, "DRAFT");
      await rgrSetProjectStatus(arch, "DRAFT");
    }
  });
});

test.describe("extra-items: a deactivated stored item does not block saves (Q-D67)", () => {
  test("active is required only for newly added Inventory codes; edit and remove of a stored row never check it", async ({ as, f, url }) => {
    test.setTimeout(120_000);
    const projectId = (await f.project()).id;
    const base = eiUrl(url, projectId);
    const item = await f.inventoryItem({ measurementUnit: "pieces" });
    try {
      const stored = await body<{ extraItems: EI[] }>(
        await as.admin.post(base, { data: { kind: "INVENTORY", code: item.code, quantity: 2 } }),
        201,
      );
      const row = stored.extraItems[0];
      const off = await as.admin.patch(url(`/inventory/${item.id}`), { data: { active: false } });
      expect(off.status(), await off.text()).toBe(200);

      // Another change (a new custom row) with the stored row kept: allowed; the stored row can still be edited.
      const ok = await body<{ extraItems: EI[] }>(await as.admin.post(base, { data: { kind: "FREE", name: "Handling", quantity: 1, unit: "pieces" } }), 201);
      expect(ok.extraItems).toHaveLength(2);
      const edited = await body<{ extraItems: EI[] }>(await as.admin.patch(`${base}/${row.id}`, { data: { quantity: 5 } }), 200);
      expect(edited.extraItems.find((e) => e.id === row.id)!.quantity).toBe(5);

      // Dropping the stored row and adding the same inactive code again makes it a NEW code: refused.
      await body(await as.admin.delete(`${base}/${row.id}`), 200);
      const again = await as.admin.post(base, { data: { kind: "INVENTORY", code: item.code, quantity: 1 } });
      expect(again.status(), await again.text()).toBe(400);
    } finally {
      await as.admin.patch(url(`/inventory/${item.id}`), { data: { active: true } });
    }
  });
});
