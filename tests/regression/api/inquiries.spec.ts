/**
 * Inquiries: list/create, get/patch (update + dismiss), convert → project.
 *
 * Gates (route source): every verb is "any authenticated org member" — no permission. Visibility differs
 * by user type in the LIST only (lib/data/inquiries.ts listInquiriesPaginated): scope=mine → creator;
 * scope=all → external users (session.externalCompanyId set) see only their company's rows, internal
 * users the whole org. External users' externalCompanyId is forced from the session on create.
 *
 * There is NO inquiry DELETE route: inquiries are ledgered kind `inquiry` (deleted by the guarded DB
 * helper at teardown). Projects created by `convert` are ledgered kind `project` (DRAFT, API-deletable).
 */
import type { APIResponse } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { covers } from "../fixtures/covers";
import { registerNegatives, GHOST, type Ctx } from "./api-matrix";
import {
  orgApi,
  tag,
  foreignInquiryId,
  foreignCompanyId,
  distributorCompanyId,
  createLedgered,
  listIds,
} from "./project-helpers";
import { readConfigSnapshot } from "../../e2e/db-helpers";

covers("GET /api/v1/orgs/[orgSlug]/inquiries");
covers("POST /api/v1/orgs/[orgSlug]/inquiries");
covers("GET /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]");
covers("PATCH /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]");
covers("POST /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]/convert");

const json = async <T>(r: APIResponse): Promise<T> => (await r.json()) as T;

type Inquiry = {
  id: string;
  name: string;
  status: string;
  currency: string;
  inquiryNumber: number;
  companyInquiryNumber: number | null;
  destinationCountry: string;
  externalCompanyId: string | null;
  createdByUserId: string;
  projectLocation: string | null;
  endClientName: string | null;
  endClientGstNumber: string | null;
  submissionDate: string | null;
  organizationId: string;
};

// Stage 42b: the 8 main-contractor contact and billing details (Q-D79).
const MC_KEYS = [
  "mainContractorContactName", "mainContractorPhone", "mainContractorEmail", "mainContractorAddressLine1",
  "mainContractorAddressLine2", "mainContractorCity", "mainContractorState", "mainContractorTaxNumber",
];
const MC_NULLS = Object.fromEntries(MC_KEYS.map((k) => [k, null]));
const MC_FULL = {
  mainContractorContactName: "Raj Mehta", mainContractorPhone: "+91 22 5550 100", mainContractorEmail: "raj@mc.example",
  mainContractorAddressLine1: "12 Link Road", mainContractorAddressLine2: "Andheri", mainContractorCity: "Mumbai",
  mainContractorState: "Maharashtra", mainContractorTaxNumber: "27AAAAA0000A1Z5",
};

const nm = (c: Pick<Ctx, "run">, what: string) => `${c.run.prefix}${what}-${tag()}`;

registerNegatives([
  { key: "GET /api/v1/orgs/[orgSlug]/inquiries", method: "GET", path: () => "/inquiries" },
  {
    key: "POST /api/v1/orgs/[orgSlug]/inquiries",
    method: "POST",
    path: () => "/inquiries",
    body: (c) => ({ name: nm(c, "neg-inq") }), // no currency → a leaked gate still creates nothing
    invalid: [
      { name: "{} (name and currency are required)", body: {}, status: 400 },
      { name: "missing currency", body: (c: Ctx) => ({ name: nm(c, "neg-inq") }), status: 400 },
      { name: "blank name", body: { name: "   ", currency: "AED" }, status: 400 },
      { name: "non-string name", body: { name: 123, currency: "AED" }, status: 400 },
      { name: "blank currency", body: (c: Ctx) => ({ name: nm(c, "neg-inq"), currency: "  " }), status: 400 },
      { name: 'externalCompanyId "does-not-exist"', body: (c: Ctx) => ({ name: nm(c, "neg-inq"), currency: "AED", externalCompanyId: "does-not-exist" }), status: 400 },
      { name: "externalCompanyId of an org-B company", body: async (c: Ctx) => ({ name: nm(c, "neg-inq"), currency: "AED", externalCompanyId: await foreignCompanyId(c) }), status: 400 },
    ],
  },
  {
    key: "GET /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]",
    method: "GET",
    path: () => `/inquiries/${GHOST}`,
    unknownId: () => `/inquiries/${GHOST}`,
    foreignId: async (c) => `/inquiries/${await foreignInquiryId(c)}`,
  },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]",
    method: "PATCH",
    path: () => `/inquiries/${GHOST}`, // never a live row: a leaked gate updates nothing
    body: (c) => ({ name: nm(c, "neg-inq") }), // the update path, so unknown/foreign ids reach the lookup
    unknownId: () => `/inquiries/${GHOST}`,
    foreignId: async (c) => `/inquiries/${await foreignInquiryId(c)}`,
    invalid: [
      { name: "blank name", body: { name: "  " }, status: 400 },
      { name: "non-string name", body: { name: 42 }, status: 400 },
      { name: "blank currency", body: { currency: "" }, status: 400 },
    ],
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/inquiries/[inquiryId]/convert",
    method: "POST",
    path: () => `/inquiries/${GHOST}/convert`,
    malformedJson: false, // the route never reads a body
    unknownId: () => `/inquiries/${GHOST}/convert`,
    foreignId: async (c) => `/inquiries/${await foreignInquiryId(c)}/convert`,
  },
]);

test.describe("inquiries: rules", () => {
  test("create → get: server-derived fields, trimmed/upper-cased input, list + org-B isolation", async ({ as, run, ledger, url, orgB }) => {
    const name = nm({ run }, "inq");
    const { res, id, body } = await createLedgered(as.admin, { run, ledger }, "inquiry", {
      name: `  ${name} `,
      currency: " aed ",
      projectLocation: "  Dubai  ",
      destinationCountry: "India", // not accepted from the client (D19) — derived, "" without a company
      submissionDate: "2026-01-15",
      endClientName: "  End Client  ",
      mainContractorName: "",
    });
    expect(res.status(), JSON.stringify(body)).toBe(201);
    const inq = body.inquiry as Inquiry;
    expect(inq).toMatchObject({
      name,
      currency: "AED",
      projectLocation: "Dubai",
      destinationCountry: "",
      status: "NEW",
      externalCompanyId: null,
      companyInquiryNumber: null,
      organizationId: run.testOrg.id,
      createdByUserId: run.users.admin.id,
      submissionDate: "2026-01-15T00:00:00.000Z",
      endClientName: "End Client",
    });
    expect((inq as unknown as { mainContractorName: unknown }).mainContractorName).toBeNull();
    expect(inq.inquiryNumber).toEqual(expect.any(Number));

    const g = await as.member.get(url(`/inquiries/${id}`));
    expect(g.status(), await g.text()).toBe(200);
    const got = ((await g.json()) as { inquiry: Inquiry & { externalCompany: unknown; createdBy: { id: string; username: string } } }).inquiry;
    expect(got).toMatchObject({ id, name, status: "NEW", externalCompany: null });
    expect(got.createdBy).toEqual({ id: run.users.admin.id, username: run.users.admin.username });

    const l = await as.admin.get(url(`/inquiries?search=${encodeURIComponent(name)}`));
    expect(l.status()).toBe(200);
    const list = (await l.json()) as { inquiries: Inquiry[]; total: number; page: number; pageSize: number };
    expect(list).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(list.inquiries.map((x) => x.id)).toEqual([id]);

    const b = await orgB.get(orgApi(run.orgB.slug, `/inquiries?search=${encodeURIComponent(name)}`));
    expect(b.status()).toBe(200);
    expect(((await b.json()) as { total: number }).total).toBe(0);
  });

  test("list paging is clamped: pageSize 1..100 (default 20), page >= 1", async ({ as, url }) => {
    for (const [q, page, pageSize] of [["?pageSize=999", 1, 100], ["?pageSize=0", 1, 20], ["?page=0&pageSize=1", 1, 1], ["?page=abc&pageSize=x", 1, 20]] as const) {
      const r = await as.admin.get(url(`/inquiries${q}`));
      expect(r.status(), q).toBe(200);
      const body = (await r.json()) as { inquiries: unknown[]; page: number; pageSize: number };
      expect({ page: body.page, pageSize: body.pageSize }, q).toEqual({ page, pageSize });
      expect(body.inquiries.length, q).toBeLessThanOrEqual(pageSize);
    }
  });

  // D20 (Stage 14) made endClientGstNumber required for INDIA companies CLIENT-SIDE only; Stage 17 then
  // made the whole End Client block optional on all four forms, and the API never enforced it
  // (stage-17.md §1: "server-side validation in all four API routes only enforces name + currency").
  // So the brief's "INDIA without GST → 400" is superseded: both are 201 and destinationCountry is derived.
  test("INDIA company: destinationCountry is derived as \"India\"; GST is optional (201 without, stored with)", async ({ as, f, run, ledger }) => {
    const co = await f.externalCompany(undefined, { country: "INDIA", defaultCurrency: "INR" });
    const without = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-in"), currency: "INR", externalCompanyId: co.id });
    expect(without.res.status(), JSON.stringify(without.body)).toBe(201);
    expect(without.body.inquiry).toMatchObject({ destinationCountry: "India", externalCompanyId: co.id, endClientGstNumber: null, companyInquiryNumber: 1 });

    const withGst = await createLedgered(as.admin, { run, ledger }, "inquiry", {
      name: nm({ run }, "inq-in"), currency: "INR", externalCompanyId: co.id, endClientGstNumber: " 27AAAAA0000A1Z5 ",
    });
    expect(withGst.res.status(), JSON.stringify(withGst.body)).toBe(201);
    // the per-company sequence advances independently of the org-wide one
    expect(withGst.body.inquiry).toMatchObject({ destinationCountry: "India", endClientGstNumber: "27AAAAA0000A1Z5", companyInquiryNumber: 2 });

    const uae = await f.externalCompany();
    const u = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-ae"), currency: "AED", externalCompanyId: uae.id });
    expect(u.res.status()).toBe(201);
    expect(u.body.inquiry).toMatchObject({ destinationCountry: "UAE", companyInquiryNumber: 1 });
  });

  test("invalid company references are rejected with \"Selected company is invalid.\" and create nothing", async ({ as, run, url, orgB, ledger }) => {
    for (const externalCompanyId of ["does-not-exist", await foreignCompanyId({ run, orgB })]) {
      const name = nm({ run }, "inq-badco");
      const { res, body } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name, currency: "AED", externalCompanyId });
      expect(res.status()).toBe(400);
      expect(body).toEqual({ error: "Selected company is invalid." });
      expect(await listIds(as.admin, url(`/inquiries?search=${encodeURIComponent(name)}`), "inquiries")).toEqual([]);
    }
    const r = await as.admin.post(url("/inquiries"), { data: {} });
    expect(r.status()).toBe(400);
    expect(await r.json()).toEqual({ error: "name and currency are required" });
  });

  test("PATCH round-trip; company/destination stay locked; blank required fields → 400 and nothing changes", async ({ as, f, run, ledger, url }) => {
    const co = await f.externalCompany();
    const other = await f.externalCompany();
    const { id, body } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-p"), currency: "AED", externalCompanyId: co.id, projectLocation: "Dubai" });
    expect(id, JSON.stringify(body)).not.toBeNull();
    const renamed = `${(body.inquiry as Inquiry).name}-renamed`;

    const p = await as.member.patch(url(`/inquiries/${id}`), {
      data: { name: ` ${renamed} `, currency: "usd", projectLocation: "  ", endClientName: "EC", submissionDate: "2026-02-01", externalCompanyId: other.id, destinationCountry: "India" },
    });
    expect(p.status(), await p.text()).toBe(200);
    const after = ((await p.json()) as { inquiry: Inquiry & { externalCompany: { id: string; name: string } } }).inquiry;
    expect(after).toMatchObject({
      name: renamed, currency: "USD", projectLocation: null, endClientName: "EC", submissionDate: "2026-02-01T00:00:00.000Z",
      externalCompanyId: co.id, destinationCountry: "UAE", status: "NEW",
    });
    expect(after.externalCompany).toEqual({ id: co.id, name: co.name });

    // stale / blank required fields
    for (const [data, error] of [
      [{ name: "   " }, "name must be a non-empty string."],
      [{ name: 7 }, "name must be a non-empty string."],
      [{ currency: " " }, "currency must be a non-empty string."],
      [{ currency: 5, name: `${renamed}-x` }, "currency must be a non-empty string."],
    ] as const) {
      const r = await as.admin.patch(url(`/inquiries/${id}`), { data });
      expect(r.status(), JSON.stringify(data)).toBe(400);
      expect(await r.json()).toEqual({ error });
    }
    const g = ((await (await as.admin.get(url(`/inquiries/${id}`))).json()) as { inquiry: Inquiry }).inquiry;
    expect(g).toMatchObject({ name: renamed, currency: "USD", status: "NEW" });
  });

  // Route doc: a PATCH with no body (or no editable field) is the DISMISS action.
  test("dismiss (PATCH with no editable field) → DISMISSED; then edit/dismiss/convert all → 409", async ({ as, f, url }) => {
    const inq = await f.inquiry();
    const d = await as.admin.patch(url(`/inquiries/${inq.id}`), { data: { externalCompanyId: "ignored" } }); // no editable field → dismiss
    expect(d.status(), await d.text()).toBe(200);
    expect(((await d.json()) as { inquiry: Inquiry }).inquiry.status).toBe("DISMISSED");

    const edit = await as.admin.patch(url(`/inquiries/${inq.id}`), { data: { name: `${inq.name}-x` } });
    expect(edit.status()).toBe(409);
    expect(await edit.json()).toEqual({ error: "Only NEW inquiries can be edited." });
    const again = await as.admin.patch(url(`/inquiries/${inq.id}`));
    expect(again.status()).toBe(409);
    expect(await again.json()).toEqual({ error: "Inquiry is already closed." });
    const conv = await as.admin.post(url(`/inquiries/${inq.id}/convert`));
    expect(conv.status()).toBe(409);
    expect(await conv.json()).toEqual({ error: "This inquiry is already closed." });
  });

  test("convert → 201 DRAFT project with the inquiry's fields + a frozen snapshot; twice → 409; deleting the project re-opens the inquiry", async ({ as, run, ledger, url }) => {
    // Use the architect's own company so the architect (external user) can access the inquiry post-fix (D-1 class).
    const archCoId = await distributorCompanyId({ run, as });
    const { id: inqId, body } = await createLedgered(as.admin, { run, ledger }, "inquiry", {
      name: nm({ run }, "inq-conv"), currency: "AED", externalCompanyId: archCoId, projectLocation: "Abu Dhabi", endClientName: "EC1", projectDeadline: "2026-12-31",
      mainContractorName: "MC Co", ...MC_FULL,
    });
    expect(inqId, JSON.stringify(body)).not.toBeNull();
    const inq = body.inquiry as Inquiry;

    // Read the company's current max companyProjectNumber before converting. The distributor's
    // project list is scoped to their company by the API, so no extra filter is needed.
    // Other specs create projects in the same company concurrently, so asserting == 1 would be
    // non-deterministic; asserting maxBefore + 1 keeps the strength while being run-order safe.
    const priorList = await as.distributor.get(url(`/projects?pageSize=100`));
    const priorProjs = ((await priorList.json()) as { projects: { companyProjectNumber: number | null }[] }).projects;
    const maxPriorNumber = priorProjs.reduce((m, p) => Math.max(m, p.companyProjectNumber ?? 0), 0);

    const c = await as.architect.post(url(`/inquiries/${inqId}/convert`)); // any member may convert
    expect(c.status(), await c.text()).toBe(201);
    const project = ((await c.json()) as { project: Record<string, unknown> }).project;
    ledger.add({ kind: "project", id: project.id as string, orgSlug: run.testOrg.slug, label: project.name as string });
    expect(project).toMatchObject({
      name: inq.name, currency: "AED", projectLocation: "Abu Dhabi", destinationCountry: "UAE", status: "DRAFT",
      externalCompanyId: archCoId, inquiryId: inqId, endClientName: "EC1", projectDeadline: "2026-12-31T00:00:00.000Z",
      organizationId: run.testOrg.id, createdByUserId: run.users.architect.id,
      mainContractorName: "MC Co", ...MC_FULL, // S42b-3: convert copies all 8 details
    });
    // Assert companyProjectNumber separately: the max read and convert are not atomic, so asserting
    // exact max+1 could flake if a concurrent worker creates a project in this company in that window.
    // toBeGreaterThan(maxPriorNumber) proves the sequence advanced without being racy.
    expect(typeof project.companyProjectNumber).toBe("number");
    expect(project.companyProjectNumber as number).toBeGreaterThan(maxPriorNumber);
    expect(project.formulaSetId).toEqual(expect.any(String));
    expect(project).not.toHaveProperty("configSnapshot"); // never echoed (Stage 22 B3)

    const snap = await readConfigSnapshot(project.id as string);
    expect(snap).not.toBeNull();
    expect(snap!.takenAt).toEqual(expect.any(String));
    expect(snap!.componentTypes.map((t) => t.code)).toEqual(expect.arrayContaining(["GLASS", "DOOR"]));

    const g = ((await (await as.admin.get(url(`/inquiries/${inqId}`))).json()) as { inquiry: Inquiry }).inquiry;
    expect(g.status).toBe("CONVERTED");
    const twice = await as.admin.post(url(`/inquiries/${inqId}/convert`));
    expect(twice.status()).toBe(409);
    expect(await twice.json()).toEqual({ error: "This inquiry is already closed." });
    expect((await as.admin.patch(url(`/inquiries/${inqId}`), { data: { name: `${inq.name}-x` } })).status()).toBe(409);

    // DELETE of the inquiry's last project reverts it to NEW (route doc), so it can be converted again.
    const del = await as.admin.delete(url(`/projects/${project.id}`));
    expect(del.status(), await del.text()).toBe(200);
    ledger.remove(project.id as string);
    expect(((await (await as.admin.get(url(`/inquiries/${inqId}`))).json()) as { inquiry: Inquiry }).inquiry.status).toBe("NEW");
    const again = await as.admin.post(url(`/inquiries/${inqId}/convert`));
    expect(again.status(), await again.text()).toBe(201);
    const p2 = ((await again.json()) as { project: { id: string; name: string; inquiryId: string } }).project;
    ledger.add({ kind: "project", id: p2.id, orgSlug: run.testOrg.slug, label: p2.name });
    expect(p2.inquiryId).toBe(inqId);
  });

  test("visibility: external users list only their company's inquiries; scope=mine filters by creator; company forced on create", async ({ as, f, run, ledger, url }) => {
    const distCo = await distributorCompanyId({ run, as });
    const otherCo = await f.externalCompany();
    const base = nm({ run }, "vis");
    const mk = async (suffix: string, extra: Record<string, unknown>, who = as.admin) => {
      const r = await createLedgered(who, { run, ledger }, "inquiry", { name: `${base}-${suffix}`, currency: "AED", ...extra });
      expect(r.res.status(), JSON.stringify(r.body)).toBe(201);
      return r.body.inquiry as Inquiry;
    };
    const own = await mk("own", { externalCompanyId: distCo });
    const foreign = await mk("other", { externalCompanyId: otherCo.id });
    const none = await mk("none", {});
    // a distributor cannot pick another company: the session's company wins (defense in depth)
    const byDist = await mk("bydist", { externalCompanyId: otherCo.id }, as.distributor);
    expect(byDist.externalCompanyId).toBe(distCo);
    expect(byDist.createdByUserId).toBe(run.users.distributor.id);

    const q = (extra = "") => url(`/inquiries?search=${encodeURIComponent(base)}${extra}`);
    const sorted = (xs: string[]) => [...xs].sort();
    expect(sorted(await listIds(as.distributor, q(), "inquiries"))).toEqual(sorted([own.id, byDist.id]));
    expect(sorted(await listIds(as.architect, q(), "inquiries"))).toEqual(sorted([own.id, byDist.id])); // same company
    expect(sorted(await listIds(as.member, q(), "inquiries"))).toEqual(sorted([own.id, foreign.id, none.id, byDist.id]));
    // external users cannot widen their scope with the externalCompanyId filter
    expect(sorted(await listIds(as.distributor, q(`&externalCompanyId=${otherCo.id}`), "inquiries"))).toEqual(sorted([own.id, byDist.id]));
    // internal users can narrow by company
    expect(await listIds(as.member, q(`&externalCompanyId=${otherCo.id}`), "inquiries")).toEqual([foreign.id]);
    // scope=mine → creator only, for every user type
    expect(sorted(await listIds(as.admin, q("&scope=mine"), "inquiries"))).toEqual(sorted([own.id, foreign.id, none.id]));
    expect(await listIds(as.distributor, q("&scope=mine"), "inquiries")).toEqual([byDist.id]);
    expect(await listIds(as.architect, q("&scope=mine"), "inquiries")).toEqual([]);
    expect(await listIds(as.member, q("&scope=mine"), "inquiries")).toEqual([]);
  });

  // Hotfix 2026-10-05 (backlog "Cross-company access by id"): company ownership is applied on every by-id path.
  test("an external user cannot GET or PATCH another company's inquiry by id (404, like a missing id)", async ({ as, f, run, ledger, url }) => {
    const otherCo = await f.externalCompany();
    const { id, body } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-idor"), currency: "AED", externalCompanyId: otherCo.id });
    expect(id, JSON.stringify(body)).not.toBeNull();
    const name = (body.inquiry as Inquiry).name;
    expect(await listIds(as.distributor, url(`/inquiries?search=${encodeURIComponent(name)}`), "inquiries")).toEqual([]);
    const r = await as.distributor.get(url(`/inquiries/${id}`));
    expect(r.status(), await r.text()).toBe(404);
    const ghost = await as.distributor.get(url(`/inquiries/${GHOST}`));
    expect(await r.json()).toEqual(await ghost.json());
    const p = await as.distributor.patch(url(`/inquiries/${id}`), { data: { name: `${name}-by-dist` } });
    expect(p.status(), await p.text()).toBe(404);
    const after = await as.admin.get(url(`/inquiries/${id}`)); // the rejected PATCH wrote nothing
    expect(((await after.json()) as { inquiry: Inquiry }).inquiry.name).toBe(name);
    expect((await as.member.get(url(`/inquiries/${id}`))).status()).toBe(200); // internal baseline
  });

  test("currency is validated: EUR is 400 on create and on PATCH (nothing created / changed); usd is stored as USD", async ({ as, f, run, ledger, url }) => {
    // Stage 31 S31-11: was accepted verbatim (backlog); the forms offer INR/AED/USD.
    const bad = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-eur"), currency: "eur" });
    expect(bad.res.status(), JSON.stringify(bad.body)).toBe(400);
    expect(bad.body).toEqual({ error: "currency must be one of INR, AED, USD" });
    const ok = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-usd"), currency: "usd" });
    expect(ok.res.status(), JSON.stringify(ok.body)).toBe(201);
    expect((ok.body.inquiry as Inquiry).currency).toBe("USD");

    const inq = await f.inquiry();
    const r = await as.admin.patch(url(`/inquiries/${inq.id}`), { data: { currency: "EUR" } });
    expect(r.status(), await r.text()).toBe(400);
    expect(await r.json()).toEqual({ error: "currency must be one of INR, AED, USD" });
    expect(((await json<{ inquiry: Inquiry }>(await as.admin.get(url(`/inquiries/${inq.id}`)))).inquiry).currency).toBe("AED");
    const u = await as.admin.patch(url(`/inquiries/${inq.id}`), { data: { currency: "usd" } });
    expect(u.status(), await u.text()).toBe(200);
    expect((await json<{ inquiry: Inquiry }>(u)).inquiry.currency).toBe("USD");
  });

  test("main contractor details: create trims and nulls blanks, PATCH absent = unchanged, blank clears, only-detail PATCH is an update not a dismiss (AC4, AC5)", async ({ as, run, ledger, url }) => {
    const { id, res, body } = await createLedgered(as.admin, { run, ledger }, "inquiry", {
      name: nm({ run }, "inq-mc"), currency: "AED", ...MC_FULL, mainContractorPhone: "  +91 22 5550 100  ", mainContractorState: "   ",
    });
    expect(res.status(), JSON.stringify(body)).toBe(201);
    expect(body.inquiry).toMatchObject({ ...MC_FULL, mainContractorState: null });
    const plain = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-mc0"), currency: "AED" });
    expect(plain.body.inquiry).toMatchObject(MC_NULLS);
    const read = async () => (await json<{ inquiry: Record<string, unknown> }>(await as.admin.get(url(`/inquiries/${id}`)))).inquiry;
    expect(await read()).toMatchObject({ ...MC_FULL, mainContractorState: null });

    // a body holding only a detail key is an update (stays NEW), and leaves the other details unchanged
    const only = await as.admin.patch(url(`/inquiries/${id}`), { data: { mainContractorState: " Goa " } });
    expect(only.status(), await only.text()).toBe(200);
    expect((await json<{ inquiry: Inquiry }>(only)).inquiry.status).toBe("NEW");
    expect(await read()).toMatchObject({ ...MC_FULL, mainContractorState: "Goa", status: "NEW" });
    // a base-field PATCH leaves every detail untouched; "" and null clear
    expect((await as.admin.patch(url(`/inquiries/${id}`), { data: { projectLocation: "Pune" } })).status()).toBe(200);
    expect(await read()).toMatchObject({ ...MC_FULL, mainContractorState: "Goa" });
    const clr = await as.admin.patch(url(`/inquiries/${id}`), { data: { mainContractorPhone: "", mainContractorCity: null } });
    expect(clr.status(), await clr.text()).toBe(200);
    expect(await read()).toMatchObject({ mainContractorPhone: null, mainContractorCity: null, mainContractorEmail: "raj@mc.example" });

    // invalid email or over-cap: 400 naming the field, nothing created, nothing changed
    const badCreate = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-mc-bad"), currency: "AED", mainContractorEmail: "nope" });
    expect(badCreate.res.status(), JSON.stringify(badCreate.body)).toBe(400);
    expect(JSON.stringify(badCreate.body)).toContain("mainContractorEmail");
    expect(badCreate.id).toBeNull();
    const longCreate = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-mc-long"), currency: "AED", mainContractorCity: "c".repeat(201) });
    expect(longCreate.res.status()).toBe(400);
    for (const data of [{ mainContractorEmail: "nope" }, { mainContractorAddressLine1: "z".repeat(201) }]) {
      const r = await as.admin.patch(url(`/inquiries/${id}`), { data: { name: `${nm({ run }, "x")}`, ...data } });
      expect(r.status(), JSON.stringify(Object.keys(data))).toBe(400);
      expect(((await r.json()) as { error: string }).error).toContain(Object.keys(data)[0]);
    }
    expect(await read()).toMatchObject({ mainContractorEmail: "raj@mc.example", mainContractorAddressLine1: "12 Link Road", status: "NEW" });
  });

  test("an unparseable date is 400 naming the field on create and on PATCH (nothing is created / changed)", async ({ as, f, run, ledger, url }) => {
    // Stage 31 S31-10: was a 500 (Invalid Date reached Prisma, backlog).
    const name = nm({ run }, "inq-baddate");
    const { res, body } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name, currency: "AED", submissionDate: "not-a-date" });
    expect(res.status(), JSON.stringify(body)).toBe(400);
    expect(body).toEqual({ error: "submissionDate must be a valid date (YYYY-MM-DD)" });
    expect(await listIds(as.admin, url(`/inquiries?search=${encodeURIComponent(name)}`), "inquiries")).toEqual([]);

    const inq = await f.inquiry();
    const p = await as.admin.patch(url(`/inquiries/${inq.id}`), { data: { name: `${inq.name}-x`, projectDeadline: "2026-13-01" } });
    expect(p.status(), await p.text()).toBe(400);
    expect(await p.json()).toEqual({ error: "projectDeadline must be a valid date (YYYY-MM-DD)" });
    expect(((await json<{ inquiry: Inquiry }>(await as.admin.get(url(`/inquiries/${inq.id}`)))).inquiry).name).toBe(inq.name);
  });

  test("a JSON body that is not an object (null) is 400 on create and on PATCH (the inquiry is not dismissed)", async ({ as, f, url }) => {
    // Stage 31 S31-10: was a 500 (`body.name` read on null, backlog). On PATCH a `null` body used to reach the
    // dismiss path.
    const post = await as.admin.post(url("/inquiries"), { data: Buffer.from("null"), headers: { "Content-Type": "application/json" } });
    expect(post.status(), await post.text()).toBe(400);
    expect(await post.json()).toEqual({ error: "Request body must be a JSON object" });
    const inq = await f.inquiry();
    const patch = await as.admin.patch(url(`/inquiries/${inq.id}`), { data: Buffer.from("null"), headers: { "Content-Type": "application/json" } });
    expect(patch.status(), await patch.text()).toBe(400);
    expect(await patch.json()).toEqual({ error: "Request body must be a JSON object" });
    expect(((await json<{ inquiry: Inquiry }>(await as.admin.get(url(`/inquiries/${inq.id}`)))).inquiry).status).toBe("NEW");
  });
});

// Stage 33 Batch 2 (S33-17): Inquiry.quickEstimate. A self-contained value snapshot, no UI yet.
type StoredEstimate = {
  v: number; currency: string; discountMode: string; discountValue: number; taxPct: number;
  lines: Array<Record<string, unknown>>; updatedAt: string; updatedByName: string;
};
type WithEstimate = Inquiry & { quickEstimate: StoredEstimate | null };

const estLine = (over: Record<string, unknown> = {}) => ({ itemName: "Partition", variantText: "Double glazed", unit: "m²", qty: 12.5, unitPrice: 3200, ...over });
const est = (over: Record<string, unknown> = {}) => ({ lines: [estLine()], discountMode: "amount", discountValue: 100, taxPct: 5, ...over });

test.describe("inquiries: quickEstimate", () => {
  const getEstimate = async (g: { get: (u: string) => Promise<APIResponse> }, u: string) =>
    (await json<{ inquiry: WithEstimate }>(await g.get(u))).inquiry;

  test("round-trip: POST stores a stamped snapshot, PATCH replaces it, null clears it; the list omits it", async ({ as, run, ledger, url }) => {
    const created = await createLedgered(as.admin, { run, ledger }, "inquiry", {
      name: nm({ run }, "inq-qe"), currency: "AED",
      quickEstimate: est({ currency: " aed ", v: 9, updatedAt: "2000-01-01T00:00:00.000Z", updatedByName: "Evil", componentTypeCode: "GLASS", extra: 1 }),
    });
    expect(created.res.status(), JSON.stringify(created.body)).toBe(201);
    const id = created.id!;
    const got = await getEstimate(as.member, url(`/inquiries/${id}`));
    expect(got.quickEstimate).toMatchObject({ v: 1, currency: "AED", discountMode: "amount", discountValue: 100, taxPct: 5, lines: [estLine()] });
    expect(got.quickEstimate!.updatedByName).not.toBe("Evil");
    expect(got.quickEstimate!.updatedByName.length).toBeGreaterThan(0);
    expect(new Date(got.quickEstimate!.updatedAt).getFullYear()).toBeGreaterThan(2020);
    expect(Object.keys(got.quickEstimate!).sort()).toEqual(["currency", "discountMode", "discountValue", "lines", "taxPct", "updatedAt", "updatedByName", "v"]);
    expect(got.quickEstimate!.lines).toHaveLength(1);

    const l = await json<{ inquiries: Array<Record<string, unknown>> }>(await as.admin.get(url(`/inquiries?search=${encodeURIComponent(got.name)}`)));
    expect(l.inquiries.map((x) => x.id)).toEqual([id]);
    expect(l.inquiries[0]).not.toHaveProperty("quickEstimate");

    const r = await as.admin.patch(url(`/inquiries/${id}`), { data: { quickEstimate: est({ lines: [estLine({ itemName: "Door", unit: "pcs", qty: 2 }), estLine()], discountMode: undefined, discountValue: 5 }) } });
    expect(r.status(), await r.text()).toBe(200);
    const after = await getEstimate(as.admin, url(`/inquiries/${id}`));
    expect(after.quickEstimate!.lines).toHaveLength(2);
    expect(after.quickEstimate).toMatchObject({ discountMode: "pct", discountValue: 5 });

    const c = await as.admin.patch(url(`/inquiries/${id}`), { data: { quickEstimate: null } });
    expect(c.status(), await c.text()).toBe(200);
    expect((await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate).toBeNull();
    expect((await getEstimate(as.admin, url(`/inquiries/${id}`))).status).toBe("NEW");
  });

  test("it never dismisses: a PATCH with only quickEstimate keeps the inquiry NEW, and other PATCHes keep the estimate", async ({ as, run, ledger, url }) => {
    const { id } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-qe-nd"), currency: "AED" });
    const r = await as.admin.patch(url(`/inquiries/${id}`), { data: { quickEstimate: est() } });
    expect(r.status(), await r.text()).toBe(200);
    expect((await json<{ inquiry: Inquiry }>(r)).inquiry.status).toBe("NEW");
    const saved = (await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate;
    expect(saved).not.toBeNull();
    const n = await as.admin.patch(url(`/inquiries/${id}`), { data: { projectLocation: "Sharjah" } });
    expect(n.status(), await n.text()).toBe(200);
    const after = await getEstimate(as.admin, url(`/inquiries/${id}`));
    expect(after.status).toBe("NEW");
    expect(after.quickEstimate).toEqual(saved);
  });

  test("validation: each bad value is 400 INVALID_QUICK_ESTIMATE and nothing is created or changed", async ({ as, run, ledger, url }) => {
    const cases: Array<[string, unknown]> = [
      ["empty lines", est({ lines: [] })],
      ["unit kg", est({ lines: [estLine({ unit: "kg" })] })],
      ["pcs qty 1.5", est({ lines: [estLine({ unit: "pcs", qty: 1.5 })] })],
      ["sq ft qty 3 decimals", est({ lines: [estLine({ unit: "sq ft", qty: 452.083 })] })],
      ["unit sqft (the price-entry spelling is not a line unit)", est({ lines: [estLine({ unit: "sqft" })] })],
      ["pct discount 101", est({ discountMode: "pct", discountValue: 101 })],
      ["discountMode fixed", est({ discountMode: "fixed" })],
      ["not an object", "x"],
      ["currency mismatch", est({ currency: "USD" })],
      ["array", [est()]],
      ["101 lines", est({ lines: Array.from({ length: 101 }, () => estLine()) })],
      ["lines not an array", est({ lines: estLine() })],
      ["negative qty", est({ lines: [estLine({ qty: -1 })] })],
      ["m2 qty 3 decimals", est({ lines: [estLine({ qty: 1.234 })] })],
      ["negative unitPrice", est({ lines: [estLine({ unitPrice: -5 })] })],
      ["string qty", est({ lines: [estLine({ qty: "12" })] })],
      ["blank itemName", est({ lines: [estLine({ itemName: "   " })] })],
      ["itemName 121 chars", est({ lines: [estLine({ itemName: "x".repeat(121) })] })],
      ["variantText 201 chars", est({ lines: [estLine({ variantText: "x".repeat(201) })] })],
      ["taxPct 100.5", est({ taxPct: 100.5 })],
      ["negative taxPct", est({ taxPct: -1 })],
      ["amount discount 3 decimals", est({ discountMode: "amount", discountValue: 1.234 })],
      ["negative amount discount", est({ discountMode: "amount", discountValue: -1 })],
    ];
    const keep = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-qe-val"), currency: "AED", quickEstimate: est() });
    expect(keep.res.status(), JSON.stringify(keep.body)).toBe(201);
    const before = (await getEstimate(as.admin, url(`/inquiries/${keep.id}`))).quickEstimate;
    for (const [name, quickEstimate] of cases) {
      const postName = nm({ run }, "inq-qe-bad");
      const p = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: postName, currency: "AED", quickEstimate });
      expect(p.res.status(), `POST ${name}`).toBe(400);
      expect(p.body, `POST ${name}`).toMatchObject({ code: "INVALID_QUICK_ESTIMATE" });
      expect(await listIds(as.admin, url(`/inquiries?search=${encodeURIComponent(postName)}`), "inquiries"), `POST ${name}`).toEqual([]);
      const r = await as.admin.patch(url(`/inquiries/${keep.id}`), { data: { quickEstimate } });
      expect(r.status(), `PATCH ${name}`).toBe(400);
      expect(await r.json(), `PATCH ${name}`).toMatchObject({ code: "INVALID_QUICK_ESTIMATE" });
    }
    const after = await getEstimate(as.admin, url(`/inquiries/${keep.id}`));
    expect(after.quickEstimate).toEqual(before);
    expect(after.status).toBe("NEW");
  });

  // Stage 36 S36-14: the additive per-line keys. Stored and returned on POST and PATCH; a bad value is the same 400;
  // a Stage 33 shaped line comes back without them. The server never checks them against live pricing.
  test("Stage 36 line keys: stored and returned on POST and PATCH, trimmed, never invented; bad values are 400", async ({ as, run, ledger, url }) => {
    const key = JSON.stringify({ category: "Single", thickness: "12 mm" });
    const priced = estLine({
      suggestedUnitPrice: 2800, suggestedUnit: "m2", combinationKey: key,
      description: "  Standard single glazed  ", descriptionEdited: true, attachDescription: true,
    });
    const created = await createLedgered(as.admin, { run, ledger }, "inquiry", {
      name: nm({ run }, "inq-qe-s36"), currency: "AED", quickEstimate: est({ lines: [priced, estLine({ itemName: "Door", unit: "pcs", qty: 2 })] }),
    });
    expect(created.res.status(), JSON.stringify(created.body)).toBe(201);
    const id = created.id!;
    const got = (await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate!;
    expect(got.lines[0]).toEqual({
      ...estLine(), suggestedUnitPrice: 2800, suggestedUnit: "m2", combinationKey: key,
      description: "Standard single glazed", descriptionEdited: true, attachDescription: true,
    });
    // the Stage 33 shaped line next to it has none of the new keys
    expect(Object.keys(got.lines[1]).sort()).toEqual(["itemName", "qty", "unit", "unitPrice", "variantText"]);

    // PATCH replaces: nulls are kept as nulls, a blank description becomes null
    const r = await as.admin.patch(url(`/inquiries/${id}`), {
      data: { quickEstimate: est({ lines: [estLine({ suggestedUnitPrice: null, suggestedUnit: null, combinationKey: null, description: "   ", attachDescription: false })] }) },
    });
    expect(r.status(), await r.text()).toBe(200);
    const after = (await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate!;
    expect(after.lines[0]).toEqual({ ...estLine(), suggestedUnitPrice: null, suggestedUnit: null, combinationKey: null, description: null, attachDescription: false });

    const bad: Array<[string, Record<string, unknown>]> = [
      ["suggestedUnitPrice negative", { suggestedUnitPrice: -1 }],
      ["suggestedUnitPrice 3 decimals", { suggestedUnitPrice: 1.234 }],
      ["suggestedUnitPrice string", { suggestedUnitPrice: "5" }],
      ["suggestedUnit sq ft", { suggestedUnit: "sq ft" }],
      ["combinationKey 1001 chars", { combinationKey: "x".repeat(1001) }],
      ["combinationKey number", { combinationKey: 5 }],
      ["description 501 chars", { description: "x".repeat(501) }],
      ["description number", { description: 7 }],
      ["descriptionEdited string", { descriptionEdited: "yes" }],
      ["attachDescription number", { attachDescription: 1 }],
    ];
    const before = (await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate;
    for (const [name, extra] of bad) {
      const postName = nm({ run }, "inq-qe-s36bad");
      const p = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: postName, currency: "AED", quickEstimate: est({ lines: [estLine(extra)] }) });
      expect(p.res.status(), `POST ${name}`).toBe(400);
      expect(p.body, `POST ${name}`).toMatchObject({ code: "INVALID_QUICK_ESTIMATE" });
      const q = await as.admin.patch(url(`/inquiries/${id}`), { data: { quickEstimate: est({ lines: [estLine(extra)] }) } });
      expect(q.status(), `PATCH ${name}`).toBe(400);
      expect(await q.json(), `PATCH ${name}`).toMatchObject({ code: "INVALID_QUICK_ESTIMATE" });
    }
    expect((await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate).toEqual(before);
  });

  // Stage 36 Batch 5 (S36-13, S36-14, API AC3): "sq ft" is a third line unit. qty keeps 2 decimals like m2; the
  // sq ft price unit is stored as `suggestedUnit: "sqft"`; there is still no top-level unit key; a mixed estimate is valid.
  test("Stage 36 B5 sq ft: unit \"sq ft\" lines are stored with their suggestedUnit, qty up to 2 dp, mixed units allowed", async ({ as, run, ledger, url }) => {
    const sq = estLine({ unit: "sq ft", qty: 452.08, unitPrice: 260, suggestedUnitPrice: 260, suggestedUnit: "sqft", combinationKey: JSON.stringify({ category: "Single" }) });
    const created = await createLedgered(as.admin, { run, ledger }, "inquiry", {
      name: nm({ run }, "inq-qe-sqft"), currency: "AED", quickEstimate: est({ lines: [sq, estLine({ unit: "m²", qty: 2 }), estLine({ itemName: "Door", unit: "pcs", qty: 1 })] }),
    });
    expect(created.res.status(), JSON.stringify(created.body)).toBe(201);
    const got = (await getEstimate(as.admin, url(`/inquiries/${created.id}`))).quickEstimate!;
    expect(got.lines[0]).toMatchObject({ unit: "sq ft", qty: 452.08, unitPrice: 260, suggestedUnit: "sqft", suggestedUnitPrice: 260 });
    expect(got.lines.map((l) => l.unit)).toEqual(["sq ft", "m²", "pcs"]);
    expect(Object.keys(got).sort()).not.toContain("areaUnit");
    // PATCH back to m2 replaces the lines
    const r = await as.admin.patch(url(`/inquiries/${created.id}`), { data: { quickEstimate: est({ lines: [estLine({ qty: 42, unit: "m²" })] }) } });
    expect(r.status(), await r.text()).toBe(200);
    expect((await getEstimate(as.admin, url(`/inquiries/${created.id}`))).quickEstimate!.lines.map((l) => l.unit)).toEqual(["m²"]);
  });

  test("currency: PATCH currency + estimate in the new currency is 200; PATCH currency alone leaves the estimate's old currency", async ({ as, run, ledger, url }) => {
    const { id } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-qe-cur"), currency: "AED", quickEstimate: est() });
    const ok = await as.admin.patch(url(`/inquiries/${id}`), { data: { currency: "usd", quickEstimate: est({ currency: "USD" }) } });
    expect(ok.status(), await ok.text()).toBe(200);
    expect((await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate!.currency).toBe("USD");
    // stored currency is now USD: an estimate sent as AED without changing currency is a mismatch
    const bad = await as.admin.patch(url(`/inquiries/${id}`), { data: { quickEstimate: est({ currency: "AED" }) } });
    expect(bad.status()).toBe(400);
    const drift = await as.admin.patch(url(`/inquiries/${id}`), { data: { currency: "INR" } });
    expect(drift.status(), await drift.text()).toBe(200);
    const g = await getEstimate(as.admin, url(`/inquiries/${id}`));
    expect(g.currency).toBe("INR");
    expect(g.quickEstimate!.currency).toBe("USD");
  });

  test("boundaries are accepted: 100 lines, a fixed amount above the subtotal, absent variantText/tax, POST null", async ({ as, run, ledger, url }) => {
    const none = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-qe-null"), currency: "AED", quickEstimate: null });
    expect(none.res.status(), JSON.stringify(none.body)).toBe(201);
    expect((await getEstimate(as.admin, url(`/inquiries/${none.id}`))).quickEstimate).toBeNull();
    const lines = Array.from({ length: 100 }, () => ({ itemName: "Door", unit: "pcs", qty: 0, unitPrice: 0 }));
    const r = await as.admin.patch(url(`/inquiries/${none.id}`), { data: { quickEstimate: { lines, discountMode: "amount", discountValue: 999999.99 } } });
    expect(r.status(), await r.text()).toBe(200);
    const got = (await getEstimate(as.admin, url(`/inquiries/${none.id}`))).quickEstimate!;
    expect(got.lines).toHaveLength(100);
    expect(got.lines[0]).toMatchObject({ itemName: "Door", variantText: "", unit: "pcs", qty: 0, unitPrice: 0 });
    expect(got).toMatchObject({ discountMode: "amount", discountValue: 999999.99, taxPct: 0, currency: "AED" });
  });

  test("NEW gate: after dismiss a PATCH (estimate or clear) is 409 and the stored value is unchanged", async ({ as, run, ledger, url }) => {
    const { id } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-qe-gate"), currency: "AED", quickEstimate: est() });
    const before = (await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate;
    const d = await as.admin.patch(url(`/inquiries/${id}`), { data: { externalCompanyId: "ignored" } });
    expect(d.status(), await d.text()).toBe(200);
    for (const quickEstimate of [est({ discountValue: 7, discountMode: "pct" }), null]) {
      const r = await as.admin.patch(url(`/inquiries/${id}`), { data: { quickEstimate } });
      expect(r.status(), await r.text()).toBe(409);
      expect(await r.json()).toEqual({ error: "Only NEW inquiries can be edited." });
    }
    const after = await getEstimate(as.admin, url(`/inquiries/${id}`));
    expect(after.status).toBe("DISMISSED");
    expect(after.quickEstimate).toEqual(before);
  });

  test("cross-company: an external user PATCHing another company's inquiry estimate is 404 and nothing changes", async ({ as, f, run, ledger, url }) => {
    const otherCo = await f.externalCompany();
    const { id } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-qe-idor"), currency: "AED", externalCompanyId: otherCo.id, quickEstimate: est() });
    const before = (await getEstimate(as.admin, url(`/inquiries/${id}`))).quickEstimate;
    expect(before).not.toBeNull();
    const r = await as.distributor.patch(url(`/inquiries/${id}`), { data: { quickEstimate: est({ discountValue: 1, discountMode: "pct" }) } });
    expect(r.status(), await r.text()).toBe(404);
    const c = await as.distributor.patch(url(`/inquiries/${id}`), { data: { quickEstimate: null } });
    expect(c.status()).toBe(404);
    const after = await getEstimate(as.admin, url(`/inquiries/${id}`));
    expect(after.quickEstimate).toEqual(before);
    expect(after.status).toBe("NEW");
  });
});

// Stage 34 Q2 / Q4: `project` on the detail GET, `projectId` + `estimateTotal` on the list rows.
test.describe("inquiries: Stage 34 project link and estimate total", () => {
  type ListRow = Record<string, unknown> & { id: string };
  const rowFor = async (g: { get: (u: string) => Promise<APIResponse> }, u: string, id: string) =>
    (await json<{ inquiries: ListRow[] }>(await g.get(u))).inquiries.find((x) => x.id === id);

  test("Q2: detail `project` is null while NEW, then {id, projectNumber, name} once converted; the list row carries projectId; deleting the project clears both", async ({ as, run, ledger, url }) => {
    const archCoId = await distributorCompanyId({ run, as });
    const { id, body } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-q2"), currency: "AED", externalCompanyId: archCoId });
    expect(id, JSON.stringify(body)).not.toBeNull();
    const name = (body.inquiry as Inquiry).name;
    const search = url(`/inquiries?search=${encodeURIComponent(name)}`);
    type Detail = Inquiry & { project: { id: string; projectNumber: number; name: string } | null };
    const detail = async (g: { get: (u: string) => Promise<APIResponse> }) => (await json<{ inquiry: Detail }>(await g.get(url(`/inquiries/${id}`)))).inquiry;

    expect((await detail(as.admin)).project).toBeNull();
    expect((await rowFor(as.admin, search, id!))?.projectId).toBeNull();

    const c = await as.admin.post(url(`/inquiries/${id}/convert`));
    expect(c.status(), await c.text()).toBe(201);
    const project = ((await c.json()) as { project: { id: string; projectNumber: number; name: string } }).project;
    ledger.add({ kind: "project", id: project.id, orgSlug: run.testOrg.slug, label: project.name });

    for (const who of [as.admin, as.member, as.distributor, as.architect]) {
      // internal users and the inquiry's own company (distributor, architect) all own the project
      expect((await detail(who)).project).toEqual({ id: project.id, projectNumber: project.projectNumber, name: project.name });
      expect((await rowFor(who, search, id!))?.projectId).toBe(project.id);
    }
    expect(Object.keys((await detail(as.admin)).project!).sort()).toEqual(["id", "name", "projectNumber"]);

    const del = await as.admin.delete(url(`/projects/${project.id}`));
    expect(del.status(), await del.text()).toBe(200);
    ledger.remove(project.id);
    expect((await detail(as.admin)).project).toBeNull();
    expect((await rowFor(as.admin, search, id!))?.projectId).toBeNull();
  });

  test("Q2: another company's external user gets 404 for a converted inquiry, so its project is never exposed", async ({ as, f, run, ledger, url }) => {
    const otherCo = await f.externalCompany();
    const { id } = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-q2-idor"), currency: "AED", externalCompanyId: otherCo.id });
    const c = await as.admin.post(url(`/inquiries/${id}/convert`));
    expect(c.status(), await c.text()).toBe(201);
    const project = ((await c.json()) as { project: { id: string; name: string } }).project;
    ledger.add({ kind: "project", id: project.id, orgSlug: run.testOrg.slug, label: project.name });
    const r = await as.distributor.get(url(`/inquiries/${id}`));
    expect(r.status(), await r.text()).toBe(404);
    expect(JSON.stringify(await r.json())).not.toContain(project.id);
    expect(await listIds(as.distributor, url(`/inquiries?search=${encodeURIComponent((await json<{ inquiry: Inquiry }>(await as.admin.get(url(`/inquiries/${id}`)))).inquiry.name)}`), "inquiries")).toEqual([]);
  });

  test("Q4: list rows carry estimateTotal = computeEstimate of the stored snapshot (null without one) and never quickEstimate or lines", async ({ as, run, ledger, url }) => {
    // 12.5 m2 x 3200 = 40,000.00; amount discount 100 -> 39,900.00; tax 5% = 1,995.00 -> 41,895.00
    const withEst = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-q4"), currency: "AED", quickEstimate: est() });
    const without = await createLedgered(as.admin, { run, ledger }, "inquiry", { name: nm({ run }, "inq-q4-none"), currency: "AED" });
    expect(withEst.id && without.id).toBeTruthy();
    const a = await rowFor(as.admin, url(`/inquiries?search=${encodeURIComponent((withEst.body.inquiry as Inquiry).name)}`), withEst.id!);
    expect(a?.estimateTotal).toEqual({ currency: "AED", grandTotal: 41895 });
    expect(a).not.toHaveProperty("quickEstimate");
    expect(JSON.stringify(a)).not.toContain("variantText");
    const b = await rowFor(as.admin, url(`/inquiries?search=${encodeURIComponent((without.body.inquiry as Inquiry).name)}`), without.id!);
    expect(b?.estimateTotal).toBeNull();
    expect(b).not.toHaveProperty("quickEstimate");

    // a percentage discount and a replaced estimate are recomputed on read
    const r = await as.admin.patch(url(`/inquiries/${withEst.id}`), { data: { quickEstimate: est({ discountMode: "pct", discountValue: 10 }) } });
    expect(r.status(), await r.text()).toBe(200);
    // 40,000 - 10% = 36,000; tax 5% = 1,800 -> 37,800
    const a2 = await rowFor(as.admin, url(`/inquiries?search=${encodeURIComponent((withEst.body.inquiry as Inquiry).name)}`), withEst.id!);
    expect(a2?.estimateTotal).toEqual({ currency: "AED", grandTotal: 37800 });
  });
});
