/**
 * Other-section items API (Stage 40 Batch 4):
 * GET/PUT /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items
 *
 * This file covers: role/tenancy matrix, AC2 store/retrieve, AC2 error cases.
 * Tests that write Test Org item prices (AC3 to AC6) live in quotations.spec.ts per the ONE-WORKER RULE.
 */
import { test, expect } from "../fixtures/test";
import { covers } from "../fixtures/covers";
import { registerNegatives, GHOST, type Ctx } from "./api-matrix";
import { foreignProjectId } from "./project-helpers";
import { body } from "./quotation-helpers";
import { rgrSetProjectStatus } from "../../e2e/db-helpers";

covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items");
covers("PUT /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items");

// No RBAC gate on GET or PUT (Q-D46): any org member can read/write.
// The matrix still tests: 401 anon, 403 cross-tenant, 404 unknown slug, 404/404 unknown/foreign id.
registerNegatives([
  {
    key: "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items",
    method: "GET",
    path: async (c) => `/projects/${(await c.f.project()).id}/extra-items`,
    unknownId: () => `/projects/${GHOST}/extra-items`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}/extra-items`,
  },
  {
    key: "PUT /api/v1/orgs/[orgSlug]/projects/[projectId]/extra-items",
    method: "PUT",
    path: async (c) => `/projects/${(await c.f.project()).id}/extra-items`,
    body: () => ({ extraItems: [] }),
    unknownId: () => `/projects/${GHOST}/extra-items`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}/extra-items`,
    invalid: [
      { name: "not an array", body: { extraItems: "nope" }, status: 400 },
      { name: "price key on row", body: { extraItems: [{ kind: "FREE", name: "x", quantity: 1, unit: "pieces", price: "1.00" }] }, status: 400 },
      { name: "unknown kind", body: { extraItems: [{ kind: "CUSTOM", name: "x", quantity: 1 }] }, status: 400 },
      { name: "FREE missing name", body: { extraItems: [{ kind: "FREE", quantity: 1, unit: "pieces" }] }, status: 400 },
      { name: "FREE name too long", body: { extraItems: [{ kind: "FREE", name: "x".repeat(121), quantity: 1, unit: "pieces" }] }, status: 400 },
      { name: "FREE unknown unit", body: { extraItems: [{ kind: "FREE", name: "Extra item", quantity: 1, unit: "lightyears" }] }, status: 400 },
      { name: "FREE zero quantity", body: { extraItems: [{ kind: "FREE", name: "Extra item", quantity: 0, unit: "pieces" }] }, status: 400 },
      { name: "INVENTORY missing code", body: { extraItems: [{ kind: "INVENTORY", quantity: 1 }] }, status: 400 },
      {
        name: "INVENTORY duplicate code",
        body: (c: Ctx) => ({ extraItems: [{ kind: "INVENTORY", code: `${c.run.prefix}dup`, quantity: 1 }, { kind: "INVENTORY", code: `${c.run.prefix}dup`, quantity: 2 }] }),
        status: 400,
      },
      { name: "over 50 rows", body: { extraItems: Array.from({ length: 51 }, (_, i) => ({ kind: "FREE", name: `Item ${i}`, quantity: 1, unit: "pieces" })) }, status: 400 },
      { name: "non-UUID row id", body: { extraItems: [{ id: "not-a-uuid", kind: "FREE", name: "x", quantity: 1, unit: "pieces" }] }, status: 400 },
      {
        name: "duplicate row id",
        body: {
          extraItems: [
            { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "FREE", name: "first", quantity: 1, unit: "pieces" },
            { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "FREE", name: "second", quantity: 1, unit: "pieces" },
          ],
        },
        status: 400,
      },
      { name: "FREE row missing unit", body: { extraItems: [{ kind: "FREE", name: "x", quantity: 1 }] }, status: 400 },
    ],
  },
]);

const eiUrl = (url: (p: string) => string, projectId: string) => url(`/projects/${projectId}/extra-items`);

type EI = { id: string; kind: "INVENTORY" | "FREE"; code?: string; quantity: number; name?: string; unit?: string; itemName?: string; itemUnit?: string };

test.describe("extra-items: basic GET/PUT (AC2)", () => {
  test("PUT stores INVENTORY + FREE rows; GET returns enriched rows; PUT replaces", async ({ as, f, url }) => {
    test.setTimeout(120_000);
    const projectId = (await f.project()).id;
    const item = await f.inventoryItem({ measurementUnit: "metres" });

    // Initial GET: empty list
    const r0 = await body<{ extraItems: EI[] }>(await as.member.get(eiUrl(url, projectId)), 200);
    expect(r0.extraItems).toHaveLength(0);

    // PUT with one INVENTORY and one FREE row
    const rows = [
      { kind: "INVENTORY", code: item.code, quantity: 3 },
      { kind: "FREE", name: "Delivery fee", quantity: 1, unit: "pieces" },
    ];
    const r1 = await body<{ extraItems: EI[] }>(
      await as.admin.put(eiUrl(url, projectId), { data: { extraItems: rows } }),
      200,
    );
    expect(r1.extraItems).toHaveLength(2);
    const inv = r1.extraItems.find((e) => e.kind === "INVENTORY");
    const free = r1.extraItems.find((e) => e.kind === "FREE");
    expect(inv?.code).toBe(item.code);
    expect(inv?.itemName).toBeTruthy();
    expect(inv?.itemUnit).toBe("metres");
    expect(free?.name).toBe("Delivery fee");
    expect(free?.unit).toBe("pieces");

    // GET returns the same enriched list
    const r2 = await body<{ extraItems: EI[] }>(await as.member.get(eiUrl(url, projectId)), 200);
    expect(r2.extraItems).toHaveLength(2);
    expect(r2.extraItems.find((e) => e.kind === "INVENTORY")?.code).toBe(item.code);

    // PUT replaces: clear all rows
    const r3 = await body<{ extraItems: EI[] }>(
      await as.admin.put(eiUrl(url, projectId), { data: { extraItems: [] } }),
      200,
    );
    expect(r3.extraItems).toHaveLength(0);
  });

  test("PUT error: nonexistent inventory code returns 400", async ({ as, f, url }) => {
    test.setTimeout(60_000);
    const projectId = (await f.project()).id;
    const r = await as.admin.put(eiUrl(url, projectId), {
      data: { extraItems: [{ kind: "INVENTORY", code: "nonexistent-code-zzz-404", quantity: 1 }] },
    });
    expect(r.status(), await r.text()).toBe(400);
  });

  test("PUT error: inactive inventory code returns 400 (AC2)", async ({ as, f, url }) => {
    test.setTimeout(90_000);
    const projectId = (await f.project()).id;
    const item = await f.inventoryItem({ measurementUnit: "pieces" });
    // Deactivate the item, then verify PUT refuses it
    try {
      const deactivate = await as.admin.patch(url(`/inventory/${item.id}`), { data: { active: false } });
      expect(deactivate.status(), await deactivate.text()).toBe(200);
      const r = await as.admin.put(eiUrl(url, projectId), {
        data: { extraItems: [{ kind: "INVENTORY", code: item.code, quantity: 1 }] },
      });
      expect(r.status(), await r.text()).toBe(400);
    } finally {
      await as.admin.patch(url(`/inventory/${item.id}`), { data: { active: true } });
    }
  });

  test("PUT error: not-DRAFT project returns 409 (S40-D5)", async ({ as, f, url }) => {
    test.setTimeout(60_000);
    const projectId = (await f.project()).id;
    try {
      await rgrSetProjectStatus(projectId, "SUBMITTED");
      const r = await as.admin.put(eiUrl(url, projectId), { data: { extraItems: [] } });
      expect(r.status(), await r.text()).toBe(409);
    } finally {
      await rgrSetProjectStatus(projectId, "DRAFT");
    }
  });
});
