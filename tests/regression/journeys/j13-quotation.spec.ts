/**
 * J13 (Stage 38 Batch 4): submitted design -> Quotation page -> Create -> edit the money inputs -> Refresh -> PDF,
 * in ONE flow as the Test Org admin. The project is arranged through the API with THIS run's own GLASS item set
 * (rgr- items, priced here), so the journey writes no Test Org shared item price (the ONE-WORKER RULE of
 * api/quotations.spec.ts is about the shared Test Org codes).
 *
 * Cross-step state asserted: the lines the page shows are the calculation's material list (code and quantity); the
 * totals the page shows after Save are the API's; a Refresh after a recompute clears the "design changed" banner;
 * the PDF carries the quotation number, every code and the grand total the page shows.
 */
import fs from "node:fs";
import { test, expect } from "../fixtures/test";
import { createLedgered, expectSubmitted, oneCellDesign, tag } from "../api/project-helpers";
import { orgTarget, settledProblems } from "../pages/page-helpers";
import { isHydrated } from "../pages/collect";
import { glassCfg, readCalc } from "../engine/materials";
import { T, addSelection, buildRoom, getJson, pillState, sharedItems, withPage, wallOf, PLAIN } from "./journey-helpers";

test.use({ trace: "off" }); // traces would hold session cookies / the bypass header

type Q = { number: string; lines: { code: string; quantity: number; unitPrice: string | null; amount: string | null }[]; totals: { grandTotal: string | null; subtotal: string | null; incomplete: boolean }; extraCharges: { label: string; amount: string }[]; designChanged: boolean };
const fmt = (v: string) => Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

test("J13: submitted design -> Create quotation -> edit inputs -> Refresh -> PDF", async ({ browser, as, f, run, ledger }) => {
  test.setTimeout(360_000);
  const c = { as, f, run };
  const glass = await sharedItems(c, "GLASS");
  // price every item of the set in AED (the project currency): 100, 110, ... (min 80, 90, ...)
  for (const [i, id] of Object.values(glass.ids).entries()) {
    const r = await as.admin.put(`${T(c, `/inventory/${id}/prices`)}`, { data: [{ currency: "AED", price: `${100 + i * 10}.00`, minPrice: `${80 + i * 10}.00`, allowAbove: false }] });
    expect(r.status(), await r.text()).toBe(200);
  }

  const { res, id: projectId } = await createLedgered(as.admin, { run, ledger }, "project", { name: `${run.prefix}j13-${tag()}`, currency: "AED", projectLocation: "Dubai, UAE" });
  expect(res.status(), await res.text()).toBe(201);
  const selId = await addSelection(as.admin, run.testOrg.slug, projectId!, "GLASS", `${run.prefix}J13 Glass`, glassCfg(glass));
  const room = await buildRoom(as.admin, run.testOrg.slug, run.prefix, projectId!, [wallOf(2000, 2400), PLAIN, PLAIN, PLAIN]);
  const part = await as.admin.patch(T(c, `/partitions/${room.partitionIds[0]}`), { data: { heightMm: 2400, design: oneCellDesign(selId) } });
  expect(part.status(), await part.text()).toBe(200);
  await expectSubmitted(await as.admin.post(T(c, `/projects/${projectId}/submit-design`)));
  const calc = await readCalc(as.admin, run.testOrg.slug, projectId!);
  expect(calc.status).toBe("OK");

  await withPage(browser, run, "admin", async (o) => {
    const { page } = o;
    await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
    expect((await pillState(o)).Quotation).toBe("open");

    // Create (UI)
    const create = page.getByRole("button", { name: "Create quotation" });
    await expect(create).toBeEnabled();
    await expect.poll(() => isHydrated(create)).toBe(true);
    const [created] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && /\/quotation$/.test(r.url())),
      create.click(),
    ]);
    expect(created.status(), await created.text()).toBe(201);
    const q = (JSON.parse(await created.text()) as { quotation: Q }).quotation;
    await expect(page.getByTestId("quotation-number")).toHaveText(q.number);
    // the page shows the calculation's material list, code for code
    expect(q.lines.map((l) => l.code).sort()).toEqual(calc.materialList.map((l) => l.code).sort());
    await expect(page.getByTestId("quotation-line")).toHaveCount(calc.materialList.length);
    await expect(page.getByTestId("totals-grand")).toHaveText(fmt(q.totals.grandTotal!));

    // Edit the inputs (UI), Save: the page shows exactly what the API stored
    const totals = page.getByTestId("quotation-totals");
    await totals.getByRole("button", { name: "Edit", exact: true }).click();
    await totals.getByLabel("Transport").fill("500");
    await totals.getByLabel("Tax percent").fill("18");
    const [patched] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "PATCH" && /\/quotation$/.test(r.url())),
      totals.getByRole("button", { name: "Save", exact: true }).click(),
    ]);
    expect(patched.status(), await patched.text()).toBe(200);
    const q2 = (JSON.parse(await patched.text()) as { quotation: Q }).quotation;
    expect(q2.extraCharges[0]).toMatchObject({ label: "Transport", amount: "500.00" });
    await expect(page.getByTestId("totals-grand")).toHaveText(fmt(q2.totals.grandTotal!));
    await expect(page.getByTestId("quotation-grand-total-tile")).toContainText(fmt(q2.totals.grandTotal!));

    // A recompute (API) makes the design-changed banner show; Refresh (UI) clears it and keeps the inputs
    const rc = await as.admin.post(T(c, `/projects/${projectId}/recompute`));
    expect(rc.status(), await rc.text()).toBe(200);
    await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
    // `.filter({ visible: true })`: right after goto the hidden streamed Suspense copy (div#S:n[hidden]) also matches
    const designBanner = page.getByTestId("quotation-banner-design").filter({ visible: true });
    await expect(designBanner).toBeVisible();
    const banner = designBanner.getByRole("button", { name: "Refresh" });
    await expect.poll(() => isHydrated(banner)).toBe(true);
    await banner.click();
    const dialog = page.getByRole("dialog");
    const [refreshed] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/refresh")),
      dialog.getByRole("button", { name: "Refresh", exact: true }).click(),
    ]);
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    await expect(page.getByTestId("quotation-banner-design")).toHaveCount(0);
    const q3 = (await getJson<{ quotation: Q }>(as.admin, T(c, `/projects/${projectId}/quotation`))).quotation;
    expect(q3.designChanged).toBe(false);
    expect(q3.extraCharges[0]).toMatchObject({ label: "Transport", amount: "500.00" });

    // PDF (UI)
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export PDF" }).click()]);
    expect(download.suggestedFilename()).toBe(`quotation-${q.number}.pdf`);
    const text = fs.readFileSync((await download.path())!).toString("latin1");
    expect(text.includes("FlateDecode"), "uncompressed PDF").toBe(false);
    const missing = [q.number, `AED ${fmt(q3.totals.grandTotal!)}`, ...q3.lines.map((l) => l.code)].filter((t) => !text.includes(t));
    expect(missing, "tokens missing from the PDF").toEqual([]);
    expect(await settledProblems(o)).toEqual([]);
  });
});

// Stage 40 Batch 5 (M6): Other lines. Add an Inventory and a custom Other item (API, the Summary UI is covered in
// pages.spec.ts), Create, price the custom line in the popover, an Other edit raises the items-changed banner, Refresh
// keeps the typed price, then the PDF carries the Other section.
test("J13b: Other items -> Create (unpriced lines) -> price the custom line -> items changed -> Refresh keeps it -> PDF", async ({ browser, as, f, run, ledger }) => {
  test.setTimeout(420_000);
  const c = { as, f, run };
  const glass = await sharedItems(c, "GLASS");
  for (const [i, id] of Object.values(glass.ids).entries()) {
    const r = await as.admin.put(`${T(c, `/inventory/${id}/prices`)}`, { data: [{ currency: "AED", price: `${100 + i * 10}.00`, minPrice: `${80 + i * 10}.00`, allowAbove: false }] });
    expect(r.status(), await r.text()).toBe(200);
  }
  const { res, id: projectId } = await createLedgered(as.admin, { run, ledger }, "project", { name: `${run.prefix}j13b-${tag()}`, currency: "AED", projectLocation: "Dubai, UAE" });
  expect(res.status(), await res.text()).toBe(201);
  const selId = await addSelection(as.admin, run.testOrg.slug, projectId!, "GLASS", `${run.prefix}J13b Glass`, glassCfg(glass));
  const room = await buildRoom(as.admin, run.testOrg.slug, run.prefix, projectId!, [wallOf(2000, 2400), PLAIN, PLAIN, PLAIN]);
  const part = await as.admin.patch(T(c, `/partitions/${room.partitionIds[0]}`), { data: { heightMm: 2400, design: oneCellDesign(selId) } });
  expect(part.status(), await part.text()).toBe(200);
  await expectSubmitted(await as.admin.post(T(c, `/projects/${projectId}/submit-design`)));

  const inv = await f.inventoryItem({ measurementUnit: "pieces" }); // no AED price: an unpriced Inventory Other line
  const extra = T(c, `/projects/${projectId}/extra-items`);
  const put = await as.admin.put(extra, { data: { extraItems: [
    { kind: "INVENTORY", code: inv.code, quantity: 4 },
    { kind: "FREE", name: `${run.prefix}Sticker`, quantity: 38.5, unit: "metres" },
  ] } });
  expect(put.status(), await put.text()).toBe(200);
  const rows = (JSON.parse(await put.text()) as { extraItems: { id: string; kind: string }[] }).extraItems;
  const freeId = rows.find((r) => r.kind === "FREE")!.id;
  const invRowId = rows.find((r) => r.kind === "INVENTORY")!.id;

  await withPage(browser, run, "admin", async (o) => {
    const { page } = o;
    await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
    const create = page.getByRole("button", { name: "Create quotation" });
    await expect.poll(() => isHydrated(create)).toBe(true);
    const [created] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && /\/quotation$/.test(r.url())),
      create.click(),
    ]);
    expect(created.status(), await created.text()).toBe(201);
    const q = (JSON.parse(await created.text()) as { quotation: Q }).quotation;
    expect(q.totals.incomplete).toBe(true);

    // an "Other" section after the material sections, a Custom tag in Code, "Not priced" totals, Export PDF off with the (i)
    const other = page.getByTestId("quotation-section").filter({ has: page.getByTestId("quotation-line-custom") });
    await expect(other).toContainText("Other total");
    await expect(other).not.toContainText("Other Items");
    await expect(other.getByTestId("quotation-line")).toHaveCount(2);
    await expect(page.getByTestId("totals-grand")).toHaveText("Not priced");
    await expect(page.getByRole("button", { name: "Export PDF" })).toBeDisabled();
    await expect(page.getByTestId("quotation-pdf-info")).toBeVisible();

    // price the custom line in the popover: the hint reads "Any price above 0"; 0 is refused; no Edited tag once priced
    const customRow = other.locator(`[data-key="${freeId}"]`);
    await customRow.getByTestId("quotation-line-edit").click();
    const pop = page.getByTestId("quotation-line-popover");
    await expect(pop.getByTestId("quotation-line-range")).toHaveText("Any price above 0");
    await pop.getByTestId("quotation-line-input").fill("0");
    await expect(pop.getByTestId("quotation-line-error")).toHaveText("Enter a price above 0.");
    await pop.getByTestId("quotation-line-input").fill("185");
    const [saved] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/quotation/lines")),
      pop.getByTestId("quotation-line-save").click(),
    ]);
    expect(saved.status(), await saved.text()).toBe(200);
    await expect(customRow.getByTestId("quotation-line-edited")).toHaveCount(0);
    await expect(customRow.getByTestId("quotation-line-reset")).toBeVisible();

    // the Inventory Other line is priced through the API (typed price, no Inventory default)
    const invPrice = await as.admin.patch(T(c, `/projects/${projectId}/quotation/lines`), { data: { code: invRowId, unitPrice: "12.00" } });
    expect(invPrice.status(), await invPrice.text()).toBe(200);

    // a Summary edit raises the items-changed banner; Refresh (banner) clears it and keeps the typed custom price
    const more = await as.admin.put(extra, { data: { extraItems: [...rows.map((r) => (r.kind === "FREE" ? { id: r.id, kind: "FREE", name: `${run.prefix}Sticker`, quantity: 38.5, unit: "metres" } : { id: r.id, kind: "INVENTORY", code: inv.code, quantity: 4 })), { kind: "FREE", name: `${run.prefix}Extra`, quantity: 1, unit: "pieces" }] } });
    expect(more.status(), await more.text()).toBe(200);
    await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
    const banner = page.getByTestId("quotation-banner-items").filter({ visible: true });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Other items changed after this quotation was priced.");
    const bbtn = banner.getByRole("button", { name: "Refresh" });
    await expect.poll(() => isHydrated(bbtn)).toBe(true);
    await bbtn.click();
    const [refreshed] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/refresh")),
      page.getByRole("dialog").getByRole("button", { name: "Refresh", exact: true }).click(),
    ]);
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    await expect(page.getByTestId("quotation-banner-items")).toHaveCount(0);
    const q2 = (await getJson<{ quotation: { lines: { key?: string; unitPrice: string | null }[] } }>(as.admin, T(c, `/projects/${projectId}/quotation`))).quotation;
    expect(q2.lines.find((l) => l.key === freeId)?.unitPrice).toBe("185.00");
    expect(q2.lines).toHaveLength(q.lines.length + 1);

    // the new custom row has no price yet: price it, then the PDF opens and carries the Other section
    const newKey = q2.lines.find((l) => l.unitPrice === null)!.key!;
    const last = await as.admin.patch(T(c, `/projects/${projectId}/quotation/lines`), { data: { code: newKey, unitPrice: "9.00" } });
    expect(last.status(), await last.text()).toBe(200);
    await page.reload();
    const exportBtn = page.getByRole("button", { name: "Export PDF" });
    await expect(exportBtn).toBeEnabled();
    await expect.poll(() => isHydrated(exportBtn)).toBe(true);
    const [download] = await Promise.all([page.waitForEvent("download"), exportBtn.click()]);
    const text = fs.readFileSync((await download.path())!).toString("latin1");
    expect(text.includes("FlateDecode"), "uncompressed PDF").toBe(false);
    // pdf.ts prints a section heading upper-cased (sec.title.toUpperCase()), so the Other section reads "OTHER"
    for (const token of [`${run.prefix}Sticker`, inv.code, "OTHER"]) expect(text.includes(token), `PDF has ${token}`).toBe(true);
    expect(await settledProblems(o)).toEqual([]);
  });
});
