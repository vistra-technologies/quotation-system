import fs from "node:fs";
process.chdir("d:/projects/vistra/quotation-system/.worktrees/stage-39-batch-3/tests/regression/pages");
const p = "pages.spec.ts";
let s = fs.readFileSync(p, "utf8"); const crlf = s.includes("\r\n"); s = s.replace(/\r\n/g, "\n");
const rep = (a, b) => { if (!s.includes(a)) throw new Error("missing " + a.slice(0, 50)); s = s.replace(a, () => b); };
rep(`        const answer = reply ?? { status: 200, body: { defaultCurrency: next } };`, `        const answer = reply ?? { status: 200, body: { defaultCurrency: next, minMarginPct: null } };`);
rep(`// Stage 38 Batch 2 (38a) - the Summary page's missing-price notice (Q-D8).`, `// Stage 39 Batch 3 (UI AC4, mockup M1) - Minimum Margin on /admin/settings. Same rule as the test above: every Save is
// answered by a route stub, so org B's real margin is never written here (org-settings.spec.ts owns the round trip); the
// start READ can overlap that spec's write window in a parallel run (same accepted race; --workers=1 is clean).
test.describe("Stage 39 B3: Organization Settings, Minimum Margin, throwaway org B", () => {
  test("UI AC4: read-only 'Not set' or value with %, (i) tooltip, Edit opens both rows, Save disabled while unchanged or invalid, inline errors send nothing, Cancel restores, set and clear send the right bodies", async ({ browser, run, orgB }) => {
    test.setTimeout(150_000);
    const current = await ok<{ defaultCurrency: string; minMarginPct: string | null }>(await orgB.get(orgApi(run.orgB.slug, "/settings")));
    const shown = current.minMarginPct === null ? "Not set" : \`\${current.minMarginPct}%\`;
    await withPage({ browser, run }, "orgB-admin", undefined, async (o) => {
      const page = o.page;
      const patches: string[] = [];
      let answer: unknown = null;
      await page.route("**/settings", async (r) => {
        if (r.request().method() !== "PATCH") return r.continue();
        patches.push(r.request().postData() ?? "");
        return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) });
      });
      await page.goto(orgUrl(run.orgB.slug, "/admin/settings"));
      await expect(page.getByRole("heading", { level: 1, name: "Organization Settings" })).toBeVisible();
      await expect(page.getByText("Minimum Margin", { exact: true })).toBeVisible();
      await expect(page.getByTestId("min-margin-value")).toHaveText(shown);
      await expect(page.getByTestId("default-currency-value")).toBeVisible();
      await page.getByLabel("About Minimum Margin").hover();
      await expect(page.getByRole("tooltip")).toHaveText("Minimum selling price = cost divided by (1 minus the margin).");
      await expect(page.getByText("Not applied anywhere yet")).toHaveCount(0);

      // Edit opens the margin input beside the currency picker; Save disabled while unchanged
      const input = page.locator("#min-margin");
      const save = page.getByRole("button", { name: "Save", exact: true });
      const err = page.locator("#min-margin-err");
      await page.getByRole("button", { name: "Edit" }).click();
      await expect(input).toBeVisible();
      await expect(save).toBeDisabled();

      // invalid input shows the inline error as typed, Save stays disabled, nothing is sent
      for (const [text, message] of [["100", "Enter a number from 0 to 99.99."], ["-1", "Enter a number from 0 to 99.99."], ["22,5", "Enter a number from 0 to 99.99."], ["abc", "Enter a number from 0 to 99.99."], ["22.375", "Use at most 2 decimal places."]] as const) {
        await input.fill(text);
        await expect(err, text).toHaveText(message);
        await expect(save, text).toBeDisabled();
      }
      expect(patches).toHaveLength(0);
      await input.fill("22.5");
      await expect(err).toHaveCount(0);
      await expect(save).toBeEnabled();

      // Cancel restores the saved value and sends nothing
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByTestId("min-margin-value")).toHaveText(shown);
      expect(patches).toHaveLength(0);

      // set: the body carries only the margin (the currency is unchanged), 2-dp string, value and toast show
      answer = { defaultCurrency: current.defaultCurrency, minMarginPct: "22.50" };
      await page.getByRole("button", { name: "Edit" }).click();
      await input.fill("22.5");
      await save.click();
      await expect(page.getByTestId("min-margin-value")).toHaveText("22.50%");
      await expect(page.getByText("Settings saved")).toBeVisible();
      expect(patches.map((b) => JSON.parse(b))).toEqual([{ minMarginPct: "22.50" }]);

      // clear: an empty input saves null and the read-only view returns to "Not set"
      answer = { defaultCurrency: current.defaultCurrency, minMarginPct: null };
      await page.getByRole("button", { name: "Edit" }).click();
      await input.fill("");
      await expect(save).toBeEnabled();
      await save.click();
      await expect(page.getByTestId("min-margin-value")).toHaveText("Not set");
      expect(patches.map((b) => JSON.parse(b))).toEqual([{ minMarginPct: "22.50" }, { minMarginPct: null }]);
      await page.unroute("**/settings");
    });
  });
});

// Stage 38 Batch 2 (38a) - the Summary page's missing-price notice (Q-D8).`);
if (crlf) s = s.replace(/\n/g, "\r\n");
fs.writeFileSync(p, s); console.log("ok");
