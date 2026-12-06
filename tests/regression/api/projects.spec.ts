/**
 * Projects: list/create, get/patch/delete, reset, config-update (GET/POST), submit-design, recompute,
 * calculation.
 *
 * Gates (route source): every verb is "any authenticated org member" — no permission. List visibility
 * (lib/data/projects.ts listProjectsPaginated): scope=mine → creator; scope=all → external users see only
 * their company's projects. DRAFT-only: PATCH, DELETE, reset, recompute, config-update GET/POST.
 *
 * Test-Org projects come from `f.project` / `f.wall` or `createLedgered` (ledgered kind `project`; the
 * DRAFT-only DELETE is how teardown removes them, so every rgrSetProjectStatus is reverted in a finally).
 * Org-B projects (foreign-id probes) go with org B at teardown.
 */
import type { APIResponse } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { covers } from "../fixtures/covers";
import { SaClient, createAllowance, type Guarded } from "../fixtures/clients";
import { globalStateFailuresFile, withRecordedGlobalState } from "../fixtures/global-state";
import { withTestOrgConfigLock } from "../fixtures/config-window";
import { pending, restorePendingRenames } from "../fixtures/pending-restore";
import type { Factories } from "../fixtures/factories";
import { registerNegatives, GHOST, type Ctx } from "./api-matrix";
import {
  orgApi,
  tag,
  glassConfig,
  expectSubmitted,
  oneCellDesign,
  foreignProjectId,
  foreignCompanyId,
  distributorCompanyId,
  createLedgered,
  listIds,
} from "./project-helpers";
import {
  readConfigSnapshot,
  readCalculation,
  readProjectState,
  rgrSetProjectStatus,
  rgrSetSelectionConfig,
} from "../../e2e/db-helpers";

covers("GET /api/v1/orgs/[orgSlug]/projects");
covers("POST /api/v1/orgs/[orgSlug]/projects");
covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]");
covers("PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]");
covers("DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]");
covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]/calculation");
covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]/config-update");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/config-update");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/recompute");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/reset");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/submit-design");

type Project = {
  id: string;
  name: string;
  status: string;
  currency: string;
  projectNumber: number;
  companyProjectNumber: number | null;
  destinationCountry: string;
  externalCompanyId: string | null;
  createdByUserId: string;
  formulaSetId: string | null;
  designSubmittedAt: string | null;
  organizationId: string;
};
type Snapshot = { takenAt: string; componentTypes: { id: string; code: string; name: string }[] };
type Problem = { kind: string; scope: string; message: string; reason?: string; locus?: Record<string, unknown> };

const nm = (c: Pick<Ctx, "run">, what: string) => `${c.run.prefix}${what}-${tag()}`;

const negative = (verb: "GET" | "POST", sub: string, malformedJson?: boolean) => ({
  key: `${verb} /api/v1/orgs/[orgSlug]/projects/[projectId]/${sub}`,
  method: verb,
  path: () => `/projects/${GHOST}/${sub}`,
  unknownId: () => `/projects/${GHOST}/${sub}`,
  foreignId: async (c: Ctx) => `/projects/${await foreignProjectId(c)}/${sub}`,
  ...(malformedJson === undefined ? {} : { malformedJson }),
});

registerNegatives([
  { key: "GET /api/v1/orgs/[orgSlug]/projects", method: "GET", path: () => "/projects" },
  {
    key: "POST /api/v1/orgs/[orgSlug]/projects",
    method: "POST",
    path: () => "/projects",
    body: (c) => ({ name: nm(c, "neg-proj") }), // no currency → a leaked gate still creates nothing
    invalid: [
      { name: "{} (name and currency are required)", body: {}, status: 400 },
      { name: "missing currency", body: (c: Ctx) => ({ name: nm(c, "neg-proj") }), status: 400 },
      { name: "blank name", body: { name: "  ", currency: "AED" }, status: 400 },
      { name: "non-string currency", body: (c: Ctx) => ({ name: nm(c, "neg-proj"), currency: 1 }), status: 400 },
      { name: 'externalCompanyId "does-not-exist"', body: (c: Ctx) => ({ name: nm(c, "neg-proj"), currency: "AED", externalCompanyId: "does-not-exist" }), status: 400 },
      { name: "externalCompanyId of an org-B company", body: async (c: Ctx) => ({ name: nm(c, "neg-proj"), currency: "AED", externalCompanyId: await foreignCompanyId(c) }), status: 400 },
    ],
  },
  {
    key: "GET /api/v1/orgs/[orgSlug]/projects/[projectId]",
    method: "GET",
    path: () => `/projects/${GHOST}`,
    unknownId: () => `/projects/${GHOST}`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}`,
  },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]",
    method: "PATCH",
    path: () => `/projects/${GHOST}`,
    body: (c) => ({ name: nm(c, "neg-proj") }),
    unknownId: () => `/projects/${GHOST}`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}`,
    invalid: [
      { name: "blank name", body: { name: "   " }, status: 400 },
      { name: "blank currency", body: { currency: " " }, status: 400 },
    ],
  },
  {
    key: "DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]",
    method: "DELETE",
    path: () => `/projects/${GHOST}`,
    unknownId: () => `/projects/${GHOST}`,
    foreignId: async (c) => `/projects/${await foreignProjectId(c)}`,
  },
  negative("GET", "calculation"),
  negative("GET", "config-update"),
  negative("POST", "config-update"), // reads { fixes } → malformed JSON is a 400
  negative("POST", "recompute", false), // these three never read a body
  negative("POST", "reset", false),
  negative("POST", "submit-design", false),
]);

/** f.wall + one GLASS selection filling the wall's only cell: ready for Submit Design. */
async function readyWall(f: Factories, admin: Guarded, url: (p: string) => string) {
  // S31-7: the config's codes must be Test-Org dropdown choices BEFORE the project (and its snapshot) exists
  const cfg = await glassConfig(f);
  const w = await f.wall();
  const sel = await f.selection(w.projectId, "GLASS", cfg);
  const p = await admin.patch(url(`/partitions/${w.partitionId}`), { data: { heightMm: 2400, design: oneCellDesign(sel.id) } });
  expect(p.status(), await p.text()).toBe(200);
  return { ...w, selectionId: sel.id };
}

async function submitted(f: Factories, admin: Guarded, url: (p: string) => string) {
  const w = await readyWall(f, admin, url);
  await expectSubmitted(await admin.post(url(`/projects/${w.projectId}/submit-design`)));
  return w;
}

const json = async <T>(r: APIResponse): Promise<T> => (await r.json()) as T;

test.describe("projects: create / read / patch / list", () => {
  test("create → get → list: server-derived fields; configSnapshot only on GET by id", async ({ as, run, ledger, url, orgB }) => {
    const name = nm({ run }, "proj");
    const { res, id, body } = await createLedgered(as.admin, { run, ledger }, "project", {
      name: ` ${name} `, currency: " inr ", projectLocation: " Pune ", destinationCountry: "India", submissionDate: "2026-03-01", endClientName: " EC ",
    });
    expect(res.status(), JSON.stringify(body)).toBe(201);
    const p = body.project as Project & Record<string, unknown>;
    expect(p).toMatchObject({
      name, currency: "INR", projectLocation: "Pune", destinationCountry: "", status: "DRAFT", externalCompanyId: null,
      companyProjectNumber: null, organizationId: run.testOrg.id, createdByUserId: run.users.admin.id, designSubmittedAt: null,
      submissionDate: "2026-03-01T00:00:00.000Z", endClientName: "EC",
    });
    expect(p.projectNumber).toEqual(expect.any(Number));
    expect(p).not.toHaveProperty("configSnapshot");
    expect((await readProjectState(id!)).formulaSetId).toBe(p.formulaSetId);
    expect(p.formulaSetId).toEqual(expect.any(String));

    // Switch to as.member (internal role): admin-created project has no externalCompanyId,
    // so external users can no longer see it post-fix (D-1 class).
    const g = await as.member.get(url(`/projects/${id}`));
    expect(g.status(), await g.text()).toBe(200);
    const got = (await json<{ project: Project & { configSnapshot: Snapshot; selectionCount: number; partitionCount: number; createdBy: unknown; externalCompany: unknown; inquiry: unknown } }>(g)).project;
    expect(got).toMatchObject({ id, name, selectionCount: 0, partitionCount: 0, externalCompany: null, inquiry: null });
    expect(got.createdBy).toEqual({ id: run.users.admin.id, username: run.users.admin.username });
    expect(got.configSnapshot.componentTypes.map((t) => t.code)).toEqual(expect.arrayContaining(["GLASS", "DOOR"]));
    expect(got.configSnapshot).toEqual(await readConfigSnapshot(id!));

    const l = await as.admin.get(url(`/projects?search=${encodeURIComponent(name)}`));
    expect(l.status()).toBe(200);
    const list = await json<{ projects: (Project & Record<string, unknown>)[]; total: number; page: number; pageSize: number }>(l);
    expect(list).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(list.projects[0].id).toBe(id);
    expect(list.projects[0]).not.toHaveProperty("configSnapshot"); // lists omit it (Stage 22 D-10)

    const b = await orgB.get(orgApi(run.orgB.slug, `/projects?search=${encodeURIComponent(name)}`));
    expect(((await b.json()) as { total: number }).total).toBe(0);
  });

  test("company-linked create: destination derived, per-company number; bad company → 400 \"Selected company is invalid.\"", async ({ as, f, run, ledger, url }) => {
    const india = await f.externalCompany(undefined, { country: "INDIA", defaultCurrency: "INR" });
    const a = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-in"), currency: "INR", externalCompanyId: india.id });
    expect(a.res.status(), JSON.stringify(a.body)).toBe(201);
    expect(a.body.project).toMatchObject({ destinationCountry: "India", externalCompanyId: india.id, companyProjectNumber: 1, endClientGstNumber: null });
    const b = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-in"), currency: "INR", externalCompanyId: india.id });
    expect(b.body.project).toMatchObject({ companyProjectNumber: 2 });

    const name = nm({ run }, "proj-badco");
    const bad = await createLedgered(as.admin, { run, ledger }, "project", { name, currency: "AED", externalCompanyId: "does-not-exist" });
    expect(bad.res.status()).toBe(400);
    expect(bad.body).toEqual({ error: "Selected company is invalid." });
    expect(await listIds(as.admin, url(`/projects?search=${encodeURIComponent(name)}`), "projects")).toEqual([]);
    const empty = await as.admin.post(url("/projects"), { data: {} });
    expect(empty.status()).toBe(400);
    expect(await empty.json()).toEqual({ error: "name and currency are required" });
  });

  test("PATCH round-trip on DRAFT; company + destination locked; blank name/currency → 400; non-DRAFT → 409", async ({ as, f, run, ledger, url }) => {
    const co = await f.externalCompany();
    const other = await f.externalCompany();
    const { id, body } = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-p"), currency: "AED", externalCompanyId: co.id, projectLocation: "Dubai" });
    expect(id, JSON.stringify(body)).not.toBeNull();
    const renamed = `${(body.project as Project).name}-renamed`;
    const p = await as.member.patch(url(`/projects/${id}`), {
      data: { name: ` ${renamed} `, currency: "usd", projectLocation: "", mainContractorName: " MC ", projectDeadline: "2027-01-01", externalCompanyId: other.id, destinationCountry: "India", status: "SUBMITTED" },
    });
    expect(p.status(), await p.text()).toBe(200);
    const after = (await json<{ project: Project & Record<string, unknown> }>(p)).project;
    expect(after).toMatchObject({
      name: renamed, currency: "USD", projectLocation: null, mainContractorName: "MC", projectDeadline: "2027-01-01T00:00:00.000Z",
      externalCompanyId: co.id, destinationCountry: "UAE", status: "DRAFT",
    });
    expect(after).not.toHaveProperty("configSnapshot");

    for (const [data, error] of [[{ name: "  " }, "name cannot be empty"], [{ currency: "" }, "currency cannot be empty"]] as const) {
      const r = await as.admin.patch(url(`/projects/${id}`), { data });
      expect(r.status()).toBe(400);
      expect(await r.json()).toEqual({ error });
    }
    try {
      await rgrSetProjectStatus(id!, "SUBMITTED");
      const r = await as.admin.patch(url(`/projects/${id}`), { data: { name: `${renamed}-x` } });
      expect(r.status()).toBe(409);
      expect(await r.json()).toEqual({ error: "This project cannot be edited — only DRAFT projects are editable." });
    } finally {
      await rgrSetProjectStatus(id!, "DRAFT");
    }
    expect((await json<{ project: Project }>(await as.admin.get(url(`/projects/${id}`)))).project.name).toBe(renamed);
  });

  // Stage 42b (Q-D79, Q-D93): the 8 main-contractor contact and billing details on a project.
  test("main contractor details: create trims and nulls blanks, PATCH absent = unchanged, blank clears, bad email or over-cap is 400 (AC5)", async ({ as, run, ledger, url }) => {
    const keys = ["ContactName", "Phone", "Email", "AddressLine1", "AddressLine2", "City", "State", "TaxNumber"].map((k) => `mainContractor${k}`);
    const full = {
      mainContractorContactName: "Raj Mehta", mainContractorPhone: "+91 22 5550 100", mainContractorEmail: "raj@mc.example",
      mainContractorAddressLine1: "12 Link Road", mainContractorAddressLine2: "Andheri", mainContractorCity: "Mumbai",
      mainContractorState: "Maharashtra", mainContractorTaxNumber: "27AAAAA0000A1Z5",
    };
    const { id, res, body } = await createLedgered(as.admin, { run, ledger }, "project", {
      name: nm({ run }, "proj-mc"), currency: "AED", ...full, mainContractorPhone: "  +91 22 5550 100 ", mainContractorState: "  ",
    });
    expect(res.status(), JSON.stringify(body)).toBe(201);
    expect(body.project).toMatchObject({ ...full, mainContractorState: null });
    const plain = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-mc0"), currency: "AED" });
    expect(plain.body.project).toMatchObject(Object.fromEntries(keys.map((k) => [k, null])));
    const read = async () => (await json<{ project: Record<string, unknown> }>(await as.admin.get(url(`/projects/${id}`)))).project;

    const p = await as.admin.patch(url(`/projects/${id}`), { data: { mainContractorState: " Goa ", mainContractorPhone: "" } });
    expect(p.status(), await p.text()).toBe(200);
    expect(await read()).toMatchObject({ ...full, mainContractorState: "Goa", mainContractorPhone: null });
    // an unrelated PATCH leaves every detail untouched
    expect((await as.admin.patch(url(`/projects/${id}`), { data: { projectLocation: "Pune" } })).status()).toBe(200);
    expect(await read()).toMatchObject({ mainContractorState: "Goa", mainContractorPhone: null, mainContractorEmail: "raj@mc.example" });
    const clr = await as.admin.patch(url(`/projects/${id}`), { data: { mainContractorCity: null } });
    expect(clr.status(), await clr.text()).toBe(200);
    expect((await read()).mainContractorCity).toBeNull();

    const badCreate = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-mc-bad"), currency: "AED", mainContractorEmail: "nope" });
    expect(badCreate.res.status(), JSON.stringify(badCreate.body)).toBe(400);
    expect(JSON.stringify(badCreate.body)).toContain("mainContractorEmail");
    expect(badCreate.id).toBeNull();
    for (const data of [{ mainContractorEmail: "nope" }, { mainContractorTaxNumber: "t".repeat(201) }]) {
      const r = await as.admin.patch(url(`/projects/${id}`), { data });
      expect(r.status(), JSON.stringify(Object.keys(data))).toBe(400);
      expect(((await r.json()) as { error: string }).error).toContain(Object.keys(data)[0]);
    }
    expect(await read()).toMatchObject({ mainContractorEmail: "raj@mc.example", mainContractorTaxNumber: "27AAAAA0000A1Z5" });
  });

  test("visibility: external users list only their company's projects; scope=mine filters by creator; company forced on create", async ({ as, f, run, ledger, url }) => {
    const distCo = await distributorCompanyId({ run, as });
    const otherCo = await f.externalCompany();
    const base = nm({ run }, "pvis");
    const mk = async (suffix: string, extra: Record<string, unknown>, who = as.admin) => {
      const r = await createLedgered(who, { run, ledger }, "project", { name: `${base}-${suffix}`, currency: "AED", ...extra });
      expect(r.res.status(), JSON.stringify(r.body)).toBe(201);
      return r.body.project as Project;
    };
    const own = await mk("own", { externalCompanyId: distCo });
    const foreign = await mk("other", { externalCompanyId: otherCo.id });
    const none = await mk("none", {});
    const byArch = await mk("byarch", { externalCompanyId: otherCo.id }, as.architect);
    expect(byArch.externalCompanyId).toBe(distCo); // the session's company wins
    expect(byArch.createdByUserId).toBe(run.users.architect.id);

    const q = (extra = "") => url(`/projects?search=${encodeURIComponent(base)}${extra}`);
    const sorted = (xs: string[]) => [...xs].sort();
    expect(sorted(await listIds(as.distributor, q(), "projects"))).toEqual(sorted([own.id, byArch.id]));
    expect(sorted(await listIds(as.architect, q(), "projects"))).toEqual(sorted([own.id, byArch.id]));
    expect(sorted(await listIds(as.member, q(), "projects"))).toEqual(sorted([own.id, foreign.id, none.id, byArch.id]));
    expect(sorted(await listIds(as.distributor, q(`&externalCompanyId=${otherCo.id}`), "projects"))).toEqual(sorted([own.id, byArch.id]));
    expect(await listIds(as.admin, q(`&externalCompanyId=${otherCo.id}`), "projects")).toEqual([foreign.id]);
    expect(sorted(await listIds(as.admin, q("&scope=mine"), "projects"))).toEqual(sorted([own.id, foreign.id, none.id]));
    expect(await listIds(as.architect, q("&scope=mine"), "projects")).toEqual([byArch.id]);
    expect(await listIds(as.distributor, q("&scope=mine"), "projects")).toEqual([]);
  });

  // Hotfix 2026-10-05: positive own-company path — an external user reads a project they own.
  // (The 3 switches to as.member above handle company-less projects; this keeps external-role GET coverage.)
  test("external user reads their own company's project by id → 200 with configSnapshot (positive own-company)", async ({ as, run, ledger, url }) => {
    const distCoId = await distributorCompanyId({ run, as });
    const { res, id, body } = await createLedgered(as.distributor, { run, ledger }, "project", { name: nm({ run }, "own-get"), currency: "AED" });
    expect(res.status(), JSON.stringify(body)).toBe(201);
    expect((body.project as Project).externalCompanyId).toBe(distCoId); // API forces own company on create
    const g = await as.distributor.get(url(`/projects/${id!}`));
    expect(g.status(), await g.text()).toBe(200);
    const got = (await json<{ project: Project & { configSnapshot: Snapshot; selectionCount: number } }>(g)).project;
    expect(got).toMatchObject({ id: id!, externalCompanyId: distCoId, selectionCount: 0 });
    expect(got.configSnapshot).toBeTruthy();
  });

  // Hotfix 2026-10-05 (backlog "Cross-company access by id"): company ownership is applied on every by-id path.
  test("an external user cannot read or edit another company's project by id (404, like a missing id)", async ({ as, f, run, ledger, url }) => {
    const otherCo = await f.externalCompany();
    const { id, body } = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-idor"), currency: "AED", externalCompanyId: otherCo.id });
    expect(id, JSON.stringify(body)).not.toBeNull();
    const name = (body.project as Project).name;
    expect(await listIds(as.distributor, url(`/projects?search=${encodeURIComponent(name)}`), "projects")).toEqual([]);
    const g = await as.distributor.get(url(`/projects/${id}`));
    expect(g.status(), await g.text()).toBe(404);
    const ghost = await as.distributor.get(url(`/projects/${GHOST}`));
    expect(await g.json()).toEqual(await ghost.json()); // a foreign id leaks nothing a missing id would not
    const p = await as.distributor.patch(url(`/projects/${id}`), { data: { name: `${name}-by-dist` } });
    expect(p.status(), await p.text()).toBe(404);
    expect((await json<{ project: Project }>(await as.admin.get(url(`/projects/${id}`)))).project.name).toBe(name);
    // internal baseline: the Company Member still reads any company's project
    expect((await as.member.get(url(`/projects/${id}`))).status()).toBe(200);
  });

  // Stage 31 S31-5: the hotfix built a company-less external user by deleting their company (users.externalCompanyId -> NULL).
  // That path is closed: a company that still has a user (or a project / inquiry) is refused with 409. The fail-closed
  // scope for legacy company-less rows (HF-3: matches nothing) is now pinned by tests/unit/ownership.test.ts.
  test("a company that still has a user cannot be deleted (409): the external user keeps their company", async ({ as, f, url }) => {
    const u = await f.user("distributor"); // the factory creates + ledgers its company
    const g = await as.admin.get(url(`/users/${u.id}`));
    const coId = ((await g.json()) as { user: { externalCompanyId: string | null } }).user.externalCompanyId;
    expect(coId).toEqual(expect.any(String));
    const d = await as.admin.delete(url(`/external-companies/${coId}`));
    expect(d.status(), await d.text()).toBe(409);
    expect(await d.json()).toEqual({ error: "This company still has 1 user(s). Reassign or remove them first.", code: "COMPANY_HAS_RECORDS" });
    const after = (await (await as.admin.get(url(`/users/${u.id}`))).json()) as { user: { externalCompanyId: string | null } };
    expect(after.user.externalCompanyId).toBe(coId);
  });

  test("POST ignores a client-supplied status: the project is created DRAFT and is deletable", async ({ as, run, ledger, url }) => {
    // Stage 31 S31-11: was stored verbatim (an unknown value left the project locked, backlog).
    const { res, id, body } = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-status"), currency: "AED", status: "rgr-NOT-A-STATUS" });
    try {
      expect(res.status(), JSON.stringify(body)).toBe(201);
      expect((body.project as Project).status).toBe("DRAFT");
      expect((await as.admin.delete(url(`/projects/${id}`))).status()).toBe(200); // DRAFT → deletable via API
    } finally {
      // If the DRAFT force ever regresses the stored status is the junk value and teardown (DRAFT-only delete)
      // could not remove the row: reset it, but only when the created row is not DRAFT.
      if (id && (body.project as Project | undefined)?.status !== "DRAFT") await rgrSetProjectStatus(id, "DRAFT");
    }
  });

  test("currency is validated: EUR is 400 on create and on PATCH (nothing created / changed); usd is stored as USD", async ({ as, f, run, ledger, url }) => {
    // Stage 31 S31-11: was accepted verbatim (backlog); the forms offer INR/AED/USD.
    const bad = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-eur"), currency: "eur" });
    expect(bad.res.status(), JSON.stringify(bad.body)).toBe(400);
    expect(bad.body).toEqual({ error: "currency must be one of INR, AED, USD" });
    const ok = await createLedgered(as.admin, { run, ledger }, "project", { name: nm({ run }, "proj-usd"), currency: "usd" });
    expect(ok.res.status(), JSON.stringify(ok.body)).toBe(201);
    expect((ok.body.project as Project).currency).toBe("USD");

    const p = await f.project();
    const before = (await json<{ project: Project }>(await as.admin.get(url(`/projects/${p.id}`)))).project.currency;
    const r = await as.admin.patch(url(`/projects/${p.id}`), { data: { currency: "EUR" } });
    expect(r.status(), await r.text()).toBe(400);
    expect(await r.json()).toEqual({ error: "currency must be one of INR, AED, USD" });
    expect((await json<{ project: Project }>(await as.admin.get(url(`/projects/${p.id}`)))).project.currency).toBe(before);
    const u = await as.admin.patch(url(`/projects/${p.id}`), { data: { currency: "usd" } });
    expect(u.status(), await u.text()).toBe(200);
    expect((await json<{ project: Project }>(u)).project.currency).toBe("USD");
  });

  test("an unparseable date is 400 naming the field on create and on PATCH (nothing changes)", async ({ as, f, run, ledger, url }) => {
    // Stage 31 S31-10: was a 500 (Invalid Date reached Prisma, backlog).
    const p = await f.project();
    const r = await as.admin.patch(url(`/projects/${p.id}`), { data: { name: `${p.name}-x`, submissionDate: "not-a-date" } });
    expect(r.status(), await r.text()).toBe(400);
    expect(await r.json()).toEqual({ error: "submissionDate must be a valid date (YYYY-MM-DD)" });
    expect((await json<{ project: Project }>(await as.admin.get(url(`/projects/${p.id}`)))).project.name).toBe(p.name);

    const name = nm({ run }, "proj-baddate");
    const c = await createLedgered(as.admin, { run, ledger }, "project", { name, currency: "AED", projectDeadline: "2026-02-30" });
    expect(c.res.status(), JSON.stringify(c.body)).toBe(400);
    expect(c.body).toEqual({ error: "projectDeadline must be a valid date (YYYY-MM-DD)" });
  });

  test("a JSON body that is not an object (null) is 400 on create and on PATCH", async ({ as, f, url }) => {
    // Stage 31 S31-10: was a 500 (`body.name` read on null, backlog).
    const post = await as.admin.post(url("/projects"), { data: Buffer.from("null"), headers: { "Content-Type": "application/json" } });
    expect(post.status(), await post.text()).toBe(400);
    expect(await post.json()).toEqual({ error: "Request body must be a JSON object" });
    const p = await f.project();
    const patch = await as.admin.patch(url(`/projects/${p.id}`), { data: Buffer.from("[1]"), headers: { "Content-Type": "application/json" } });
    expect(patch.status(), await patch.text()).toBe(400);
    expect(await patch.json()).toEqual({ error: "Request body must be a JSON object" });
  });
});

test.describe("projects: submit design / calculation / recompute", () => {
  test("submit-design without any partition → 400", async ({ as, f, url }) => {
    const p = await f.project();
    const r = await as.admin.post(url(`/projects/${p.id}/submit-design`));
    expect(r.status()).toBe(400);
    expect(await r.json()).toEqual({ error: "Add at least one partition before submitting the design." });
  });

  test("submit-design problem path: a wall whose cell has no selection → 422 problem report; nothing written", async ({ as, f, url }) => {
    const w = await f.wall();
    const r = await as.member.post(url(`/projects/${w.projectId}/submit-design`));
    expect(r.status(), await r.text()).toBe(422);
    const rep = await json<{ ok: boolean; problems: Problem[]; problemCount: number; error: string }>(r);
    expect(Object.keys(rep).sort()).toEqual(["error", "ok", "problemCount", "problems"]);
    expect(rep.ok).toBe(false);
    expect(rep.problemCount).toBe(rep.problems.length);
    expect(rep.problems.length).toBeGreaterThanOrEqual(1);
    for (const p of rep.problems) {
      expect(p.kind).toEqual(expect.any(String));
      expect(p.scope).toEqual(expect.any(String));
      expect(p.message).toEqual(expect.any(String));
    }
    expect(rep.problems[0]).toMatchObject({ kind: "CELL_UNASSIGNED", scope: "DESIGN", locus: expect.objectContaining({ partitionId: w.partitionId }) });
    expect(rep.error.startsWith(rep.problems[0].message)).toBe(true);
    // Stage 34 S34-7 (AC4): DESIGN problems carry floor + room names in the locus and name the room/wall in the text — no UUIDs
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    for (const p of rep.problems) expect(p.message, p.message).not.toMatch(uuid); // every scope
    for (const p of rep.problems.filter((x) => x.scope === "DESIGN")) {
      expect(p.locus).toMatchObject({ floorName: expect.stringContaining("F"), roomName: expect.stringContaining("R"), floorId: expect.any(String), roomId: expect.any(String) });
      expect(p.message).toContain(`Room "${String(p.locus!.roomName)}", wall "${String(p.locus!.partitionLabel)}"`);
    }

    expect(await readProjectState(w.projectId)).toMatchObject({ designSubmittedAt: null, calcCount: 0 });
    const c = await as.admin.get(url(`/projects/${w.projectId}/calculation`));
    expect(c.status()).toBe(404);
    expect(await c.json()).toEqual({ error: "No calculation found for this project" });
  });

  test("submit-design problem path: null glass and null door cells report reason GLASS_CELL / DOOR_CELL (S34-7, D-33)", async ({ as, f, url }) => {
    const w = await f.wall();
    const first = await as.member.post(url(`/projects/${w.projectId}/submit-design`));
    expect(first.status(), await first.text()).toBe(422);
    const rep1 = await json<{ problems: Problem[] }>(first);
    const mine = rep1.problems.filter((p) => p.locus?.partitionId === w.partitionId);
    expect(mine.length).toBeGreaterThanOrEqual(1);
    for (const p of mine) expect(["GLASS_CELL", "DOOR_CELL"], `reason of ${p.message}`).toContain(p.reason); // the convert seeds a design with null cells

    // No glass Selection in this project, so the server fill leaves the null glass cells alone.
    const patch = await as.admin.patch(url(`/partitions/${w.partitionId}`), {
      data: {
        design: {
          schemaVersion: 2,
          sections: [
            { id: "g", widthMm: 1000, cells: [{ id: "g0", heightMm: 2400, selectionId: null }] },
            { id: "d", widthMm: 1000, cells: [{ id: "d0", heightMm: 400, selectionId: null }, { id: "d1", heightMm: 2000, selectionId: null, hinging: "right" }] },
          ],
        },
      },
    });
    expect(patch.status(), await patch.text()).toBe(200);
    const r = await as.member.post(url(`/projects/${w.projectId}/submit-design`));
    expect(r.status(), await r.text()).toBe(422);
    const rep = await json<{ problems: Problem[] }>(r);
    const byCell = (s: number, c: number) => rep.problems.find((p) => p.locus?.sectionIndex === s && p.locus?.cellIndex === c && p.locus?.partitionId === w.partitionId);
    expect(byCell(0, 0)?.reason).toBe("GLASS_CELL"); // one-cell section, no hinging
    expect(byCell(1, 0)?.reason).toBe("GLASS_CELL"); // transom = cells[0] of a two-cell section
    expect(byCell(1, 1)?.reason).toBe("DOOR_CELL"); // the door cell
  });

  test("submit-design problem path: a blank saved-component field (SELECTION scope) is reported by labels, never UUIDs (S34-7 AC4)", async ({ as, f, url }) => {
    const w = await readyWall(f, as.admin, url);
    await rgrSetSelectionConfig(w.selectionId, {}); // bypasses API validation: every field blank
    const r = await as.member.post(url(`/projects/${w.projectId}/submit-design`));
    expect(r.status(), await r.text()).toBe(422);
    const rep = await json<{ problems: Problem[]; error: string }>(r);
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    expect(rep.problems.length).toBeGreaterThanOrEqual(1);
    expect(rep.problems.some((p) => p.scope !== "DESIGN"), "the blank field must surface as a non-DESIGN problem").toBe(true);
    for (const p of rep.problems) expect(p.message, p.message).not.toMatch(uuid);
    expect(rep.error).not.toMatch(uuid);
  });

  test("submit-design happy path → 200; calculation GET shape without materialByRoom (present in the DB)", async ({ as, f, url }) => {
    const w = await readyWall(f, as.admin, url);
    const before = Date.now();
    // Switch to as.member: readyWall creates a company-less project; external roles can no longer
    // access it post-fix (D-1 class). as.member is internal and has the same "any member" access.
    const s = await as.member.post(url(`/projects/${w.projectId}/submit-design`));
    await expectSubmitted(s);
    const sp = (await json<{ project: { id: string; designSubmittedAt: string } }>(s)).project;
    expect(Object.keys(sp).sort()).toEqual(["designSubmittedAt", "id"]);
    expect(sp.id).toBe(w.projectId);
    expect(Date.parse(sp.designSubmittedAt)).toBeGreaterThan(before - 120_000);

    const c = await as.member.get(url(`/projects/${w.projectId}/calculation`));
    expect(c.status(), await c.text()).toBe(200);
    const raw = await c.text();
    expect(raw).not.toContain("materialByRoom");
    const calc = JSON.parse(raw) as { computedAt: string; status: string; errorDetail: unknown; summary: unknown; materialList: unknown[]; formulaSet: { name: string; version: number } };
    expect(Object.keys(calc).sort()).toEqual(["computedAt", "errorDetail", "formulaSet", "materialList", "missingPrices", "status", "summary"]);
    // Stage 38 AC3: items of the list with no price in the project currency (only codes of the list, deduped).
    const mp = (calc as unknown as { missingPrices: { currency: string; items: { code: string; name: string }[] } }).missingPrices;
    expect(["INR", "AED", "USD"]).toContain(mp.currency);
    const listCodes = (calc.materialList as { code: string }[]).map((l) => l.code);
    for (const it of mp.items) {
      expect(Object.keys(it).sort()).toEqual(["code", "name"]);
      expect(listCodes).toContain(it.code);
    }
    expect(new Set(mp.items.map((i) => i.code)).size).toBe(mp.items.length);
    expect(calc.status).toBe("OK");
    expect(calc.errorDetail).toBeNull();
    expect(calc.summary).toBeTruthy();
    expect(Array.isArray(calc.materialList)).toBe(true);
    expect(calc.materialList.length).toBeGreaterThan(0);
    expect(calc.formulaSet).toEqual({ name: expect.any(String), version: expect.any(Number) });

    const db = await readCalculation(w.projectId);
    expect(db).not.toBeNull();
    expect(db!.materialByRoom).not.toBeNull();
    expect(db!.status).toBe("OK");
    expect(new Date(db!.computedAt).toISOString()).toBe(new Date(calc.computedAt).toISOString());
    expect(await readProjectState(w.projectId)).toMatchObject({ designSubmittedAt: expect.any(String), calcCount: 1 });
    const g = (await json<{ project: { selectionCount: number; partitionCount: number; designSubmittedAt: string } }>(await as.admin.get(url(`/projects/${w.projectId}`)))).project;
    expect(g).toMatchObject({ selectionCount: 1, partitionCount: 1, designSubmittedAt: sp.designSubmittedAt });
  });

  // The Stage 38 AC3 test that WRITES Test Org item prices lives in quotations.spec.ts (one file = one worker).

  test("recompute: never computed → 409; after submit → 200 with a later computedAt; designSubmittedAt untouched", async ({ as, f, url }) => {
    const fresh = await f.project();
    const n = await as.admin.post(url(`/projects/${fresh.id}/recompute`));
    expect(n.status()).toBe(409);
    expect(await n.json()).toEqual({ error: "This project has never been submitted or computed — recompute is not the first computation." });

    const w = await submitted(f, as.admin, url);
    const c0 = (await json<{ computedAt: string }>(await as.admin.get(url(`/projects/${w.projectId}/calculation`)))).computedAt;
    const flag0 = (await readProjectState(w.projectId)).designSubmittedAt;
    const r = await as.member.post(url(`/projects/${w.projectId}/recompute`));
    expect(r.status(), await r.text()).toBe(200);
    const raw = await r.text();
    expect(raw).not.toContain("materialByRoom"); // client-level omit also covers the recompute echo
    const calc = (JSON.parse(raw) as { calculation: { projectId: string; computedAt: string; status: string } }).calculation;
    expect(calc).toMatchObject({ projectId: w.projectId, status: "OK" });
    expect(Date.parse(calc.computedAt)).toBeGreaterThan(Date.parse(c0));
    expect((await json<{ computedAt: string }>(await as.admin.get(url(`/projects/${w.projectId}/calculation`)))).computedAt).toBe(calc.computedAt);
    expect((await readProjectState(w.projectId)).designSubmittedAt).toBe(flag0);
  });

  test("DRAFT-only gates: a SUBMITTED project → 409 on recompute, PATCH, DELETE, reset, config-update GET/POST", async ({ as, f, url }) => {
    const w = await submitted(f, as.admin, url);
    try {
      await rgrSetProjectStatus(w.projectId, "SUBMITTED");
      const cases: Array<[string, () => Promise<APIResponse>, string]> = [
        ["recompute", () => as.admin.post(url(`/projects/${w.projectId}/recompute`)), "Only a DRAFT project can be recomputed."],
        ["PATCH", () => as.admin.patch(url(`/projects/${w.projectId}`), { data: { currency: "USD" } }), "This project cannot be edited — only DRAFT projects are editable."],
        ["DELETE", () => as.admin.delete(url(`/projects/${w.projectId}`)), "Project cannot be deleted: it is not in DRAFT status"],
        ["reset", () => as.admin.post(url(`/projects/${w.projectId}/reset`)), "Project cannot be reset: it is not in DRAFT status"],
        ["config-update GET", () => as.admin.get(url(`/projects/${w.projectId}/config-update`)), "Configuration can only be updated while the project is DRAFT"],
        ["config-update POST", () => as.admin.post(url(`/projects/${w.projectId}/config-update`), { data: {} }), "Configuration can only be updated while the project is DRAFT"],
      ];
      for (const [what, call, error] of cases) {
        const r = await call();
        expect(r.status(), what).toBe(409);
        expect(await r.json(), what).toEqual({ error });
      }
      // nothing was touched: still submitted, calculation still there, GET still 200
      expect(await readProjectState(w.projectId)).toMatchObject({ designSubmittedAt: expect.any(String), calcCount: 1 });
      expect((await as.admin.get(url(`/projects/${w.projectId}/calculation`))).status()).toBe(200);
    } finally {
      await rgrSetProjectStatus(w.projectId, "DRAFT");
    }
  });

  test("submit-design is DRAFT-gated: a SUBMITTED project answers 409 and its calculation is unchanged", async ({ as, f, url }) => {
    const w = await submitted(f, as.admin, url);
    const c0 = (await readCalculation(w.projectId))!.computedAt;
    try {
      await rgrSetProjectStatus(w.projectId, "SUBMITTED");
      // Stage 31 S31-11: was 200 and rewrote the calculation (backlog); same gate as recompute/reset/PATCH/DELETE.
      const r = await as.admin.post(url(`/projects/${w.projectId}/submit-design`));
      expect(r.status(), await r.text()).toBe(409);
      expect(await r.json()).toEqual({ error: "Only a DRAFT project can be submitted." });
      expect((await readCalculation(w.projectId))!.computedAt).toBe(c0);
    } finally {
      await rgrSetProjectStatus(w.projectId, "DRAFT");
    }
  });

  test("re-lock on edit: a label-only partition PATCH keeps the submission; a design PATCH clears it and deletes the calculation", async ({ as, f, url }) => {
    const w = await submitted(f, as.admin, url);
    const lbl = await as.admin.patch(url(`/partitions/${w.partitionId}`), { data: { label: "rgr-relabel" } });
    expect(lbl.status(), await lbl.text()).toBe(200);
    expect(await readProjectState(w.projectId)).toMatchObject({ designSubmittedAt: expect.any(String), calcCount: 1 });

    const d = await as.admin.patch(url(`/partitions/${w.partitionId}`), { data: { design: oneCellDesign(w.selectionId) } });
    expect(d.status(), await d.text()).toBe(200);
    expect(await readProjectState(w.projectId)).toMatchObject({ designSubmittedAt: null, calcCount: 0 });
    expect(await readCalculation(w.projectId)).toBeNull();
    expect((await as.admin.get(url(`/projects/${w.projectId}/calculation`))).status()).toBe(404);
    // nothing computed and nothing submitted → recompute is "never computed" again
    expect((await as.admin.post(url(`/projects/${w.projectId}/recompute`))).status()).toBe(409);
  });
});

test.describe("projects: reset / delete / config-update / cross-tenant", () => {
  test("reset (DRAFT): wipes floors/rooms/partitions/selections/calculation, re-freezes the snapshot, keeps the project row", async ({ as, f, url }) => {
    const w = await submitted(f, as.admin, url);
    const before = (await json<{ project: Project }>(await as.admin.get(url(`/projects/${w.projectId}`)))).project;
    const snap0 = (await readConfigSnapshot(w.projectId))!;
    // Switch to as.member: submitted() creates a company-less project; external roles can no longer
    // access it post-fix (D-1 class). as.member is internal and has the same "any member" access.
    const r = await as.member.post(url(`/projects/${w.projectId}/reset`)); // any member
    expect(r.status(), await r.text()).toBe(200);
    expect(await r.json()).toEqual({ id: w.projectId });

    const after = (await json<{ project: Project & { selectionCount: number; partitionCount: number } }>(await as.admin.get(url(`/projects/${w.projectId}`)))).project;
    expect(after).toMatchObject({
      name: before.name, projectNumber: before.projectNumber, status: "DRAFT", currency: before.currency,
      designSubmittedAt: null, selectionCount: 0, partitionCount: 0,
    });
    expect(after.formulaSetId).toEqual(expect.any(String));
    expect(await readProjectState(w.projectId)).toMatchObject({ designSubmittedAt: null, calcCount: 0 });
    expect(Date.parse((await readConfigSnapshot(w.projectId))!.takenAt)).toBeGreaterThan(Date.parse(snap0.takenAt));
    expect((await json<{ floors: unknown[] }>(await as.admin.get(url(`/floors?projectId=${w.projectId}`)))).floors).toEqual([]);
    expect((await json<{ selections: unknown[] }>(await as.admin.get(url(`/selections?projectId=${w.projectId}`)))).selections).toEqual([]);
    expect((await as.admin.get(url(`/partitions/${w.partitionId}`))).status()).toBe(404);
  });

  // countProjectCalculations(orgId) before/after (the brief's proof) is racy once other workers submit
  // designs in the Test Org concurrently, so the per-project DB read (readCalculation → null) is the proof.
  test("DELETE (DRAFT) cascades floors/rooms/partitions/selections/calculation; then GET/DELETE → 404", async ({ as, f, url, ledger }) => {
    const w = await submitted(f, as.admin, url);
    expect(await readCalculation(w.projectId)).not.toBeNull();
    const d = await as.member.delete(url(`/projects/${w.projectId}`));
    expect(d.status(), await d.text()).toBe(200);
    expect(await d.json()).toEqual({ id: w.projectId });
    ledger.remove(w.projectId);

    expect((await as.admin.get(url(`/projects/${w.projectId}`))).status()).toBe(404);
    expect((await as.admin.delete(url(`/projects/${w.projectId}`))).status()).toBe(404);
    expect((await as.admin.get(url(`/projects/${w.projectId}/calculation`))).status()).toBe(404);
    expect(await readCalculation(w.projectId)).toBeNull();
    expect((await as.admin.get(url(`/partitions/${w.partitionId}`))).status()).toBe(404);
    expect((await json<{ floors: unknown[] }>(await as.admin.get(url(`/floors?projectId=${w.projectId}`)))).floors).toEqual([]);
    expect((await json<{ rooms: unknown[] }>(await as.admin.get(url(`/rooms?floorId=${w.floorId}`)))).rooms).toEqual([]);
    expect((await json<{ selections: unknown[] }>(await as.admin.get(url(`/selections?projectId=${w.projectId}`)))).selections).toEqual([]);
    const sel = await as.admin.patch(url(`/selections/${w.selectionId}`), { data: { label: "rgr-gone" } });
    expect(sel.status()).toBe(404);
  });

  // Holds TEST_ORG_CONFIG_LOCK: an exact empty diff only holds while no other spec has a Test-Org type edited.
  test("config-update on an up-to-date project: GET needsUpdate false; POST {} → ok, 0 selections, snapshot re-frozen", async ({ as, f, url, run }) => {
    await withTestOrgConfigLock(run, async () => {
      const p = await f.project();
      const g = await as.member.get(url(`/projects/${p.id}/config-update`));
      expect(g.status(), await g.text()).toBe(200);
      const prev = await json<{ needsUpdate: boolean; changes: unknown[]; formula: Record<string, unknown>; types: object; selections: unknown[]; totalSelections: number }>(g);
      expect(Object.keys(prev).sort()).toEqual(["changes", "formula", "needsUpdate", "selections", "totalSelections", "types"]);
      expect(prev).toMatchObject({ needsUpdate: false, changes: [], selections: [], types: {}, totalSelections: 0 });
      expect(prev.formula).toMatchObject({ changed: false, problem: null });
      expect(prev.formula.from).toBe(prev.formula.to);

      const snap0 = (await readConfigSnapshot(p.id))!;
      const post = await as.member.post(url(`/projects/${p.id}/config-update`), { data: {} });
      expect(post.status(), await post.text()).toBe(200);
      expect(await post.json()).toEqual({ ok: true, updatedSelections: 0 });
      expect(Date.parse((await readConfigSnapshot(p.id))!.takenAt)).toBeGreaterThan(Date.parse(snap0.takenAt));
    });
  });

  test("cross-tenant: org B's project under the Test-Org slug → 404 for every project verb; org B's row is untouched", async ({ as, url, run, orgB }) => {
    const id = await foreignProjectId({ run, orgB });
    const before = (await json<{ project: Project }>(await orgB.get(orgApi(run.orgB.slug, `/projects/${id}`)))).project;
    const calls: Array<[string, () => Promise<APIResponse>]> = [
      ["GET", () => as.admin.get(url(`/projects/${id}`))],
      ["PATCH", () => as.admin.patch(url(`/projects/${id}`), { data: { name: `${run.prefix}hijack` } })],
      ["DELETE", () => as.admin.delete(url(`/projects/${id}`))],
      ["submit-design", () => as.admin.post(url(`/projects/${id}/submit-design`))],
      ["recompute", () => as.admin.post(url(`/projects/${id}/recompute`))],
      ["calculation", () => as.admin.get(url(`/projects/${id}/calculation`))],
      ["reset", () => as.admin.post(url(`/projects/${id}/reset`))],
      ["config-update GET", () => as.admin.get(url(`/projects/${id}/config-update`))],
      ["config-update POST", () => as.admin.post(url(`/projects/${id}/config-update`), { data: {} })],
    ];
    for (const [what, call] of calls) {
      const r = await call();
      expect(r.status(), what).toBe(404);
      expect(await r.json(), what).toEqual({ error: "Project not found" });
    }
    const after = (await json<{ project: Project }>(await orgB.get(orgApi(run.orgB.slug, `/projects/${id}`)))).project;
    expect(after).toMatchObject({ id, name: before.name, status: "DRAFT" });
  });
});

test.describe("projects: frozen configSnapshot (shared ComponentType edit)", () => {
  // Restores a GLASS rename whose in-test revert never ran (timeout); reports what it cannot restore.
  test.afterAll(async () => {
    await restorePendingRenames();
  });

  // Rule 4 + 11. The Test Org's GLASS type is SHARED state: its `name` label is renamed via the SuperAdmin
  // route inside withRecordedGlobalState (original read first, restored exactly, verified; a failed revert
  // is written to global-state-failures.json for teardown). The label is the most trivially reversible edit.
  // Holds TEST_ORG_CONFIG_LOCK for the whole test (catalog.spec.ts edits Test-Org types under the same lock):
  // the exact `changes` diffs below would otherwise pick up another spec's concurrent type edit.
  test("a ComponentType rename is invisible to an existing project's snapshot until config-update applies it", async ({ as, f, url, run, baseURL }) => {
    // BEFORE the lock window: glassConfig may take TEST_ORG_CONFIG_LOCK itself (allowTestOrgCodes) and the lock is
    // not re-entrant. It also has to precede the projects below: their snapshots must list its codes.
    const cfg = await glassConfig(f);
    await withTestOrgConfigLock(run, async () => {
      const sa = await SaClient.login(baseURL!, process.env.TEST_SA_USERNAME!, process.env.TEST_SA_PASSWORD!, createAllowance([], [run.testOrg.id]), process.env.VERCEL_AUTOMATION_BYPASS_SECRET);
      try {
        const types = await json<{ componentTypes: { id: string; code: string }[] }>(await as.admin.get(url("/component-types")));
        const glassId = types.componentTypes.find((t) => t.code === "GLASS")!.id;
        const saPath = `/api/v1/superadmin/component-types/${glassId}`;
        const readName = async () => {
          const r = await sa.get(`${saPath}?orgId=${run.testOrg.id}`);
          if (r.status() !== 200) throw new Error(`SA GET GLASS → HTTP ${r.status()}`);
          return ((await r.json()) as { componentType: { name: string } }).componentType.name;
        };
        const writeName = async (name: unknown) => {
          const r = await sa.patch(saPath, { data: { orgId: run.testOrg.id, name } });
          if (r.status() !== 200) throw new Error(`SA PATCH GLASS name → HTTP ${r.status()} ${await r.text()}`);
        };

        const old = await f.project(); // frozen BEFORE the rename
        const cu = await f.project(); // config-update target
        const original = await readName();
        // A stuck rename from a killed earlier run must never be "restored" as if it were the real label.
        if (/^rgr-/.test(original)) {
          throw new Error(`Test Org ComponentType GLASS (${glassId}) is named "${original}" — a previous run's temporary rename was never reverted; restore its real name before running the suite`);
        }
        const glassIn = (s: Snapshot | null) => s!.componentTypes.find((t) => t.code === "GLASS")!;
        expect(glassIn(await readConfigSnapshot(old.id)).name).toBe(original);
        const temp = `${run.prefix}GLASS-renamed`;

        // NOTE (rename window): while this body runs, GLASS in the Test Org is named `rgr-<run>-GLASS-renamed`.
        // Any project another worker creates meanwhile freezes that label. Other spec files must therefore
        // NOT assert ComponentType names, nor `config-update` needsUpdate === false on projects created in the
        // Test Org (Task 11 component-types/superadmin specs, pages tasks) — or must tolerate this window.
        const key = `Test Org ComponentType GLASS (${glassId}).name`;
        pending.set({ key, typeId: glassId, original, temp }); // afterAll safety net if this test times out in the window
        await withRecordedGlobalState(
          { key, read: readName, write: writeName },
          () => writeName(temp),
          async () => {
            expect(await readName()).toBe(temp);
            // the existing project keeps its frozen snapshot (DB + GET by id)
            expect(glassIn(await readConfigSnapshot(old.id)).name).toBe(original);
            const g = (await json<{ project: { configSnapshot: Snapshot } }>(await as.admin.get(url(`/projects/${old.id}`)))).project;
            expect(glassIn(g.configSnapshot).name).toBe(original);
            // a project created now freezes the new label
            const fresh = await f.project();
            expect(glassIn(await readConfigSnapshot(fresh.id)).name).toBe(temp);
            // POST selections on the old project validates against its snapshot → still accepted
            const sel = await f.selection(old.id, "GLASS", cfg);
            expect(sel.id).toEqual(expect.any(String));
            expect(glassIn(await readConfigSnapshot(old.id)).name).toBe(original);

            // config-update GET reports the diff between snapshot and current config ...
            const pv = await as.admin.get(url(`/projects/${cu.id}/config-update`));
            expect(pv.status(), await pv.text()).toBe(200);
            const prev = await json<{ needsUpdate: boolean; changes: { typeName: string; items: string[] }[]; formula: { changed: boolean; problem: string | null } }>(pv);
            expect(prev.needsUpdate).toBe(true);
            expect(prev.changes).toEqual([{ typeName: temp, items: [`Renamed from "${original}"`] }]);
            expect(prev.formula).toMatchObject({ changed: false, problem: null });
            // ... POST applies it and bumps the snapshot
            const ap = await as.admin.post(url(`/projects/${cu.id}/config-update`), { data: { fixes: {} } });
            expect(ap.status(), await ap.text()).toBe(200);
            expect(await ap.json()).toEqual({ ok: true, updatedSelections: 0 });
            expect(glassIn(await readConfigSnapshot(cu.id)).name).toBe(temp);
            const pv2 = await json<{ needsUpdate: boolean; changes: unknown[] }>(await as.admin.get(url(`/projects/${cu.id}/config-update`)));
            expect(pv2).toMatchObject({ needsUpdate: false, changes: [] });
          },
          globalStateFailuresFile(run.storageDir),
          { forbidOriginal: /^rgr-/ },
        );

        pending.clear(glassId);
        expect(await readName()).toBe(original);
        // after the revert, the applied project now differs the other way round
        const back = await json<{ changes: { typeName: string; items: string[] }[] }>(await as.admin.get(url(`/projects/${cu.id}/config-update`)));
        expect(back.changes).toEqual([{ typeName: original, items: [`Renamed from "${temp}"`] }]);
      } finally {
        await sa.dispose();
      }
    });
  });

  // Rule 4, behavioural half: selection-create VALIDATION runs against the frozen snapshot. Done in throwaway
  // org B with a type this test creates (deleted with org B at teardown) — no shared state is touched.
  // Making a live type "not fully configured" (a dropdown with no option values) rejects selections on a
  // project frozen AFTER the edit, while a project frozen BEFORE it still accepts them.
  test("selection create validates against the frozen snapshot: a type made unconfigurable later still works on an older project", async ({ run, orgB, baseURL }) => {
    const sa = await SaClient.login(baseURL!, process.env.TEST_SA_USERNAME!, process.env.TEST_SA_PASSWORD!, createAllowance([], [run.orgB.id]), process.env.VERCEL_AUTOMATION_BYPASS_SECRET);
    const B = (p: string) => orgApi(run.orgB.slug, p);
    try {
      const cats = await sa.get(`/api/v1/superadmin/component-categories?orgId=${run.orgB.id}`);
      expect(cats.status(), await cats.text()).toBe(200);
      const categoryId = ((await cats.json()) as { categories: { id: string }[] }).categories[0]?.id;
      if (!categoryId) throw new Error("org B has no component category");
      const free = { key: "note", label: "Note", type: "field", required: false, basic: true };
      const ct = await sa.post("/api/v1/superadmin/component-types", {
        data: { orgId: run.orgB.id, code: `RGRFZ${tag()}`, name: `${run.prefix}frozen-type`, categoryId, fieldsSchema: [free] },
      });
      expect(ct.status(), await ct.text()).toBe(201);
      const typeId = ((await ct.json()) as { componentType: { id: string } }).componentType.id;

      const mkProject = async () => {
        const r = await orgB.post(B("/projects"), { data: { name: nm({ run }, "b-frozen"), currency: "AED" } });
        expect(r.status(), await r.text()).toBe(201);
        return ((await r.json()) as { project: { id: string } }).project.id;
      };
      const select = (projectId: string) =>
        orgB.post(B("/selections"), { data: { projectId, componentTypeId: typeId, label: `${run.prefix}frozen-sel`, config: {}, orderIndex: 0 } });

      const before = await mkProject(); // snapshot: the type is fully configured
      const edit = await sa.patch(`/api/v1/superadmin/component-types/${typeId}`, {
        data: { orgId: run.orgB.id, fieldsSchema: [free, { key: "pick", label: "Pick", type: "dropdown", required: false, basic: false }] },
      });
      expect(edit.status(), await edit.text()).toBe(200);
      const after = await mkProject(); // snapshot: the type has a dropdown with no values → not configured

      const rejected = await select(after);
      expect(rejected.status()).toBe(400);
      expect(await rejected.json()).toEqual({ error: "Component type is not fully configured — contact your admin." });
      const accepted = await select(before);
      expect(accepted.status(), await accepted.text()).toBe(201);
    } finally {
      await sa.dispose();
    }
  });
});
