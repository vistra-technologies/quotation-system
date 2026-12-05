import fs from "node:fs";
process.chdir("d:/projects/vistra/quotation-system/.worktrees/stage-39-batch-3/tests/regression/api");
const p = "org-settings.spec.ts";
let s = fs.readFileSync(p, "utf8"); const crlf = s.includes("\r\n"); s = s.replace(/\r\n/g, "\n");
const rep = (a, b) => { if (!s.includes(a)) throw new Error("missing " + a.slice(0, 50)); s = s.replace(a, () => b); };
rep(` * Mutations run ONLY in throwaway org B (rule 10); the Test Org's own default currency is never written.
 * Org B starts at the column default (INR, as every SuperAdmin-created org does) and is put back to INR in
 * \`finally\`, even when an assertion fails.`, ` * Mutations run ONLY in throwaway org B (rule 10); the Test Org's own settings are never written.
 * Org B starts at the column defaults (INR, margin NULL, as every SuperAdmin-created org does) and is put back to
 * INR / NULL in \`finally\`, even when an assertion fails. Stage 39 adds \`minMarginPct\` (S39-D1/D2): a 2-dp string or null.`);
rep(` * Not covered here: a suspended org answering 403 ORG_SUSPENDED is the generic getApiSession path, asserted
 * for org routes in superadmin-orgs.spec.ts (suspending org B mid-run would break sibling specs).`, ` * A suspended org answering 403 ORG_SUSPENDED for both verbs is asserted in superadmin-orgs.spec.ts, on its own
 * throwaway org C (suspending org B mid-run would break sibling specs).`);
rep(`      { name: "{} (defaultCurrency required)", body: {}, status: 400 },`, `      { name: "{} (neither key)", body: {}, status: 400 },
      { name: "unknown key only", body: { somethingElse: 1 }, status: 400 },
      { name: "minMarginPct -1", body: { minMarginPct: -1 }, status: 400 },
      { name: "minMarginPct 100", body: { minMarginPct: 100 }, status: 400 },
      { name: "minMarginPct 120", body: { minMarginPct: 120 }, status: 400 },
      { name: "minMarginPct 12.345 (3 decimals)", body: { minMarginPct: 12.345 }, status: 400 },
      { name: 'minMarginPct "abc"', body: { minMarginPct: "abc" }, status: 400 },
      { name: "minMarginPct true", body: { minMarginPct: true }, status: 400 },
      { name: 'minMarginPct "1,5" (comma)', body: { minMarginPct: "1,5" }, status: 400 },
      { name: 'minMarginPct "" (empty is not a clear)', body: { minMarginPct: "" }, status: 400 },
      { name: "valid margin plus bad currency writes nothing", body: { minMarginPct: 20, defaultCurrency: "EUR" }, status: 400 },`);
rep(`    body: () => ({ defaultCurrency: "EUR" }), // invalid on purpose: a leaked gate still writes nothing`, `    body: () => ({ defaultCurrency: "EUR", minMarginPct: -1 }), // invalid on purpose: a leaked gate still writes nothing`);
rep(`test.describe("organization settings: default currency", () => {`, `test.describe("organization settings: default currency and minimum margin", () => {`);
rep(`expect(start).toEqual({ defaultCurrency: "INR" });`, `expect(start).toEqual({ defaultCurrency: "INR", minMarginPct: null });`);
rep(`toEqual({ defaultCurrency: "AED" });
      expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "AED" });`, `toEqual({ defaultCurrency: "AED", minMarginPct: null });
      expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "AED", minMarginPct: null });`);
rep(`toEqual({ defaultCurrency: "USD" });

      // a rejected`, `toEqual({ defaultCurrency: "USD", minMarginPct: null });

      // a rejected`);
rep(`expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "USD" });
    } finally {`, `expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "USD", minMarginPct: null });
    } finally {`);
rep(`    expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "INR" });
  });
`, `    expect(await ok(await orgB.get(settings))).toEqual({ defaultCurrency: "INR", minMarginPct: null });
  });

  test("minMarginPct (AC1): null at start; set, 0 is not null, 2-dp strings, clear with null; each key leaves the other alone; /me has no margin; restored to null", async ({ orgB, run }) => {
    const settings = apiUrl(run.orgB.slug, \`/api/v1/orgs/\${run.orgB.slug}/settings\`);
    const me = apiUrl(run.orgB.slug, \`/api/v1/orgs/\${run.orgB.slug}/me\`);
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
`);
rep(`    expect(Object.keys(r)).toEqual(["defaultCurrency"]);`, `    expect(Object.keys(r)).toEqual(["defaultCurrency", "minMarginPct"]);`);
if (crlf) s = s.replace(/\n/g, "\r\n");
fs.writeFileSync(p, s); console.log("ok");
