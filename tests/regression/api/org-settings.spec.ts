/**
 * Organization settings (Stage 38, S38-7): `GET` / `PATCH /api/v1/orgs/[orgSlug]/settings`, both gated by
 * MANAGE_ORG (admin only among the default roles; member, distributor, architect get 403).
 *
 * Mutations run ONLY in throwaway org B (rule 10); the Test Org's own settings are never written, except by the AC3 no-reader test below, which records the Test Org's margin and restores exactly that value in `finally` (rule 10).
 * Org B starts at the column defaults (INR, margin NULL, as every SuperAdmin-created org does) and is put back to
 * INR / NULL in `finally`, even when an assertion fails. Stage 39 adds `minMarginPct` (S39-D1/D2): a 2-dp string or null. `/me` carries `orgDefaultCurrency` for every user (asserted in
 * orgs-me-stats.spec.ts for all four roles).
 *
 * A suspended org answering 403 ORG_SUSPENDED for both verbs is asserted in superadmin-orgs.spec.ts, on its own
 * throwaway org C (suspending org B mid-run would break sibling specs).
 */
import { test, expect } from "../fixtures/test";
import { covers } from "../fixtures/covers";
import { apiUrl } from "../../e2e/helpers";
import { registerNegatives } from "./api-matrix";
import { ok, rejected } from "./design-helpers";
import { submittedWall } from "./quotation-helpers";

covers("GET /api/v1/orgs/[orgSlug]/settings");
covers("PATCH /api/v1/orgs/[orgSlug]/settings");

const CURRENCY_ERR = "currency must be one of INR, AED, USD";

registerNegatives([
  { key: "GET /api/v1/orgs/[orgSlug]/settings", method: "GET", path: () => "/settings", permission: "MANAGE_ORG" },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/settings",
    method: "PATCH",
    path: () => "/settings",
    permission: "MANAGE_ORG",
    body: () => ({ defaultCurrency: "EUR", minMarginPct: -1 }), // invalid on purpose: a leaked gate still writes nothing
    invalid: [
      { name: "{} (neither key)", body: {}, status: 400 },
      { name: "unknown key only", body: { somethingElse: 1 }, status: 400 },
      { name: "minMarginPct -1", body: { minMarginPct: -1 }, status: 400 },
      { name: "minMarginPct 100", body: { minMarginPct: 100 }, status: 400 },
      { name: "minMarginPct 120", body: { minMarginPct: 120 }, status: 400 },
      { name: "minMarginPct 12.345 (3 decimals)", body: { minMarginPct: 12.345 }, status: 400 },
      { name: 'minMarginPct "abc"', body: { minMarginPct: "abc" }, status: 400 },
      { name: "minMarginPct true", body: { minMarginPct: true }, status: 400 },
      { name: 'minMarginPct "1,5" (comma)', body: { minMarginPct: "1,5" }, status: 400 },
      { name: 'minMarginPct "" (empty is not a clear)', body: { minMarginPct: "" }, status: 400 },
      { name: "valid margin plus bad currency writes nothing", body: { minMarginPct: 20, defaultCurrency: "EUR" }, status: 400 },
      { name: 'defaultCurrency "EUR"', body: { defaultCurrency: "EUR" }, status: 400 },
      { name: "defaultCurrency 5 (not a string)", body: { defaultCurrency: 5 }, status: 400 },
      { name: "defaultCurrency null", body: { defaultCurrency: null }, status: 400 },
      { name: "defaultCurrency blank", body: { defaultCurrency: "  " }, status: 400 },
      { name: "JSON array body", body: [], status: 400 },
      { name: "JSON null body", body: null, status: 400 },
    ],
  },
]);

test.describe("organization settings: minimum margin has no reader (AC3, Test Org, restored)", () => {
  test("setting a margin leaves a project's calculation, project and quotation responses byte-identical; /me has no margin key", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url); // ledgered by the factory; a quotation is never created here
    const reads = async () => {
      const out: Record<string, string> = {};
      for (const [k, path] of [["calculation", `/projects/${projectId}/calculation`], ["project", `/projects/${projectId}`], ["quotation", `/projects/${projectId}/quotation`]] as const) {
        const r = await as.admin.get(url(path));
        out[k] = `${r.status()} ${await r.text()}`;
      }
      return out;
    };
    const before = await reads();
    expect(before.calculation.startsWith("200 ")).toBe(true);
    const original = (await ok<{ minMarginPct: string | null }>(await as.admin.get(url("/settings")))).minMarginPct; // rule 10: restore exactly this
    try {
      await ok(await as.admin.patch(url("/settings"), { data: { minMarginPct: 33.33 } }));
      expect(await reads()).toEqual(before);
      expect(Object.keys(await ok<Record<string, unknown>>(await as.admin.get(url("/me"))))).not.toContain("minMarginPct");
    } finally {
      const back = await as.admin.patch(url("/settings"), { data: { minMarginPct: original } });
      expect(back.status(), await back.text()).toBe(200);
    }
    expect((await ok<{ minMarginPct: string | null }>(await as.admin.get(url("/settings")))).minMarginPct).toBe(original);
  });
});

test.describe("organization settings: default currency and minimum margin", () => {
  test.describe.configure({ mode: "serial" });

  test("org B (a SuperAdmin-created org) starts INR; PATCH round-trips, normalises case, and /me follows; INR restored", async ({ orgB, run }) => {
    const settings = apiUrl(run.orgB.slug, `/api/v1/orgs/${run.orgB.slug}/settings`);
    const me = apiUrl(run.orgB.slug, `/api/v1/orgs/${run.orgB.slug}/me`);
    const start = await ok<{ defaultCurrency: string }>(await orgB.get(settings));
    expect(start).toEqual({ defaultCurrency: "INR", minMarginPct: null });
    try {
      expect(await ok(await orgB.patch(settings, { data: { defaultCurrency: "AED" } }))).toEqual({ defaultCurrency: "AED", minMarginPct: null });
      expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "AED", minMarginPct: null });
      expect((await ok<{ orgDefaultCurrency: string }>(await orgB.get(me))).orgDefaultCurrency).toBe("AED");

      // trimmed and upper-cased
      expect(await ok(await orgB.patch(settings, { data: { defaultCurrency: " usd " } }))).toEqual({ defaultCurrency: "USD", minMarginPct: null });

      // a rejected write changes nothing
      await rejected(await orgB.patch(settings, { data: { defaultCurrency: "EUR" } }), 400, CURRENCY_ERR);
      expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "USD", minMarginPct: null });
    } finally {
      const back = await orgB.patch(settings, { data: { defaultCurrency: "INR" } });
      expect(back.status(), await back.text()).toBe(200);
    }
    expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "INR", minMarginPct: null });
  });

  test("minMarginPct (AC1): null at start; set, 0 is not null, 2-dp strings, clear with null; each key leaves the other alone; /me has no margin; restored to null", async ({ orgB, run }) => {
    const settings = apiUrl(run.orgB.slug, `/api/v1/orgs/${run.orgB.slug}/settings`);
    const me = apiUrl(run.orgB.slug, `/api/v1/orgs/${run.orgB.slug}/me`);
    expect((await ok<{ minMarginPct: unknown }>(await orgB.get(settings))).minMarginPct).toBeNull();
    try {
      expect(await ok(await orgB.patch(settings, { data: { minMarginPct: 20 } }))).toEqual({ defaultCurrency: "INR", minMarginPct: "20.00" });
      expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "INR", minMarginPct: "20.00" });

      // a currency-only PATCH leaves the margin alone
      expect(await ok(await orgB.patch(settings, { data: { defaultCurrency: "AED" } }))).toEqual({ defaultCurrency: "AED", minMarginPct: "20.00" });
      // a margin-only PATCH leaves the currency alone; a numeric string with a dot and 2 decimals is accepted
      expect(await ok(await orgB.patch(settings, { data: { minMarginPct: "22.37" } }))).toEqual({ defaultCurrency: "AED", minMarginPct: "22.37" });
      // both keys in one body
      expect(await ok(await orgB.patch(settings, { data: { defaultCurrency: "INR", minMarginPct: 99.99 } }))).toEqual({ defaultCurrency: "INR", minMarginPct: "99.99" });

      // 0 is a value, not "not set"
      expect(await ok(await orgB.patch(settings, { data: { minMarginPct: 0 } }))).toEqual({ defaultCurrency: "INR", minMarginPct: "0.00" });
      expect((await ok<{ minMarginPct: unknown }>(await orgB.get(settings))).minMarginPct).toBe("0.00");

      // a rejected write changes nothing
      await rejected(await orgB.patch(settings, { data: { minMarginPct: 100 } }), 400, "Enter a number from 0 to 99.99.");
      await rejected(await orgB.patch(settings, { data: { minMarginPct: 12.345 } }), 400, "Use at most 2 decimal places.");
      expect((await ok<{ minMarginPct: unknown }>(await orgB.get(settings))).minMarginPct).toBe("0.00");

      // /me does not carry the margin (nothing reads it)
      expect(Object.keys(await ok<Record<string, unknown>>(await orgB.get(me)))).not.toContain("minMarginPct");

      // null clears
      expect(await ok(await orgB.patch(settings, { data: { minMarginPct: null } }))).toEqual({ defaultCurrency: "INR", minMarginPct: null });
      expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "INR", minMarginPct: null });
    } finally {
      const back = await orgB.patch(settings, { data: { defaultCurrency: "INR", minMarginPct: null } });
      expect(back.status(), await back.text()).toBe(200);
    }
    expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "INR", minMarginPct: null });
  });

  test("the Test Org's default currency is untouched by this file (read-only check as its admin)", async ({ as, url }) => {
    const r = await ok<{ defaultCurrency: string }>(await as.admin.get(url("/settings")));
    expect(["INR", "AED", "USD"]).toContain(r.defaultCurrency);
    expect(Object.keys(r)).toEqual(["defaultCurrency", "minMarginPct"]);
  });
});
