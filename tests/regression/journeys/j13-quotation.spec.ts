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
import { setOtherItems } from "../api/quotation-helpers";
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
  const rows = await setOtherItems(as.admin, (p) => T(c, p), projectId!, [
    { kind: "INVENTORY", code: inv.code, quantity: 4 },
    { kind: "FREE", name: `${run.prefix}Sticker`, quantity: 38.5, unit: "metres" },
  ]);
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
    const more = await as.admin.post(extra, { data: { kind: "FREE", name: `${run.prefix}Extra`, quantity: 1, unit: "pieces" } });
    expect(more.status(), await more.text()).toBe(201);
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

// Stage 41 Batch 4 (Q-D71 to Q-D76): the Other-items and History loop on one project. Summary add -> items-changed banner ->
// Refresh pulls it in -> a quotation-page add with a price shows on the Summary and raises no banner -> export saves rev 1 ->
// an unchanged re-export saves nothing -> a quotation-page edit then export saves rev 2 -> rev 1 opens read only with its
// own figures -> a project Reset keeps both copies.
test("J13c: Other items and History: Summary add, banner, Refresh, quotation add, export rev 1, re-export, edit, export rev 2, open rev 1, Reset keeps both", async ({ browser, as, f, run, ledger }) => {
  test.setTimeout(480_000);
  const c = { as, f, run };
  const glass = await sharedItems(c, "GLASS");
  for (const [i, id] of Object.values(glass.ids).entries()) {
    const r = await as.admin.put(`${T(c, `/inventory/${id}/prices`)}`, { data: [{ currency: "AED", price: `${100 + i * 10}.00`, minPrice: `${80 + i * 10}.00`, allowAbove: false }] });
    expect(r.status(), await r.text()).toBe(200);
  }
  const { res, id: projectId } = await createLedgered(as.admin, { run, ledger }, "project", { name: `${run.prefix}j13c-${tag()}`, currency: "AED", projectLocation: "Dubai, UAE" });
  expect(res.status(), await res.text()).toBe(201);
  const selId = await addSelection(as.admin, run.testOrg.slug, projectId!, "GLASS", `${run.prefix}J13c Glass`, glassCfg(glass));
  const room = await buildRoom(as.admin, run.testOrg.slug, run.prefix, projectId!, [wallOf(2000, 2400), PLAIN, PLAIN, PLAIN]);
  const part = await as.admin.patch(T(c, `/partitions/${room.partitionIds[0]}`), { data: { heightMm: 2400, design: oneCellDesign(selId) } });
  expect(part.status(), await part.text()).toBe(200);
  await expectSubmitted(await as.admin.post(T(c, `/projects/${projectId}/submit-design`)));

  const qUrl = T(c, `/projects/${projectId}/quotation`);
  const snaps = async () => (await getJson<{ snapshots: { revision: number; grandTotal: string; number: string }[] }>(as.admin, `${qUrl}/snapshots`)).snapshots;
  type QO = Q & { itemsChanged: boolean };
  const live = async () => (await getJson<{ quotation: QO }>(as.admin, qUrl)).quotation;

  const created = await as.admin.post(qUrl);
  expect(created.status(), await created.text()).toBe(201);
  const q0 = (JSON.parse(await created.text()) as { quotation: QO }).quotation;
  expect(q0.itemsChanged).toBe(false);

  // 1. Summary add (API family of the Summary page) raises the items-changed banner on the quotation
  const sticker = await as.admin.post(T(c, `/projects/${projectId}/extra-items`), { data: { kind: "FREE", name: `${run.prefix}Sticker`, quantity: 4, unit: "pieces" } });
  expect(sticker.status(), await sticker.text()).toBe(201);
  expect((await live()).itemsChanged).toBe(true);

  await withPage(browser, run, "admin", async (o) => {
    const { page } = o;
    const main = page.getByRole("main");
    await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
    const banner = page.getByTestId("quotation-banner-items").filter({ visible: true });
    await expect(banner).toBeVisible();

    // 2. Refresh pulls the Summary row in (unpriced), clears the banner
    const bbtn = banner.getByRole("button", { name: "Refresh" });
    await expect.poll(() => isHydrated(bbtn)).toBe(true);
    await bbtn.click();
    const [refreshed] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/refresh")),
      page.getByRole("dialog").getByRole("button", { name: "Refresh", exact: true }).click(),
    ]);
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    await expect(page.getByTestId("quotation-banner-items")).toHaveCount(0);
    const afterRefresh = await live();
    expect(afterRefresh.lines).toHaveLength(q0.lines.length + 1);
    expect(afterRefresh.totals.incomplete).toBe(true);
    expect(await snaps()).toHaveLength(0);

    // 3. A quotation-page add with a price: on the quotation AND the Summary list, and no banner
    const add = await as.admin.post(`${qUrl}/other-items`, { data: { kind: "FREE", name: `${run.prefix}Fee`, quantity: 2, unit: "pieces", unitPrice: "25.00" } });
    expect(add.status(), await add.text()).toBe(201);
    const summaryRows = (await getJson<{ extraItems: { id: string; name?: string }[] }>(as.admin, T(c, `/projects/${projectId}/extra-items`))).extraItems;
    const fee = summaryRows.find((r) => r.name === `${run.prefix}Fee`);
    expect(fee, "the quotation-page add shows on the Summary").toBeTruthy();
    expect((await live()).itemsChanged, "a quotation-page add never raises the banner").toBe(false);
    // price the Summary-added sticker so the quotation is complete (a price lives on the quotation only)
    const stickerKey = (afterRefresh.lines as { key?: string; unitPrice: string | null }[]).find((l) => l.unitPrice === null)!.key!;
    expect(stickerKey).not.toBe("");
    const priced = await as.admin.patch(`${qUrl}/lines`, { data: { code: stickerKey, unitPrice: "15.00" } });
    expect(priced.status(), await priced.text()).toBe(200);
    await page.reload();
    await expect(page.getByTestId("quotation-banner-items")).toHaveCount(0);
    await expect(main.getByTestId("quotation-line").filter({ hasText: `${run.prefix}Fee` })).toHaveCount(1);

    // 4. Export: the copy is saved first (rev 1); an unchanged re-export saves nothing (200)
    const exportBtn = main.getByRole("button", { name: "Export PDF" });
    await expect(exportBtn).toBeEnabled();
    await expect.poll(() => isHydrated(exportBtn)).toBe(true);
    const exportOnce = async () => {
      const [post] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/snapshots")),
        page.waitForEvent("download"),
        exportBtn.click(),
      ]);
      return post.status();
    };
    expect(await exportOnce()).toBe(201);
    const rev1 = (await snaps())[0];
    expect(rev1.revision).toBe(1);
    expect(await exportOnce()).toBe(200);
    expect(await snaps()).toHaveLength(1);

    // 5. A quotation-page edit, then export: rev 2 with a different grand total
    const edit = await as.admin.patch(`${qUrl}/other-items/${fee!.id}`, { data: { quantity: 3, unitPrice: "25.00" } });
    expect(edit.status(), await edit.text()).toBe(200);
    await page.reload();
    await expect.poll(() => isHydrated(exportBtn)).toBe(true);
    expect(await exportOnce()).toBe(201);
    const list = await snaps();
    expect(list.map((s) => s.revision)).toEqual([2, 1]);
    expect(list[0].grandTotal).not.toBe(list[1].grandTotal);

    // 6. Rev 1 opens read only with its OWN figures, not the live ones
    const historyBtn = main.getByTestId("quotation-history-button");
    await expect.poll(() => isHydrated(historyBtn)).toBe(true);
    await historyBtn.click();
    const rows = page.getByRole("dialog", { name: "History" }).getByTestId("quotation-history-row");
    await expect(rows).toHaveCount(2);
    await page.locator('[data-testid="quotation-history-row"][data-revision="1"]').getByTestId("quotation-history-open").click();
    await expect(main.getByTestId("quotation-number")).toHaveText(`${q0.number} rev 1`);
    await expect(main.getByTestId("quotation-saved-banner")).toBeVisible();
    await expect(main.getByTestId("quotation-grand-total-tile")).toContainText(fmt(list[1].grandTotal));
    await expect(main.getByTestId("quotation-grand-total-tile")).not.toContainText(fmt(list[0].grandTotal));
    await expect(main.getByTestId("quotation-line-edit")).toHaveCount(0);
    await expect(main.getByTestId("quotation-other-edit")).toHaveCount(0);
    expect(await settledProblems(o)).toEqual([]);
  });

  // 7. A project Reset keeps the quotation and both copies (L7, S38-8)
  const reset = await as.admin.post(T(c, `/projects/${projectId}/reset`));
  expect(reset.status(), await reset.text()).toBe(200);
  expect((await snaps()).map((s) => s.revision)).toEqual([2, 1]);
  expect((await as.admin.get(qUrl)).status()).toBe(200);
  expect((await getJson<{ snapshot: { revision: number } }>(as.admin, `${qUrl}/snapshots/1`)).snapshot.revision).toBe(1);
});
