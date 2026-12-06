/**
 * External companies (distributors / architectural firms): list/create, get/patch/delete.
 *
 * Gates (route source): GET list → any authenticated org member (it feeds the project / inquiry create
 * forms; slim rows, no contact details, Q-D85); GET one → any member, but details are internal-only or the
 * external user's own company (S42b-4, foreign company = 404); POST / PATCH / DELETE → MANAGE_USERS.
 *
 * The GST-required-when-INDIA rule is enforced on projects/inquiries, not here (Task 8 covers it).
 * Test-Org companies come from `f.externalCompany` (ledgered); the org-B company used for foreign-id
 * probes goes with org B at teardown.
 */
import { randomBytes } from "node:crypto";
import { test, expect } from "../fixtures/test";
import { covers } from "../fixtures/covers";
import { registerNegatives, GHOST, type Ctx } from "./api-matrix";
import { apiUrl } from "../../e2e/helpers";
import { bypass, runPassword, signIn } from "./sign-in";

covers("GET /api/v1/orgs/[orgSlug]/external-companies");
covers("POST /api/v1/orgs/[orgSlug]/external-companies");
covers("GET /api/v1/orgs/[orgSlug]/external-companies/[companyId]");
covers("PATCH /api/v1/orgs/[orgSlug]/external-companies/[companyId]");
covers("DELETE /api/v1/orgs/[orgSlug]/external-companies/[companyId]");

type Company = { id: string; name: string; type: string; country: string; defaultCurrency: string };
const DETAIL_KEYS = ["addressLine1", "addressLine2", "city", "contactName", "email", "phone", "state", "taxNumber"];
const BASE_KEYS = ["country", "defaultCurrency", "id", "name", "type"];
const NULL_DETAILS = Object.fromEntries(DETAIL_KEYS.map((k) => [k, null]));

const orgApi = (slug: string, p: string) => apiUrl(slug, `/api/v1/orgs/${slug}${p}`);
const tag = () => randomBytes(3).toString("hex");

/** One org-B company per worker for foreign-id probes (rgr- name; deleted with org B). */
let foreignCo: Promise<string> | undefined;
function foreignCompanyId(c: Ctx): Promise<string> {
  foreignCo ??= (async () => {
    const slug = c.run.orgB.slug;
    const name = `${c.run.prefix}b-co-${tag()}`;
    const r = await c.orgB.post(orgApi(slug, "/external-companies"), { data: { name, type: "DISTRIBUTOR", country: "UAE", defaultCurrency: "AED" } });
    expect(r.status(), await r.text()).toBe(201);
    const l = await c.orgB.get(orgApi(slug, "/external-companies"));
    const id = ((await l.json()) as { companies: Company[] }).companies.find((x) => x.name === name)?.id;
    if (!id) throw new Error(`org-B company ${name} was created but is not listed`);
    return id;
  })();
  return foreignCo;
}

/** The Test Org's distributor's company (exists for the whole run; read-only use). */
async function distributorCompanyId(c: Ctx): Promise<string> {
  const r = await c.as.distributor.get(apiUrl(c.run.testOrg.slug, `/api/v1/orgs/${c.run.testOrg.slug}/me`));
  const id = ((await r.json()) as { externalCompanyId: string | null }).externalCompanyId;
  if (!id) throw new Error("the run's distributor has no external company");
  return id;
}

const valid = (c: Ctx, over: Record<string, unknown> = {}) => ({
  name: `${c.run.prefix}neg-co-${tag()}`,
  type: "DISTRIBUTOR",
  country: "UAE",
  defaultCurrency: "AED",
  ...over,
});

const bodyInvalid = [
  { name: "{} (all fields required)", body: {}, status: 400 },
  { name: "missing defaultCurrency", body: (c: Ctx) => { const b: Record<string, unknown> = valid(c); delete b.defaultCurrency; return b; }, status: 400 },
  { name: "blank name", body: (c: Ctx) => valid(c, { name: "   " }), status: 400 },
  { name: 'country "FRANCE" (must be INDIA or UAE)', body: (c: Ctx) => valid(c, { country: "FRANCE" }), status: 400 },
  { name: 'defaultCurrency "EUR" (must be INR, AED or USD)', body: (c: Ctx) => valid(c, { defaultCurrency: "EUR" }), status: 400 },
  { name: 'type "WIZARD" (must be DISTRIBUTOR or ARCHITECTURAL_FIRM)', body: (c: Ctx) => valid(c, { type: "WIZARD" }), status: 400 },
  { name: "lower-case enum value", body: (c: Ctx) => valid(c, { country: "uae" }), status: 400 },
  { name: 'email "nope" (shape checked when filled)', body: (c: Ctx) => valid(c, { email: "nope" }), status: 400 },
  { name: "city over 200 chars", body: (c: Ctx) => valid(c, { city: "x".repeat(201) }), status: 400 },
  { name: "phone not a string", body: (c: Ctx) => valid(c, { phone: 123 }), status: 400 },
];

registerNegatives([
  // any authenticated member — no permission gate
  { key: "GET /api/v1/orgs/[orgSlug]/external-companies", method: "GET", path: () => "/external-companies" },
  {
    key: "POST /api/v1/orgs/[orgSlug]/external-companies",
    method: "POST",
    path: () => "/external-companies",
    permission: "MANAGE_USERS",
    body: (c) => ({ name: `${c.run.prefix}neg-co-auth` }), // incomplete → a leaked gate still creates nothing
    invalid: bodyInvalid,
  },
  {
    key: "GET /api/v1/orgs/[orgSlug]/external-companies/[companyId]",
    method: "GET",
    path: async (c) => `/external-companies/${await distributorCompanyId(c)}`,
    unknownId: () => `/external-companies/${GHOST}`,
    foreignId: async (c) => `/external-companies/${await foreignCompanyId(c)}`,
  },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/external-companies/[companyId]",
    method: "PATCH",
    path: () => `/external-companies/${GHOST}`, // never a live row: a leaked gate updates nothing
    permission: "MANAGE_USERS",
    body: (c) => valid(c), // valid, so unknown/foreign ids reach the lookup
    unknownId: () => `/external-companies/${GHOST}`,
    foreignId: async (c) => `/external-companies/${await foreignCompanyId(c)}`,
    invalid: bodyInvalid,
  },
  {
    key: "DELETE /api/v1/orgs/[orgSlug]/external-companies/[companyId]",
    method: "DELETE",
    path: () => `/external-companies/${GHOST}`,
    permission: "MANAGE_USERS",
    unknownId: () => `/external-companies/${GHOST}`,
    foreignId: async (c) => `/external-companies/${await foreignCompanyId(c)}`,
  },
]);

test.describe("external companies: rules", () => {
  test("create → list → get → patch → delete; list rows are slim, GET returns the 4 base fields plus the 8 details", async ({ as, f, url, ledger, orgB, run }) => {
    const co = await f.externalCompany();
    const list = (await (await as.admin.get(url("/external-companies"))).json()) as { companies: Company[] };
    const row = list.companies.find((x) => x.id === co.id);
    expect(row).toEqual({ id: co.id, name: co.name, type: "DISTRIBUTOR", country: "UAE", defaultCurrency: "AED" });
    // AC1: exactly id, name, type, country, defaultCurrency on every row, no detail key (Q-D85)
    for (const c of list.companies) expect(Object.keys(c).sort()).toEqual(BASE_KEYS);

    const g = await as.admin.get(url(`/external-companies/${co.id}`));
    expect(g.status(), await g.text()).toBe(200);
    const got = ((await g.json()) as { company: Company }).company;
    expect(Object.keys(got).sort()).toEqual([...BASE_KEYS, ...DETAIL_KEYS].sort());
    expect(got).toEqual({ id: co.id, name: co.name, type: "DISTRIBUTOR", country: "UAE", defaultCurrency: "AED", ...NULL_DETAILS });

    // org B cannot see it
    const bList = (await (await orgB.get(orgApi(run.orgB.slug, "/external-companies"))).json()) as { companies: Company[] };
    expect(bList.companies.map((x) => x.id)).not.toContain(co.id);

    const renamed = `${co.name}-renamed`;
    const p = await as.admin.patch(url(`/external-companies/${co.id}`), {
      data: { name: `  ${renamed} `, type: "ARCHITECTURAL_FIRM", country: "INDIA", defaultCurrency: "INR" },
    });
    expect(p.status(), await p.text()).toBe(200);
    expect(await p.json()).toEqual({ success: true });
    expect(((await (await as.admin.get(url(`/external-companies/${co.id}`))).json()) as { company: Company }).company).toEqual({
      id: co.id, name: renamed, type: "ARCHITECTURAL_FIRM", country: "INDIA", defaultCurrency: "INR", ...NULL_DETAILS,
    });

    // PATCH is a full replace: a partial body is rejected and nothing changes
    const partial = await as.admin.patch(url(`/external-companies/${co.id}`), { data: { name: `${co.name}-partial` } });
    expect(partial.status(), await partial.text()).toBe(400);
    expect(((await (await as.admin.get(url(`/external-companies/${co.id}`))).json()) as { company: Company }).company.name).toBe(renamed);

    const d = await as.admin.delete(url(`/external-companies/${co.id}`));
    expect(d.status(), await d.text()).toBe(200);
    expect(await d.json()).toEqual({ success: true });
    ledger.remove(co.id);
    expect((await as.admin.get(url(`/external-companies/${co.id}`))).status()).toBe(404);
    expect((await as.admin.delete(url(`/external-companies/${co.id}`))).status()).toBe(404);
    const after = (await (await as.admin.get(url("/external-companies"))).json()) as { companies: Company[] };
    expect(after.companies.map((x) => x.id)).not.toContain(co.id);
  });

  test("contact and billing details: create, round trip, trim, blank clears, absent key unchanged (AC2, AC5)", async ({ as, url, run, ledger }) => {
    const name = `${run.prefix}det-co-${tag()}`;
    const r = await as.admin.post(url("/external-companies"), {
      data: { name, type: "DISTRIBUTOR", country: "UAE", defaultCurrency: "AED", contactName: "  Ann Lee ", phone: "+971 4 000", email: " ann@x.co ", city: "Dubai", taxNumber: "TRN-1" },
    });
    expect(r.status(), await r.text()).toBe(201);
    const id = ((await (await as.admin.get(url("/external-companies"))).json()) as { companies: Company[] }).companies.find((x) => x.name === name)?.id;
    if (!id) throw new Error(`company ${name} was created but is not listed`);
    ledger.add({ kind: "externalCompany", id, orgSlug: run.testOrg.slug, label: name });
    const get = async () => ((await (await as.admin.get(url(`/external-companies/${id}`))).json()) as { company: Record<string, unknown> }).company;
    expect(await get()).toEqual({
      id, name, type: "DISTRIBUTOR", country: "UAE", defaultCurrency: "AED",
      ...NULL_DETAILS, contactName: "Ann Lee", phone: "+971 4 000", email: "ann@x.co", city: "Dubai", taxNumber: "TRN-1",
    });

    const base = { name, type: "DISTRIBUTOR", country: "UAE", defaultCurrency: "AED" };
    // base-only body leaves every detail untouched
    expect((await as.admin.patch(url(`/external-companies/${id}`), { data: base })).status()).toBe(200);
    expect(await get()).toMatchObject({ contactName: "Ann Lee", phone: "+971 4 000", email: "ann@x.co", city: "Dubai", taxNumber: "TRN-1" });
    // present key: trimmed value stored; "" and null clear; other details unchanged
    const p = await as.admin.patch(url(`/external-companies/${id}`), {
      data: { ...base, addressLine1: "  Unit 4 ", addressLine2: "Floor 2", state: "Dubai", phone: "", city: null },
    });
    expect(p.status(), await p.text()).toBe(200);
    expect(await get()).toMatchObject({ addressLine1: "Unit 4", addressLine2: "Floor 2", state: "Dubai", phone: null, city: null, contactName: "Ann Lee", email: "ann@x.co", taxNumber: "TRN-1" });

    // validation: nothing changes on a 400, and the message names the field
    for (const bad of [{ email: "nope" }, { city: "x".repeat(201) }, { email: `${"a".repeat(250)}@b.co` }]) {
      const b = await as.admin.patch(url(`/external-companies/${id}`), { data: { ...base, ...bad } });
      expect(b.status(), JSON.stringify(Object.keys(bad))).toBe(400);
      expect(((await b.json()) as { error: string }).error).toContain(Object.keys(bad)[0]);
    }
    expect(await get()).toMatchObject({ email: "ann@x.co", city: null });
    // exactly 200 chars is accepted
    const edge = await as.admin.patch(url(`/external-companies/${id}`), { data: { ...base, city: "y".repeat(200) } });
    expect(edge.status(), await edge.text()).toBe(200);

    // PATCH and POST need MANAGE_USERS: a member cannot write details
    const forbidden = await as.member.patch(url(`/external-companies/${id}`), { data: { ...base, contactName: "hijack" } });
    expect(forbidden.status()).toBe(403);
    expect((await get()).contactName).toBe("Ann Lee");
  });

  test("detail read gate (S42b-4): internal members read any company, an external user only their own (foreign = 404); the list stays open; writes stay 403", async ({ as, f, url, run }) => {
    const co = await f.externalCompany();
    const me = (await (await as.distributor.get(url("/me"))).json()) as { externalCompanyId: string };
    const archMe = (await (await as.architect.get(url("/me"))).json()) as { externalCompanyId: string };
    for (const role of ["member", "distributor", "architect"] as const) {
      const l = await as[role].get(url("/external-companies"));
      expect(l.status(), `${role}: ${await l.text()}`).toBe(200);
      expect(((await l.json()) as { companies: Company[] }).companies.map((x) => x.id)).toContain(co.id);
      const g = await as[role].get(url(`/external-companies/${co.id}`));
      expect(g.status(), role).toBe(role === "member" ? 200 : 404);
      if (role !== "member") expect(await g.json()).toEqual({ error: "External company not found" });
      const own = await as[role].get(url(`/external-companies/${role === "architect" ? archMe.externalCompanyId : me.externalCompanyId}`));
      if (role !== "member") {
        expect(own.status(), `${role} own`).toBe(200);
        expect(Object.keys(((await own.json()) as { company: Company }).company).sort(), role).toEqual([...BASE_KEYS, ...DETAIL_KEYS].sort());
      }
      const p = await as[role].patch(url(`/external-companies/${co.id}`), {
        data: { name: `${run.prefix}hijack`, type: "DISTRIBUTOR", country: "UAE", defaultCurrency: "AED" },
      });
      expect(p.status(), role).toBe(403);
      expect((await as[role].delete(url(`/external-companies/${co.id}`))).status(), role).toBe(403);
    }
    expect(((await (await as.admin.get(url(`/external-companies/${co.id}`))).json()) as { company: Company }).company.name).toBe(co.name);
  });

  // Stage 31 S31-5 (replaces the Stage 13 "no in-use guard, SET NULL" pin): a company that still has users, projects
  // or inquiries cannot be deleted. The FKs stay ON DELETE SET NULL as a backstop only.
  test("deleting a company that users reference is refused (409 COMPANY_HAS_RECORDS) and their externalCompanyId is unchanged", async ({ as, f, url }) => {
    const u = await f.user("distributor"); // the factory creates + ledgers its company
    const g = await as.admin.get(url(`/users/${u.id}`));
    expect(g.status(), await g.text()).toBe(200);
    const coId = ((await g.json()) as { user: { externalCompanyId: string | null } }).user.externalCompanyId;
    expect(coId).toEqual(expect.any(String));

    const d = await as.admin.delete(url(`/external-companies/${coId}`));
    expect(d.status(), await d.text()).toBe(409);
    expect(await d.json()).toEqual({ error: "This company still has 1 user(s). Reassign or remove them first.", code: "COMPANY_HAS_RECORDS" });
    expect((await as.admin.get(url(`/external-companies/${coId}`))).status()).toBe(200); // still there
    const after = (await (await as.admin.get(url(`/users/${u.id}`))).json()) as { user: { externalCompanyId: string | null; active: boolean } };
    expect(after.user.externalCompanyId).toBe(coId);
    expect(after.user.active).toBe(true);
  });

  test("a DEACTIVATED user still counts: the delete is refused until the user is gone, then it succeeds", async ({ as, f, url, ledger }) => {
    const u = await f.user("distributor");
    const coId = ((await (await as.admin.get(url(`/users/${u.id}`))).json()) as { user: { externalCompanyId: string } }).user.externalCompanyId;
    expect((await as.admin.post(url(`/users/${u.id}/deactivate`))).status()).toBe(200);
    const blocked = await as.admin.delete(url(`/external-companies/${coId}`));
    expect(blocked.status(), await blocked.text()).toBe(409);
    expect(((await blocked.json()) as { error: string }).error).toContain("1 user(s)");

    expect((await as.admin.delete(url(`/users/${u.id}`))).status()).toBe(204);
    ledger.remove(u.id);
    const ok = await as.admin.delete(url(`/external-companies/${coId}`));
    expect(ok.status(), await ok.text()).toBe(200);
    ledger.remove(coId);
    expect((await as.admin.get(url(`/external-companies/${coId}`))).status()).toBe(404);
  });

  test("a company with only a project (no users) is refused with the count in the message; an empty company still deletes", async ({ as, f, url, run, ledger, playwright, baseURL }) => {
    const co = await f.externalCompany();
    // a distributor moved into `co` creates a project (the project's company comes from the session)
    const dist = await f.user("distributor");
    const swap = await as.admin.put(url(`/users/${dist.id}/profile`), { data: { externalCompanyId: co.id } });
    expect(swap.status(), await swap.text()).toBe(200);
    const ctx = await playwright.request.newContext({ baseURL, extraHTTPHeaders: bypass() });
    try {
      expect((await signIn(ctx, run.testOrg.slug, dist.username, runPassword())).status()).toBe(200);
      const pn = `${run.prefix}co-proj-${randomBytes(3).toString("hex")}`;
      const p = await ctx.post(url("/projects"), { data: { name: pn, currency: "AED", projectLocation: "Dubai, UAE" } });
      expect(p.status(), await p.text()).toBe(201);
      ledger.add({ kind: "project", id: ((await p.json()) as { project: { id: string } }).project.id, orgSlug: run.testOrg.slug, label: pn });
    } finally {
      await ctx.dispose();
    }
    // the distributor moves to another company (the user is NOT deleted): only the project still references `co`
    const other = await f.externalCompany();
    expect((await as.admin.put(url(`/users/${dist.id}/profile`), { data: { externalCompanyId: other.id } })).status()).toBe(200);

    const blocked = await as.admin.delete(url(`/external-companies/${co.id}`));
    expect(blocked.status(), await blocked.text()).toBe(409);
    expect(await blocked.json()).toEqual({ error: "This company still has 1 project(s). Reassign or remove them first.", code: "COMPANY_HAS_RECORDS" });

    // an empty company still deletes
    const empty = await f.externalCompany();
    const ok = await as.admin.delete(url(`/external-companies/${empty.id}`));
    expect(ok.status(), await ok.text()).toBe(200);
    ledger.remove(empty.id);
    expect((await as.admin.get(url(`/external-companies/${empty.id}`))).status()).toBe(404);
  });

  test("duplicate names are allowed (no uniqueness constraint): a second create with the same name → 201", async ({ as, f, url, run, ledger }) => {
    const co = await f.externalCompany();
    const r = await as.admin.post(url("/external-companies"), {
      data: { name: co.name, type: "ARCHITECTURAL_FIRM", country: "INDIA", defaultCurrency: "USD" },
    });
    expect(r.status(), await r.text()).toBe(201);
    expect(await r.json()).toEqual({ success: true });
    const same = ((await (await as.admin.get(url("/external-companies"))).json()) as { companies: Company[] }).companies.filter((x) => x.name === co.name);
    const twin = same.find((x) => x.id !== co.id);
    if (twin) ledger.add({ kind: "externalCompany", id: twin.id, orgSlug: run.testOrg.slug, label: co.name });
    expect(same).toHaveLength(2);
    expect(twin).toMatchObject({ type: "ARCHITECTURAL_FIRM", country: "INDIA", defaultCurrency: "USD" });
  });
});
