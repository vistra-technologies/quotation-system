/**
 * Quotation API (Stage 38 Batches 3 and 5, 38b/38c): `GET|POST|PATCH .../projects/[projectId]/quotation`,
 * `POST .../quotation/refresh | reset-prices | renew` and `PATCH .../quotation/lines` (one line's unit price).
 *
 * Gates (route source): GET / create / refresh = QUOTE; reset-prices = QUOTE, plus APPLY_DISCOUNT once any line is
 * edited (Q-D33); PATCH (money inputs) and PATCH lines (line price edit, internal users only) = APPLY_DISCOUNT; renew =
 * EXTEND_QUOTE (Admin only by default). All also pass
 * the project ownership filter (an external user sees only their company's projects; a foreign id is 404).
 * Default roles: admin = QUOTE + APPLY_DISCOUNT + EXTEND_QUOTE, member = QUOTE + APPLY_DISCOUNT, distributor = QUOTE,
 * architect = none (the matrix at the bottom derives every 403 from tests/regression/api/permissions.ts).
 *
 * Data: quotations hang off ledgered Test-Org projects and go with them (DRAFT project delete = S38-D7). Prices come
 * from Test-Org inventory: every test records the item price lists it changes and puts exactly those back in
 * `finally` (rule 10). An "edited line" is made through PATCH .../quotation/lines (Batch 5).
 *
 * ONE-WORKER RULE: every test that writes Test Org item prices lives in THIS file (the quotation tests, the projects
 * "AC3 missingPrices" test and the Summary-notice page test, both moved here), because a file runs on one worker, in
 * order. No other spec may write Test Org item prices: a second writer interleaves record/restore and leaves
 * prices changed or makes a quotation create see a price another test just cleared.
 *
 * Not covered live (unit-tested in tests/unit/quotation.test.ts): a Refresh that adds a NEW unpriced code, drops a
 * removed code, or caps a stored fixed discount under a lowered subtotal. Their inputs need a design change that
 * is not worth a live wall.
 */
import fs from "node:fs";
import type { APIResponse } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { covers } from "../fixtures/covers";
import { registerNegatives, GHOST, type Ctx } from "./api-matrix";
import { foreignProjectId } from "./project-helpers";
import { openAs, orgTarget, settledProblems } from "../pages/page-helpers";
import { isHydrated } from "../pages/collect";
import { pillState } from "../journeys/journey-helpers";
import { ok } from "./design-helpers";
import { body, priceItems, materialCodes, setOtherItems, submittedWall, distributorWall, type PriceRow } from "./quotation-helpers";
import { countQuotations, countQuotationSnapshots, rgrSetProjectStatus, rgrSetQuotationState } from "../../e2e/db-helpers";

covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation");
covers("PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/refresh");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/reset-prices");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/renew");
covers("PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/lines");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items");
covers("PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId]");
covers("DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId]");
covers("POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots");
covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots");
covers("GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots/[revision]");

const DAY = 24 * 60 * 60 * 1000;

type Line = {
  code: string; name: string; slot: string | string[]; unit: string; perUnitQuantity: number; quantity: number;
  defaultPrice?: string; minPrice?: string; allowAbove?: boolean; unitPrice: string; amount: string;
  key?: string; source?: string; sourceQuantity?: number;
};
type Totals = { linesTotal: string | null; subtotal: string | null; discountAmount: string | null; discountedAmount: string | null; taxAmount: string | null; grandTotal: string | null; incomplete: boolean; unpricedCount: number };
type Q = {
  id: string; projectId: string; quotationNumber: number; number: string; status: string; currency: string; projectCurrency: string;
  currencyDiffers: boolean; lines: Line[]; extraCharges: { label: string; amount: string }[]; discountType: string; discount: string;
  taxPercent: string; totals: Totals; anyLineEdited: boolean; designChanged: boolean; itemsChanged: boolean; createdByName: string | null; pricedAt: string; quantitiesAt: string; validUntil: string;
};

const quotation = async (r: APIResponse, status = 200) => (await body<{ quotation: Q }>(r, status)).quotation;

/** 2 dp string to integer cents (the strings are exact 2 dp). */
const cents = (s: string) => Math.round(Number(s) * 100);
const fixed = (c: number) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;
/** Half-up integer arithmetic mirroring lib/money.ts (exact for safe integers). */
const lineAmount = (quantity: number, unitCents: number) => Math.floor((Math.round(quantity * 1000) * unitCents + 500) / 1000);
const pct = (c: number, hundredths: number) => Math.floor((c * hundredths + 5000) / 10000);

const qUrl = (url: (p: string) => string, projectId: string, tail = "") => url(`/projects/${projectId}/quotation${tail}`);

// The page test below carries session cookies: no traces (same as pages.spec.ts).
test.use({ trace: "off" });

test.describe("quotation: create and read (API AC3)", () => {
  test("create → 201 QT number, lines at the Inventory max, validUntil = +30 days; second create 409; GET equals it", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { price, restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const r = await as.member.post(qUrl(url, projectId));
      const raw = await r.text();
      expect(r.status(), raw).toBe(201);
      expect(raw).not.toContain("materialByRoom");
      const q = (JSON.parse(raw) as { quotation: Q }).quotation;
      expect(q.number).toMatch(/^QT-\d{4}-\d{4,}$/);
      // M-1: "Prepared by" is the quoting user's full name (User.name, else the username), not the project creator's username
      const me = await body<{ name: string; username: string }>(await as.member.get(url("/me")), 200);
      expect(q.createdByName).toBe(me.name.trim() !== "" ? me.name : me.username);
      expect(Number(q.number.split("-")[2])).toBe(q.quotationNumber);
      expect(q).toMatchObject({ projectId, status: "DRAFT", currency: "AED", projectCurrency: "AED", currencyDiffers: false, designChanged: false, anyLineEdited: false });
      expect(q.lines.map((l) => l.code)).toEqual(expect.arrayContaining(codes));
      expect(q.lines).toHaveLength(codes.length);
      const calc = await body<{ materialList: { code: string; perUnitQuantity: number }[] }>(await as.admin.get(url(`/projects/${projectId}/calculation`)), 200);
      for (const l of q.lines) {
        expect(l.perUnitQuantity, `${l.code} pack size`).toBe(calc.materialList.find((x) => x.code === l.code)!.perUnitQuantity);
        expect(l.unitPrice, l.code).toBe(price.get(l.code));
        expect(l.defaultPrice, l.code).toBe(price.get(l.code));
        expect(l.amount, l.code).toBe(fixed(lineAmount(l.quantity, cents(l.unitPrice))));
        expect(l.minPrice, l.code).toMatch(/^\d+\.\d{2}$/);
      }
      expect(q.lines.find((l) => l.code === codes[0])!.allowAbove).toBe(true);
      const sum = q.lines.reduce((s, l) => s + cents(l.amount!), 0);
      expect(q.totals).toMatchObject({ linesTotal: fixed(sum), subtotal: fixed(sum), discountAmount: "0.00", taxAmount: "0.00", grandTotal: fixed(sum), incomplete: false, unpricedCount: 0 });
      // AC2: default extraCharges are Transport 0.00, Installation 0.00 (Q-D41)
      expect(q.extraCharges).toEqual([{ label: "Transport", amount: "0.00" }, { label: "Installation", amount: "0.00" }]);
      expect([q.discount, q.taxPercent]).toEqual(["0.00", "0.00"]);
      expect(Date.parse(q.validUntil) - Date.parse(q.pricedAt)).toBe(30 * DAY);

      const dup = await as.member.post(qUrl(url, projectId));
      expect(await body(dup, 409)).toMatchObject({ code: "QUOTATION_EXISTS" });

      expect(await quotation(await as.member.get(qUrl(url, projectId)))).toEqual(q);
    } finally {
      await restore();
    }
  });

  test("no calculation → 422 \"Submit the design first\" (create and refresh), GET → 404 NO_QUOTATION", async ({ as, f, url }) => {
    const fresh = await f.project();
    expect(await body(await as.member.post(qUrl(url, fresh.id)), 422)).toEqual({ error: "Submit the design first", code: "NO_CALCULATION" });
    expect(await body(await as.member.get(qUrl(url, fresh.id)), 404)).toEqual({ error: "No quotation found for this project", code: "NO_QUOTATION" });
    expect(await body(await as.member.post(qUrl(url, fresh.id, "/refresh")), 404)).toMatchObject({ code: "NO_QUOTATION" });
    expect(await countQuotations(fresh.id)).toBe(0);
  });
});

test.describe("quotation: unpriced lines (API AC4)", () => {
  test("create with an unpriced code gives 201 with a null-priced line and incomplete totals; Reset leaves null untouched (S40-D7); Refresh in a new currency nulls all when no prices", async ({ as, f, url }) => {
    test.setTimeout(240_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const target = codes[codes.length - 1];
    const restores: Array<() => Promise<void>> = [];
    try {
      // Price all codes but one; create succeeds with a null-priced line for the unpriced code (Q-D49)
      restores.push((await priceItems(as.admin, url, codes, "AED", [target])).restore);
      const q0 = await quotation(await as.member.post(qUrl(url, projectId)), 201);
      expect(await countQuotations(projectId)).toBe(1);
      const nullLine = q0.lines.find((l) => l.code === target);
      expect(nullLine, `null-priced line for ${target}`).toBeTruthy();
      expect(nullLine!.unitPrice).toBeNull();
      expect(nullLine!.amount).toBeNull();
      expect(q0.totals.incomplete).toBe(true);
      expect(q0.totals.unpricedCount).toBeGreaterThan(0);
      // All totals are null while any line is unpriced (S40-D11)
      expect(q0.totals.grandTotal).toBeNull();
      expect(q0.totals.subtotal).toBeNull();

      // Reset all prices: the null-priced line stays null (S40-D7: left untouched on reset)
      const r1 = await quotation(await as.member.post(qUrl(url, projectId, "/reset-prices")));
      expect(r1.lines.find((l) => l.code === target)!.unitPrice).toBeNull();
      expect(r1.totals.incomplete).toBe(true);

      // Price the target: create a new quotation (need delete+create or just check a new project)
      // Just verify that pricing it and re-running Reset takes it off null (S40-D7: upgrade on Refresh)
      restores.push((await priceItems(as.admin, url, [target], "AED")).restore);
      const r2 = await quotation(await as.member.post(qUrl(url, projectId, "/refresh")));
      expect(r2.lines.find((l) => l.code === target)!.unitPrice).not.toBeNull();
      expect(r2.totals.incomplete).toBe(false);
      expect(r2.totals.grandTotal).not.toBeNull();

      // Currency change: unpriced in USD; Refresh 200, every line null, totals incomplete
      const patchCur = await as.admin.patch(url(`/projects/${projectId}`), { data: { currency: "USD" } });
      expect(patchCur.status(), await patchCur.text()).toBe(200);
      restores.push((await priceItems(as.admin, url, codes, "USD", codes)).restore); // clears any USD price
      const r3 = await quotation(await as.member.post(qUrl(url, projectId, "/refresh")));
      expect(r3.totals.incomplete).toBe(true);
      expect(r3.totals.unpricedCount).toBe(codes.length);
      expect(r3.lines.every((l) => l.unitPrice === null)).toBe(true);
      // The stored quotation is updated (new currency, all null lines)
      const still = await quotation(await as.member.get(qUrl(url, projectId)));
      expect(still).toMatchObject({ currency: "USD", projectCurrency: "USD", currencyDiffers: false });
      expect(still.totals.incomplete).toBe(true);
    } finally {
      for (const restore of restores.reverse()) await restore();
    }
  });
});

test.describe("quotation: refresh (API AC5), reset prices and renew (API AC6)", () => {
  test("Refresh keeps prices and validUntil; GET reports design changed before it and not after", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const q0 = await quotation(await as.member.post(qUrl(url, projectId)), 201);
      expect(q0.designChanged).toBe(false);
      const rc = await as.admin.post(url(`/projects/${projectId}/recompute`));
      expect(rc.status(), await rc.text()).toBe(200);
      expect((await quotation(await as.member.get(qUrl(url, projectId)))).designChanged).toBe(true);

      // Q-D36: Reset all prices re-prices the STORED quantities, so it must not clear the banner (quantitiesAt untouched)
      const reset = await quotation(await as.member.post(qUrl(url, projectId, "/reset-prices")));
      expect(reset.designChanged).toBe(true);
      expect(reset.quantitiesAt).toBe(q0.quantitiesAt);
      expect(Date.parse(reset.pricedAt)).toBeGreaterThan(Date.parse(q0.pricedAt));
      const renewed = await quotation(await as.admin.post(qUrl(url, projectId, "/renew")));
      expect(renewed.designChanged).toBe(true);
      const patched = await quotation(await as.member.patch(qUrl(url, projectId), { data: { taxPercent: "5" } }));
      expect(patched.designChanged).toBe(true);
      expect(patched.quantitiesAt).toBe(q0.quantitiesAt);

      const q1 = await quotation(await as.member.post(qUrl(url, projectId, "/refresh")));
      expect(q1.designChanged).toBe(false);
      expect(Date.parse(q1.quantitiesAt)).toBeGreaterThan(Date.parse(q0.quantitiesAt));
      expect(q1.validUntil).toBe(patched.validUntil); // Refresh never touches validUntil
      expect(Date.parse(q1.pricedAt)).toBeGreaterThan(Date.parse(q0.pricedAt));
      expect(q1.lines.map((l) => [l.code, l.unitPrice, l.defaultPrice])).toEqual(q0.lines.map((l) => [l.code, l.unitPrice, l.defaultPrice]));
      expect(q1.quotationNumber).toBe(q0.quotationNumber);
    } finally {
      await restore();
    }
  });

  test("Reset all prices re-reads Inventory and restarts validUntil; Renew adds 30 days and needs EXTEND_QUOTE", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const q0 = await quotation(await as.member.post(qUrl(url, projectId)), 201);
      // the Inventory price of the first code moves (priceItems restores the original list at the end)
      const inv = await body<{ items: { id: string; code: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
      const item = inv.items.find((i) => i.code === codes[0])!;
      const bumped = item.prices.map((p) => (p.currency === "AED" ? { ...p, price: "777.00", minPrice: "700.00" } : p));
      expect((await as.admin.put(url(`/inventory/${item.id}/prices`), { data: bumped })).status()).toBe(200);
      // an Inventory change never touches the stored quotation
      expect((await quotation(await as.member.get(qUrl(url, projectId)))).lines).toEqual(q0.lines);

      const q1 = await quotation(await as.member.post(qUrl(url, projectId, "/reset-prices")));
      const l0 = q1.lines.find((l) => l.code === codes[0])!;
      expect([l0.unitPrice, l0.defaultPrice, l0.minPrice]).toEqual(["777.00", "777.00", "700.00"]);
      expect(q1.lines.map((l) => l.quantity)).toEqual(q0.lines.map((l) => l.quantity));
      expect(Date.parse(q1.validUntil)).toBeGreaterThan(Date.parse(q0.validUntil));
      expect(Date.parse(q1.validUntil) - Date.parse(q1.pricedAt)).toBe(30 * DAY);

      expect((await as.member.post(qUrl(url, projectId, "/renew"))).status()).toBe(403);
      const q2 = await quotation(await as.admin.post(qUrl(url, projectId, "/renew")));
      expect(Date.parse(q2.validUntil) - Date.parse(q1.validUntil)).toBe(30 * DAY);
      expect(q2.lines).toEqual(q1.lines); // no repricing
    } finally {
      await restore();
    }
  });
});

test.describe("quotation: permissions and the edited-line gates (API AC7, AC7b, AC7d)", () => {
  test("distributor (QUOTE only) creates, refreshes and resets on its own project; PATCH and Renew 403; another company's project is 404", async ({ as, f, url, run, ledger }) => {
    test.setTimeout(240_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const restores: Array<() => Promise<void>> = [];
    try {
      restores.push((await priceItems(as.admin, url, codes, "AED")).restore);
      const q0 = await quotation(await as.distributor.post(qUrl(url, projectId)), 201);
      // Q-D34: an external user never receives the price floor (minPrice / allowAbove / defaultPrice), on create or GET
      const noRange = ["amount", "code", "key", "name", "perUnitQuantity", "quantity", "slot", "source", "unit", "unitPrice"];
      for (const l of q0.lines) expect(Object.keys(l).sort(), l.code).toEqual(noRange);
      const dGet = await as.distributor.get(qUrl(url, projectId));
      expect(dGet.status()).toBe(200);
      for (const l of (await quotation(dGet)).lines) expect(Object.keys(l).sort(), l.code).toEqual(noRange);
      // staff do get it
      const staff0 = await quotation(await as.admin.get(qUrl(url, projectId)));
      for (const l of staff0.lines) expect([l.defaultPrice, l.minPrice], l.code).toEqual([expect.stringMatching(/^\d+\.\d{2}$/), expect.stringMatching(/^\d+\.\d{2}$/)]);
      expect((await as.distributor.patch(qUrl(url, projectId), { data: { transport: "1.00" } })).status()).toBe(403);
      expect((await as.distributor.post(qUrl(url, projectId, "/renew"))).status()).toBe(403);
      // 38c: line price edits are internal-staff only (APPLY_DISCOUNT); the distributor is refused before anything is read
      expect((await as.distributor.patch(qUrl(url, projectId, "/lines"), { data: { code: staff0.lines[0].code, reset: true } })).status()).toBe(403);
      expect((await as.architect.get(qUrl(url, projectId))).status()).toBe(403);

      // no edited line: Reset all prices is a QUOTE action
      expect((await quotation(await as.distributor.post(qUrl(url, projectId, "/reset-prices")))).anyLineEdited).toBe(false);

      // API AC7b: one edited line -> QUOTE alone is refused, APPLY_DISCOUNT holders may reset
      const edited = fixed(cents(staff0.lines[0].minPrice!)); // the first code is priced 100.00, min 80.00
      expect(edited).not.toBe(staff0.lines[0].defaultPrice);
      const code0 = staff0.lines[0].code;
      expect((await quotation(await as.admin.patch(qUrl(url, projectId, "/lines"), { data: { code: code0, unitPrice: edited } }))).anyLineEdited).toBe(true);
      expect((await quotation(await as.admin.get(qUrl(url, projectId)))).anyLineEdited).toBe(true);
      const denied = await as.distributor.post(qUrl(url, projectId, "/reset-prices"));
      expect(await body(denied, 403)).toEqual({ error: "Forbidden: missing permission APPLY_DISCOUNT" });
      expect((await quotation(await as.admin.get(qUrl(url, projectId)))).lines[0].unitPrice).toBe(edited); // nothing written

      // API AC7d: Refresh (QUOTE only, same currency) is 200 and keeps the edit
      const kept = await quotation(await as.distributor.post(qUrl(url, projectId, "/refresh")));
      expect(kept.lines[0].unitPrice).toBe(edited);
      expect(kept.anyLineEdited).toBe(true);

      const cleared = await quotation(await as.member.post(qUrl(url, projectId, "/reset-prices")));
      expect(cleared.anyLineEdited).toBe(false);
      expect(cleared.lines[0].unitPrice).toBe(cleared.lines[0].defaultPrice); // (member = staff, sees the range)

      // API AC7d, currency change: a fixed discount, an edit, then the project moves to USD
      expect((await quotation(await as.member.patch(qUrl(url, projectId), { data: { discountType: "FIXED", discount: "10.00" } }))).discount).toBe("10.00");
      expect((await quotation(await as.admin.patch(qUrl(url, projectId, "/lines"), { data: { code: code0, unitPrice: fixed(cents(staff0.lines[0].minPrice!)) } }))).anyLineEdited).toBe(true);
      const patch = await as.admin.patch(url(`/projects/${projectId}`), { data: { currency: "USD" } });
      expect(patch.status(), await patch.text()).toBe(200);
      const usd = await priceItems(as.admin, url, codes, "USD");
      restores.push(usd.restore);
      const changed = await quotation(await as.distributor.post(qUrl(url, projectId, "/refresh")));
      expect(changed).toMatchObject({ currency: "USD", projectCurrency: "USD", currencyDiffers: false, anyLineEdited: false, discountType: "FIXED", discount: "0.00" });
      for (const l of changed.lines) expect(l.unitPrice, l.code).toBe(usd.price.get(l.code));
    } finally {
      for (const restore of restores.reverse()) await restore();
    }

    // ownership: the company-less project of another test is invisible to the distributor
    const other = await f.project();
    expect(await body(await as.distributor.get(qUrl(url, other.id)), 404)).toEqual({ error: "Project not found" });
    expect((await as.distributor.post(qUrl(url, other.id))).status()).toBe(404);
  });
});

test.describe("quotation: line price edits (38c, API AC2, AC3)", () => {
  test("PATCH lines sets one line within its stored range, recomputes amount and totals, 400 names the range, 404 unknown code, reset restores the stored default", async ({ as, f, url }) => {
    test.setTimeout(240_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    expect(codes.length).toBeGreaterThanOrEqual(2);
    const restores: Array<() => Promise<void>> = [];
    try {
      restores.push((await priceItems(as.admin, url, codes, "AED")).restore);
      const q0 = await quotation(await as.member.post(qUrl(url, projectId)), 201);
      const [free, capped] = [q0.lines.find((l) => l.code === codes[0])!, q0.lines.find((l) => l.code === codes[1])!];
      // priceItems: codes[0] = 100.00 / min 80.00 with no upper limit; codes[1] = 110.00 / min 90.00 capped at the max
      expect([free.allowAbove, capped.allowAbove]).toEqual([true, false]);
      const lines = qUrl(url, projectId, "/lines");

      // a valid edit: price, amount and totals follow; pricing/quantity timestamps and validUntil do not move
      const edit = await quotation(await as.member.patch(lines, { data: { code: capped.code, unitPrice: "95.50" } }));
      const l1 = edit.lines.find((l) => l.code === capped.code)!;
      expect([l1.unitPrice, l1.defaultPrice, l1.minPrice]).toEqual(["95.50", capped.defaultPrice, capped.minPrice]);
      expect(l1.amount).toBe(fixed(lineAmount(l1.quantity, 9550)));
      expect(edit.anyLineEdited).toBe(true);
      const sum = edit.lines.reduce((s, l) => s + cents(l.amount), 0);
      expect(edit.totals).toMatchObject({ linesTotal: fixed(sum), grandTotal: fixed(sum) });
      expect([edit.pricedAt, edit.quantitiesAt, edit.validUntil]).toEqual([q0.pricedAt, q0.quantitiesAt, q0.validUntil]);
      expect(edit.lines.find((l) => l.code === free.code)).toEqual(free); // the other lines are untouched
      expect((await quotation(await as.member.get(qUrl(url, projectId)))).lines.find((l) => l.code === capped.code)!.unitPrice).toBe("95.50");

      // bounds are inclusive, the message names the range, nothing is written on a refusal
      for (const price of ["90.00", "110.00"]) {
        expect((await quotation(await as.member.patch(lines, { data: { code: capped.code, unitPrice: price } }))).lines.find((l) => l.code === capped.code)!.unitPrice).toBe(price);
      }
      for (const price of ["89.99", "110.01"]) {
        expect(await body(await as.member.patch(lines, { data: { code: capped.code, unitPrice: price } }), 400)).toEqual({ error: "Enter a price from 90 to 110." });
      }
      expect(await body(await as.member.patch(lines, { data: { code: free.code, unitPrice: "79.99" } }), 400)).toEqual({ error: "Enter a price of 80 or more." });
      expect((await quotation(await as.member.patch(lines, { data: { code: free.code, unitPrice: "4200.00" } }))).lines.find((l) => l.code === free.code)!.unitPrice).toBe("4200.00");
      expect((await quotation(await as.member.get(qUrl(url, projectId)))).lines.find((l) => l.code === capped.code)!.unitPrice).toBe("110.00");

      // unknown code is 404 NO_LINE; both bodies are refused when malformed
      expect(await body(await as.member.patch(lines, { data: { code: "NOPE-0", unitPrice: "1.00" } }), 404)).toMatchObject({ code: "NO_LINE" });
      expect(await body(await as.member.patch(lines, { data: { code: "NOPE-0", reset: true } }), 404)).toMatchObject({ code: "NO_LINE" });

      // reset one line: back to its stored default, the other edit stays
      const reset = await quotation(await as.member.patch(lines, { data: { code: free.code, reset: true } }));
      expect(reset.lines.find((l) => l.code === free.code)).toEqual(free);
      expect(reset.lines.find((l) => l.code === capped.code)!.unitPrice).toBe("110.00");
      expect(reset.anyLineEdited).toBe(false); // 110.00 equals the stored default again
    } finally {
      for (const restore of restores.reverse()) await restore();
    }
  });

  test("API AC3: a later Inventory price or minimum change does not touch an edited line; Refresh keeps it; the range check keeps using the stored copy; Reset all prices discards it", async ({ as, f, url }) => {
    test.setTimeout(240_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const restores: Array<() => Promise<void>> = [];
    try {
      restores.push((await priceItems(as.admin, url, codes, "AED")).restore);
      const q0 = await quotation(await as.member.post(qUrl(url, projectId)), 201);
      const target = q0.lines.find((l) => l.code === codes[1])!; // 110.00, min 90.00, capped
      const lines = qUrl(url, projectId, "/lines");
      expect((await quotation(await as.member.patch(lines, { data: { code: target.code, unitPrice: "95.00" } }))).anyLineEdited).toBe(true);

      // the live Inventory now says 500.00 / min 400.00 for the same item
      const inv = await body<{ items: { id: string; code: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
      const item = inv.items.find((x) => x.code === target.code)!;
      const prior = item.prices.map(({ currency, price, minPrice, allowAbove }) => ({ currency, price, minPrice, allowAbove }));
      restores.push(async () => {
        const r = await as.admin.put(url(`/inventory/${item.id}/prices`), { data: prior });
        expect(r.status(), await r.text()).toBe(200);
      });
      const live = [...prior.filter((p) => p.currency !== "AED"), { currency: "AED", price: "500.00", minPrice: "400.00", allowAbove: false }];
      const put = await as.admin.put(url(`/inventory/${item.id}/prices`), { data: live });
      expect(put.status(), await put.text()).toBe(200);

      const after = await quotation(await as.member.get(qUrl(url, projectId)));
      const kept = after.lines.find((l) => l.code === target.code)!;
      expect([kept.unitPrice, kept.defaultPrice, kept.minPrice]).toEqual(["95.00", "110.00", "90.00"]);
      // Refresh in the same currency keeps the edit and the stored range
      const refreshed = (await quotation(await as.member.post(qUrl(url, projectId, "/refresh")))).lines.find((l) => l.code === target.code)!;
      expect([refreshed.unitPrice, refreshed.defaultPrice, refreshed.minPrice]).toEqual(["95.00", "110.00", "90.00"]);
      // the check uses the stored copy: 96 is inside 90 to 110 although the live minimum is 400; 450 is above the stored cap
      expect((await quotation(await as.member.patch(lines, { data: { code: target.code, unitPrice: "96.00" } }))).lines.find((l) => l.code === target.code)!.unitPrice).toBe("96.00");
      expect(await body(await as.member.patch(lines, { data: { code: target.code, unitPrice: "450.00" } }), 400)).toEqual({ error: "Enter a price from 90 to 110." });
      // per-line Reset goes to the STORED default (110.00), not the live 500.00
      expect((await quotation(await as.member.patch(lines, { data: { code: target.code, reset: true } }))).lines.find((l) => l.code === target.code)!.unitPrice).toBe("110.00");
      // Reset all prices re-reads Inventory and discards edits: now the live 500.00 / 400.00
      await quotation(await as.member.patch(lines, { data: { code: target.code, unitPrice: "100.00" } }));
      const all = (await quotation(await as.admin.post(qUrl(url, projectId, "/reset-prices")))).lines.find((l) => l.code === target.code)!;
      expect([all.unitPrice, all.defaultPrice, all.minPrice]).toEqual(["500.00", "500.00", "400.00"]);
    } finally {
      for (const restore of restores.reverse()) await restore();
    }
  });
});

test.describe("quotation: money inputs (API AC7c)", () => {
  test("PATCH recomputes the totals chain server-side; a typed fixed discount above the subtotal is 400, equal is 200", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const q0 = await quotation(await as.member.post(qUrl(url, projectId)), 201);
      const lines = q0.lines.reduce((s, l) => s + cents(l.amount), 0);

      const q1 = await quotation(
        await as.member.patch(qUrl(url, projectId), { data: { extraCharges: [{ label: "Transport", amount: "10.00" }, { label: "Installation", amount: "5.50" }], discountType: "PERCENT", discount: "10", taxPercent: "18" } }),
      );
      const subtotal = lines + 1000 + 550;
      const discount = pct(subtotal, 1000);
      const tax = pct(subtotal - discount, 1800);
      expect(q1.extraCharges).toEqual([{ label: "Transport", amount: "10.00" }, { label: "Installation", amount: "5.50" }]);
      expect([q1.discountType, q1.discount, q1.taxPercent]).toEqual(["PERCENT", "10.00", "18.00"]);
      expect(q1.totals).toEqual({
        linesTotal: fixed(lines), subtotal: fixed(subtotal), discountAmount: fixed(discount),
        discountedAmount: fixed(subtotal - discount), taxAmount: fixed(tax), grandTotal: fixed(subtotal - discount + tax),
        incomplete: false, unpricedCount: 0,
      });

      // a typed fixed discount above the subtotal: 400 naming the subtotal, nothing written
      const over = await as.member.patch(qUrl(url, projectId), { data: { discountType: "FIXED", discount: fixed(subtotal + 1) } });
      expect(await body(over, 400)).toEqual({ error: `The discount cannot exceed the subtotal (${fixed(subtotal)})` });
      const after = await quotation(await as.member.get(qUrl(url, projectId)));
      expect([after.discountType, after.discount]).toEqual(["PERCENT", "10.00"]);
      // a percentage above 100 likewise
      expect((await as.member.patch(qUrl(url, projectId), { data: { discountType: "PERCENT", discount: "100.01" } })).status()).toBe(400);

      // equal to the subtotal fits; tax on the zero remainder is zero
      const eq = await quotation(await as.member.patch(qUrl(url, projectId), { data: { discountType: "FIXED", discount: fixed(subtotal) } }));
      expect(eq.totals).toMatchObject({ subtotal: fixed(subtotal), discountAmount: fixed(subtotal), discountedAmount: "0.00", taxAmount: "0.00", grandTotal: "0.00" });
    } finally {
      await restore();
    }
  });
});

test.describe("quotation: deleted with its project (API AC9)", () => {
  test("DELETE project removes its quotation", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      await quotation(await as.member.post(qUrl(url, projectId)), 201);
      expect(await countQuotations(projectId)).toBe(1);
      const del = await as.admin.delete(url(`/projects/${projectId}`));
      expect(del.status(), await del.text()).toBe(200);
      expect(await countQuotations(projectId)).toBe(0);
    } finally {
      await restore();
    }
  });
});

// ─── moved here (Test Org price writers, one worker) ────────────────────────────────────────────────────────

test.describe("Test Org price writers kept in this file", () => {
  // Was projects.spec.ts "AC3": the calculation GET lists material-list items with no price in the project currency.
  test("projects AC3: missingPrices lists unpriced list items; pricing one in the project currency removes it (prices restored)", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    type Calc = { materialList: { code: string }[]; missingPrices: { currency: string; items: { code: string; name: string }[] } };
    const readCalc = async () => await body<Calc>(await as.member.get(url(`/projects/${projectId}/calculation`)), 200);
    const before = await readCalc();
    const { currency } = before.missingPrices;
    const target = before.missingPrices.items[0]?.code ?? before.materialList[0].code;
    const inv = await body<{ items: { id: string; code: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
    const item = inv.items.find((i) => i.code === target);
    expect(item, `inventory item ${target}`).toBeTruthy();
    // Rule 10: record the item's own price list first and put exactly that back, even when an assertion fails.
    const prior = item!.prices.map((x) => ({ currency: x.currency, price: x.price, minPrice: x.minPrice, allowAbove: x.allowAbove }));
    try {
      const others = prior.filter((x) => x.currency !== currency);
      // Unpriced first (positive half): the target must be listed whatever the Test Org already had priced.
      const clear = await as.admin.put(url(`/inventory/${item!.id}/prices`), { data: others });
      expect(clear.status(), await clear.text()).toBe(200);
      const unpriced = await readCalc();
      expect(unpriced.missingPrices.currency).toBe(currency);
      expect(unpriced.missingPrices.items.map((i) => i.code)).toContain(target);
      expect(unpriced.missingPrices.items.find((i) => i.code === target)!.name).toEqual(expect.any(String));
      // Then priced: it disappears and nothing else changes.
      const put = await as.admin.put(url(`/inventory/${item!.id}/prices`), { data: [...others, { currency, price: "10.00", minPrice: "8.00", allowAbove: false }] });
      expect(put.status(), await put.text()).toBe(200);
      const after = await readCalc();
      expect(after.missingPrices.currency).toBe(currency);
      expect(after.missingPrices.items.map((i) => i.code)).not.toContain(target);
      expect(after.missingPrices.items.length).toBe(unpriced.missingPrices.items.length - 1);
    } finally {
      const back = await as.admin.put(url(`/inventory/${item!.id}/prices`), { data: prior });
      expect(back.status(), await back.text()).toBe(200);
    }
    // restored: the target is listed again exactly when it was before this test touched it
    expect((await readCalc()).missingPrices.items.map((i) => i.code).includes(target)).toBe(before.missingPrices.items.some((i) => i.code === target));
    // and the restore is exact
    const finalInv = await body<{ items: { id: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
    expect(finalInv.items.find((i) => i.id === item!.id)!.prices.map((x) => ({ currency: x.currency, price: x.price, minPrice: x.minPrice, allowAbove: x.allowAbove }))).toEqual(prior);
  });

  // Stage 38 B2 review N3: the notice's "Open Inventory" link needs MANAGE_PRICING: a distributor sees the notice without it.
  test("UI AC3b: Summary missing-price notice, a distributor sees it but no 'Open Inventory' link; an admin sees the link", async ({ browser, run, f, as, url, ledger }) => {
    test.setTimeout(240_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, [codes[0]], "AED", [codes[0]]); // AED = the project currency
    try {
      const calc = await ok<{ missingPrices: { currency: string; items: { code: string }[] } }>(await as.admin.get(url(`/projects/${projectId}/calculation`)));
      expect(calc.missingPrices.items.map((i) => i.code)).toContain(codes[0]);
      const n = calc.missingPrices.items.length;
      const text = `${n === 1 ? "1 item has" : `${n} items have`} no AED price; price ${n === 1 ? "it" : "them"} on the Quotation.`;
      for (const who of ["distributor", "admin"] as const) {
        const o = await openAs(browser, run, who);
        try {
          await o.page.goto(orgTarget(run, `/projects/${projectId}/summary`));
          const notice = o.page.getByTestId("missing-prices-notice").filter({ visible: true });
          await expect(notice).toContainText(text);
          const link = notice.getByRole("link", { name: "Open Inventory" });
          if (who === "distributor") await expect(link).toHaveCount(0);
          else await expect(link).toHaveAttribute("href", /\/admin\/inventory\?price=unpriced$/);
        } finally {
          await o.ctx.close();
        }
      }
    } finally {
      await restore();
    }
  });
});

// ─── Other-section items (Stage 40 Batch 4) ─────────────────────────────────────────────────────────────

const qUrl2 = (url: (p: string) => string, projectId: string, tail = "") => url(`/projects/${projectId}/quotation${tail}`);

test.describe("extra-items to quotation: Other lines in create/refresh/PATCH (AC3 to AC6)", () => {
  test("AC3: quotation create includes Other lines; INVENTORY priced, FREE null-priced; incomplete", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const item = await f.inventoryItem({ measurementUnit: "pieces" });
    const { restore: restoreMaterial } = await priceItems(as.admin, url, codes, "AED");
    const invData = await body<{ items: { id: string; code: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
    const otherItem = invData.items.find((i) => i.code === item.code);
    expect(otherItem, "other item in inventory").toBeTruthy();
    const priorPrices = otherItem!.prices.map(({ currency, price, minPrice, allowAbove }) => ({ currency, price, minPrice, allowAbove }));
    const restoreOther = async () => {
      const r = await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), { data: priorPrices });
      expect(r.status(), await r.text()).toBe(200);
    };
    try {
      await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), {
        data: [...priorPrices.filter((p) => p.currency !== "AED"), { currency: "AED", price: "50.00", minPrice: "40.00", allowAbove: false }],
      });
      const freeId = "11111111-1111-4111-8111-111111111111";
      const invId = "22222222-2222-4222-8222-222222222222";
      await setOtherItems(as.admin, url, projectId, [
          { id: invId, kind: "INVENTORY", code: item.code, quantity: 2 },
          { id: freeId, kind: "FREE", name: "Special delivery", quantity: 1, unit: "pieces" },
        ]);
      const q = await body<{ quotation: { lines: Array<{ code: string; source?: string; key?: string; unitPrice: string | null; amount: string | null }>; totals: { incomplete: boolean } } }>(
        await as.member.post(qUrl2(url, projectId)), 201,
      );
      const otherLines = q.quotation.lines.filter((l) => l.source === "OTHER");
      expect(otherLines).toHaveLength(2);
      const invLine = otherLines.find((l) => l.code === item.code);
      expect(invLine?.key).toBe(invId);
      expect(invLine?.unitPrice).toBe("50.00");
      expect(invLine?.amount).toBeTruthy();
      const freeLine = otherLines.find((l) => l.code === "");
      expect(freeLine?.key).toBe(freeId);
      expect(freeLine?.unitPrice).toBeNull();
      expect(freeLine?.amount).toBeNull();
      expect(q.quotation.totals.incomplete).toBe(true);
    } finally {
      await restoreMaterial();
      await restoreOther();
    }
  });

  test("AC4: itemsChanged is false after create; true after a Summary add; false after Refresh", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const q0 = await body<{ quotation: { itemsChanged: boolean } }>(await as.member.post(qUrl2(url, projectId)), 201);
      expect(q0.quotation.itemsChanged).toBe(false);
      await setOtherItems(as.admin, url, projectId, [{ kind: "FREE", name: "Setup fee", quantity: 1, unit: "pieces" }]);
      const q1 = await body<{ quotation: { itemsChanged: boolean } }>(await as.member.get(qUrl2(url, projectId)), 200);
      expect(q1.quotation.itemsChanged).toBe(true);
      const q2 = await body<{ quotation: { itemsChanged: boolean; lines: Array<{ source?: string }> } }>(
        await as.member.post(qUrl2(url, projectId, "/refresh")), 200,
      );
      expect(q2.quotation.itemsChanged).toBe(false);
      expect(q2.quotation.lines.some((l) => l.source === "OTHER")).toBe(true);
    } finally {
      await restore();
    }
  });

  test("AC5: Refresh carries over typed price on FREE line; INVENTORY Other line takes new price when previously null-priced", async ({ as, f, url }) => {
    test.setTimeout(240_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const item = await f.inventoryItem({ measurementUnit: "pieces" });
    const { restore: restoreMaterial } = await priceItems(as.admin, url, codes, "AED");
    const invData = await body<{ items: { id: string; code: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
    const otherItem = invData.items.find((i) => i.code === item.code);
    expect(otherItem, "other item in inventory").toBeTruthy();
    const priorPrices = otherItem!.prices.map(({ currency, price, minPrice, allowAbove }) => ({ currency, price, minPrice, allowAbove }));
    const restoreOther = async () => {
      const r = await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), { data: priorPrices });
      expect(r.status(), await r.text()).toBe(200);
    };
    try {
      // No AED price initially for the Other INVENTORY item
      await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), {
        data: priorPrices.filter((p) => p.currency !== "AED"),
      });
      const freeId = "33333333-3333-4333-8333-333333333333";
      const invId = "44444444-4444-4444-8444-444444444444";
      await setOtherItems(as.admin, url, projectId, [
          { id: invId, kind: "INVENTORY", code: item.code, quantity: 1 },
          { id: freeId, kind: "FREE", name: "Commission", quantity: 1, unit: "pieces" },
        ]);
      // Create: INVENTORY Other line is null-priced
      const q0 = await body<{ quotation: { lines: Array<{ code: string; key?: string; source?: string; unitPrice: string | null }> } }>(
        await as.member.post(qUrl2(url, projectId)), 201,
      );
      expect(q0.quotation.lines.find((l) => l.source === "OTHER" && l.code === item.code)?.unitPrice).toBeNull();
      // Set typed price on the FREE line using its key (S40-D6)
      const patch1 = await as.member.patch(qUrl2(url, projectId, "/lines"), { data: { code: freeId, unitPrice: "250.00" } });
      expect(patch1.status(), await patch1.text()).toBe(200);
      // Now price the INVENTORY Other item
      await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), {
        data: [...priorPrices.filter((p) => p.currency !== "AED"), { currency: "AED", price: "75.00", minPrice: "60.00", allowAbove: false }],
      });
      // Refresh: INVENTORY takes new price; FREE keeps typed price
      const q1 = await body<{ quotation: { lines: Array<{ code: string; key?: string; source?: string; unitPrice: string | null }> } }>(
        await as.member.post(qUrl2(url, projectId, "/refresh")), 200,
      );
      expect(q1.quotation.lines.find((l) => l.source === "OTHER" && l.code === item.code)?.unitPrice).toBe("75.00");
      expect(q1.quotation.lines.find((l) => l.source === "OTHER" && l.key === freeId)?.unitPrice).toBe("250.00");
    } finally {
      await restoreMaterial();
      await restoreOther();
    }
  });

  test("AC7: Reset all prices keeps Other INVENTORY line's key and source; FREE Other line is untouched", async ({ as, f, url }) => {
    test.setTimeout(240_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const item = await f.inventoryItem({ measurementUnit: "pieces" });
    const { restore: restoreMaterial } = await priceItems(as.admin, url, codes, "AED");
    const invData = await body<{ items: { id: string; code: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
    const otherItem = invData.items.find((i) => i.code === item.code);
    expect(otherItem, "other item in inventory").toBeTruthy();
    const priorPrices = otherItem!.prices.map(({ currency, price, minPrice, allowAbove }) => ({ currency, price, minPrice, allowAbove }));
    const restoreOther = async () => {
      const r = await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), { data: priorPrices });
      expect(r.status(), await r.text()).toBe(200);
    };
    try {
      await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), {
        data: [...priorPrices.filter((p) => p.currency !== "AED"), { currency: "AED", price: "80.00", minPrice: "60.00", allowAbove: false }],
      });
      const invId = "66666666-6666-4666-8666-666666666666";
      const freeId = "77777777-7777-4777-8777-777777777777";
      await setOtherItems(as.admin, url, projectId, [
          { id: invId, kind: "INVENTORY", code: item.code, quantity: 1 },
          { id: freeId, kind: "FREE", name: "Handling", quantity: 1, unit: "pieces" },
        ]);
      await as.member.post(qUrl2(url, projectId)); // create
      // Edit the INVENTORY Other line by its key to diverge from the default
      const edit = await as.member.patch(qUrl2(url, projectId, "/lines"), { data: { code: invId, unitPrice: "60.00" } });
      expect(edit.status(), await edit.text()).toBe(200);
      // Reset all prices
      const r = await body<{ quotation: { lines: Array<{ code: string; key?: string; source?: string; unitPrice: string | null }> } }>(
        await as.member.post(qUrl2(url, projectId, "/reset-prices")), 200,
      );
      const invLine = r.quotation.lines.find((l) => l.source === "OTHER" && l.key === invId);
      expect(invLine, "INVENTORY Other line after Reset all").toBeTruthy();
      expect(invLine!.key).toBe(invId);
      expect(invLine!.source).toBe("OTHER");
      expect(invLine!.unitPrice).toBe("80.00"); // reset to Inventory max
      // FREE line is left untouched (no Inventory price to reset to)
      const freeLine = r.quotation.lines.find((l) => l.source === "OTHER" && l.key === freeId);
      expect(freeLine, "FREE Other line after Reset all").toBeTruthy();
      expect(freeLine!.source).toBe("OTHER");
      expect(freeLine!.key).toBe(freeId);
    } finally {
      await restoreMaterial();
      await restoreOther();
    }
  });

  test("AC8: Refresh drops Other lines when extra items cleared", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      await setOtherItems(as.admin, url, projectId, [{ kind: "FREE", name: "Setup fee", quantity: 1, unit: "pieces" }]);
      const q0 = await body<{ quotation: { lines: Array<{ source?: string }> } }>(await as.member.post(qUrl2(url, projectId)), 201);
      expect(q0.quotation.lines.some((l) => l.source === "OTHER")).toBe(true);
      // Clear extra items
      await setOtherItems(as.admin, url, projectId, []);
      // Refresh: Other lines should be gone
      const q1 = await body<{ quotation: { lines: Array<{ source?: string }> } }>(
        await as.member.post(qUrl2(url, projectId, "/refresh")), 200,
      );
      expect(q1.quotation.lines.some((l) => l.source === "OTHER")).toBe(false);
    } finally {
      await restore();
    }
  });

  test("AC9: PATCH lines price=0 on a null-ranged Other line is refused (400)", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const freeId = "88888888-8888-4888-8888-888888888888";
      await setOtherItems(as.admin, url, projectId, [{ id: freeId, kind: "FREE", name: "Miscellaneous", quantity: 1, unit: "pieces" }]);
      await as.member.post(qUrl2(url, projectId)); // create (FREE line is null-priced)
      // Try to set price=0 on the FREE Other line (null-ranged)
      const r = await as.member.patch(qUrl2(url, projectId, "/lines"), { data: { code: freeId, unitPrice: "0.00" } });
      expect(r.status(), await r.text()).toBe(400);
    } finally {
      await restore();
    }
  });

  test("S40-D9: unpriced INVENTORY Other code appears in calculation missingPrices (prices restored)", async ({ as, f, url }) => {
    test.setTimeout(240_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    // Price all material-list codes so the only unpriced entry comes from Other
    const { restore: restoreMaterial } = await priceItems(as.admin, url, codes, "AED");
    const item = await f.inventoryItem({ measurementUnit: "pieces" });
    const invData = await body<{ items: { id: string; code: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
    const otherItem = invData.items.find((i) => i.code === item.code);
    expect(otherItem, "other item in inventory").toBeTruthy();
    const priorPrices = otherItem!.prices.map(({ currency, price, minPrice, allowAbove }) => ({ currency, price, minPrice, allowAbove }));
    const restoreOther = async () => {
      const r = await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), { data: priorPrices });
      expect(r.status(), await r.text()).toBe(200);
    };
    try {
      // Remove AED price so this Other item is unpriced
      await as.admin.put(url(`/inventory/${otherItem!.id}/prices`), {
        data: priorPrices.filter((p) => p.currency !== "AED"),
      });
      await setOtherItems(as.admin, url, projectId, [{ kind: "INVENTORY", code: item.code, quantity: 1 }]);
      type Calc = { missingPrices: { currency: string; items: { code: string; name: string }[] } };
      const calc = await body<Calc>(await as.admin.get(url(`/projects/${projectId}/calculation`)), 200);
      expect(calc.missingPrices.items.map((i) => i.code)).toContain(item.code);
    } finally {
      await restoreMaterial();
      await restoreOther();
    }
  });

  test("AC6: PATCH .../quotation/lines with code = FREE line key sets the price; Reset returns null", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const freeId = "55555555-5555-4555-8555-555555555555";
      await setOtherItems(as.admin, url, projectId, [{ id: freeId, kind: "FREE", name: "Miscellaneous", quantity: 2, unit: "set" }]);
      await as.member.post(qUrl2(url, projectId)); // create
      // Set price by key
      const r1 = await body<{ quotation: { lines: Array<{ key?: string; source?: string; unitPrice: string | null; amount: string | null }> } }>(
        await as.member.patch(qUrl2(url, projectId, "/lines"), { data: { code: freeId, unitPrice: "100.00" } }),
        200,
      );
      const freeLine = r1.quotation.lines.find((l) => l.source === "OTHER" && l.key === freeId);
      expect(freeLine?.unitPrice).toBe("100.00");
      expect(freeLine?.amount).toBeTruthy();
      // Reset
      const r2 = await body<{ quotation: { lines: Array<{ key?: string; source?: string; unitPrice: string | null }> } }>(
        await as.member.patch(qUrl2(url, projectId, "/lines"), { data: { code: freeId, reset: true } }),
        200,
      );
      expect(r2.quotation.lines.find((l) => l.source === "OTHER" && l.key === freeId)?.unitPrice).toBeNull();
    } finally {
      await restore();
    }
  });
});

// ─── Other items on the quotation page: the row-level family (Stage 41 Batch 1, S41-1, L3, L4, L6, D2 to D6) ─────────

type OQ = Q;
type OtherRes = { quotation: OQ; extraItems: { id: string; kind: string; name?: string; code?: string; quantity: number; unit?: string }[] };
const otherUrl = (url: (p: string) => string, projectId: string, rowId = "") => url(`/projects/${projectId}/quotation/other-items${rowId ? `/${rowId}` : ""}`);
const summaryUrl = (url: (p: string) => string, projectId: string, rowId = "") => url(`/projects/${projectId}/extra-items${rowId ? `/${rowId}` : ""}`);
const otherLine = (q: OQ, rowId: string) => q.lines.find((l) => l.source === "OTHER" && l.key === rowId);
const FREE_BODY = (name: string, quantity = 1) => ({ kind: "FREE", name, quantity, unit: "pieces" });

/** A priced one-wall project with a quotation created by the admin; `restore` puts every price back. */
async function quotedWall(f: Parameters<typeof submittedWall>[0], as: Parameters<typeof submittedWall>[1], url: (p: string) => string) {
  const projectId = await submittedWall(f, as, url);
  const codes = await materialCodes(as.admin, url, projectId);
  const { restore } = await priceItems(as.admin, url, codes, "AED");
  try {
    const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
    return { projectId, q0, restore };
  } catch (err) {
    await restore();
    throw err;
  }
}

/** One Inventory item priced 50.00 (min 40.00, no upper limit off) in AED; `restore` puts its price list back. */
async function pricedOtherItem(f: Parameters<typeof submittedWall>[0], as: Parameters<typeof submittedWall>[1], url: (p: string) => string) {
  const item = await f.inventoryItem({ measurementUnit: "pieces" });
  const inv = await body<{ items: { id: string; code: string; prices: PriceRow[] }[] }>(await as.admin.get(url("/inventory")), 200);
  const row = inv.items.find((i) => i.code === item.code)!;
  const prior = row.prices.map(({ currency, price, minPrice, allowAbove }) => ({ currency, price, minPrice, allowAbove }));
  const put = await as.admin.put(url(`/inventory/${row.id}/prices`), {
    data: [...prior.filter((p) => p.currency !== "AED"), { currency: "AED", price: "50.00", minPrice: "40.00", allowAbove: false }],
  });
  expect(put.status(), await put.text()).toBe(200);
  const restore = async () => {
    const r = await as.admin.put(url(`/inventory/${row.id}/prices`), { data: prior });
    expect(r.status(), await r.text()).toBe(200);
  };
  return { code: item.code, restore };
}

test.describe("quotation Other items: row-level writes (Stage 41 Batch 1)", () => {
  test("L3, L4, L6, D6: a QUOTE-only user adds, edits and removes unpriced rows; a price needs APPLY_DISCOUNT; the Summary list follows at once", async ({ as, f, url, run, ledger }) => {
    test.setTimeout(300_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      expect(q0.totals.incomplete).toBe(false);
      const dist = as.distributor;

      // add without a price: 201, an unpriced line, totals Not priced (null), the three timestamps untouched
      const a = await body<OtherRes>(await dist.post(otherUrl(url, projectId), { data: FREE_BODY(`${run.prefix}Fee`, 2) }), 201);
      const row = a.extraItems[0];
      expect(a.extraItems).toHaveLength(1);
      const l1 = otherLine(a.quotation, row.id)!;
      expect(l1, "line keyed by the row id").toBeTruthy();
      expect([l1.unitPrice, l1.amount, l1.code, l1.sourceQuantity, l1.quantity]).toEqual([null, null, "", 2, 2]);
      expect(a.quotation.totals).toMatchObject({ incomplete: true, unpricedCount: 1, subtotal: null, grandTotal: null });
      expect([a.quotation.pricedAt, a.quotation.quantitiesAt, a.quotation.validUntil]).toEqual([q0.pricedAt, q0.quantitiesAt, q0.validUntil]);
      expect(a.quotation.itemsChanged).toBe(false);
      // the Summary list has the row at once (both sides in one write)
      const s1 = await body<{ extraItems: { id: string }[] }>(await dist.get(summaryUrl(url, projectId)), 200);
      expect(s1.extraItems.map((e) => e.id)).toEqual([row.id]);
      // the stored view agrees
      expect(otherLine(await quotation(await dist.get(qUrl(url, projectId))), row.id)).toMatchObject({ unitPrice: null });

      // a price without APPLY_DISCOUNT: 403 on POST and PATCH, nothing written
      const noPrice = await dist.post(otherUrl(url, projectId), { data: { ...FREE_BODY(`${run.prefix}Priced`), unitPrice: "10.00" } });
      expect(noPrice.status(), await noPrice.text()).toBe(403);
      const noPricePatch = await dist.patch(otherUrl(url, projectId, row.id), { data: { unitPrice: "10.00" } });
      expect(noPricePatch.status(), await noPricePatch.text()).toBe(403);
      expect((await body<{ extraItems: unknown[] }>(await dist.get(summaryUrl(url, projectId)), 200)).extraItems).toHaveLength(1);

      // an admin prices it with the edit; the typed price survives a later quantity edit by the QUOTE-only user (D3)
      const priced = await body<OtherRes>(await as.admin.patch(otherUrl(url, projectId, row.id), { data: { quantity: 2, unitPrice: "25.00" } }), 200);
      expect(otherLine(priced.quotation, row.id)).toMatchObject({ unitPrice: "25.00", amount: "50.00" });
      expect(priced.quotation.totals.incomplete).toBe(false);
      expect(priced.quotation.totals.subtotal).toBe(fixed(cents(q0.totals.subtotal!) + 5000));
      const bumped = await body<OtherRes>(await dist.patch(otherUrl(url, projectId, row.id), { data: { quantity: 3, name: `${run.prefix}Fee 2` } }), 200);
      expect(otherLine(bumped.quotation, row.id)).toMatchObject({ unitPrice: "25.00", amount: "75.00", sourceQuantity: 3, name: `${run.prefix}Fee 2` });
      expect(bumped.extraItems[0]).toMatchObject({ quantity: 3, name: `${run.prefix}Fee 2` });
      expect(bumped.quotation.itemsChanged).toBe(false); // D3: both sides changed together
      expect([bumped.quotation.pricedAt, bumped.quotation.quantitiesAt, bumped.quotation.validUntil]).toEqual([q0.pricedAt, q0.quantitiesAt, q0.validUntil]);

      // remove: row and line both go, totals return to the original
      const gone = await body<OtherRes>(await dist.delete(otherUrl(url, projectId, row.id)), 200);
      expect(gone.extraItems).toEqual([]);
      expect(otherLine(gone.quotation, row.id)).toBeUndefined();
      expect(gone.quotation.totals.subtotal).toBe(q0.totals.subtotal);
      expect(gone.quotation.lines).toHaveLength(q0.lines.length);
      expect((await dist.delete(otherUrl(url, projectId, row.id))).status()).toBe(409); // already gone: D2
    } finally {
      await restore();
    }
  });

  test("L6, D4, D5: an Inventory row is priced from ItemPrice in the quotation currency; range, duplicate and inactive refusals write nothing; not Draft-gated; expired allowed, ORDERED 409", async ({ as, f, url }) => {
    test.setTimeout(420_000);
    const { projectId, q0, restore } = await quotedWall(f, as, url);
    const other = await pricedOtherItem(f, as, url);
    try {
      const a = await body<OtherRes>(await as.admin.post(otherUrl(url, projectId), { data: { kind: "INVENTORY", code: other.code, quantity: 2 } }), 201);
      const row = a.extraItems.find((e) => e.code === other.code)!;
      expect(otherLine(a.quotation, row.id)).toMatchObject({ code: other.code, unitPrice: "50.00", defaultPrice: "50.00", minPrice: "40.00", amount: "100.00", sourceQuantity: 2, source: "OTHER" });
      expect(a.quotation.totals.subtotal).toBe(fixed(cents(q0.totals.subtotal!) + 10000));
      const snapshot = JSON.stringify((await quotation(await as.admin.get(qUrl(url, projectId)))).lines);

      // D4: the same code again; a price above the stored maximum; neither writes
      const dup = await as.admin.post(otherUrl(url, projectId), { data: { kind: "INVENTORY", code: other.code, quantity: 1 } });
      expect(dup.status(), await dup.text()).toBe(400);
      const above = await as.admin.patch(otherUrl(url, projectId, row.id), { data: { unitPrice: "60.00" } });
      expect(above.status(), await above.text()).toBe(400);
      const zero = await as.admin.post(otherUrl(url, projectId), { data: { ...FREE_BODY("rgr-zero"), unitPrice: "0.00" } });
      expect(zero.status(), await zero.text()).toBe(400);
      expect(JSON.stringify((await quotation(await as.admin.get(qUrl(url, projectId)))).lines)).toBe(snapshot);
      expect((await body<{ extraItems: unknown[] }>(await as.admin.get(summaryUrl(url, projectId)), 200)).extraItems).toHaveLength(1);

      // a price in range is an edit; a quantity edit keeps it
      const edited = await body<OtherRes>(await as.admin.patch(otherUrl(url, projectId, row.id), { data: { unitPrice: "45.00" } }), 200);
      expect(otherLine(edited.quotation, row.id)).toMatchObject({ unitPrice: "45.00", amount: "90.00" });
      expect(edited.quotation.anyLineEdited).toBe(true);
      const more = await body<OtherRes>(await as.admin.patch(otherUrl(url, projectId, row.id), { data: { quantity: 3 } }), 200);
      expect(otherLine(more.quotation, row.id)).toMatchObject({ unitPrice: "45.00", amount: "135.00", defaultPrice: "50.00" });
      // an Inventory row takes a quantity only
      expect((await as.admin.patch(otherUrl(url, projectId, row.id), { data: { name: "x" } })).status()).toBe(400);

      // not Draft-gated (L3): a SUBMITTED project still takes a quotation write, the Summary does not
      await rgrSetProjectStatus(projectId, "SUBMITTED");
      try {
        const notDraft = await body<OtherRes>(await as.admin.post(otherUrl(url, projectId), { data: FREE_BODY("rgr-nd") }), 201);
        const ndRow = notDraft.extraItems.find((e) => e.name === "rgr-nd")!;
        const sum = await as.admin.post(summaryUrl(url, projectId), { data: FREE_BODY("rgr-nd-summary") });
        expect(sum.status(), await sum.text()).toBe(409);
        expect(((await sum.json()) as { code?: string }).code).toBe("NOT_DRAFT");
        const list = await body<{ items: { code: string }[] }>(await as.admin.get(`${summaryUrl(url, projectId)}/options`), 200); // QUOTE holder reads the picker on a non-Draft project
        expect(list.items.length).toBeGreaterThan(0);
        await body(await as.admin.delete(otherUrl(url, projectId, ndRow.id)), 200);
      } finally {
        await rgrSetProjectStatus(projectId, "DRAFT");
      }

      // D5: expired is still editable (the derived status comes back), ORDERED is refused 409 on every verb
      await rgrSetQuotationState(projectId, { validUntil: new Date(Date.now() - 2 * DAY).toISOString() });
      const exp = await body<OtherRes>(await as.admin.post(otherUrl(url, projectId), { data: FREE_BODY("rgr-exp") }), 201);
      expect(exp.quotation.status).toBe("EXPIRED");
      const expRow = exp.extraItems.find((e) => e.name === "rgr-exp")!;
      try {
        await rgrSetQuotationState(projectId, { status: "ORDERED" });
        const before = JSON.stringify((await body<{ extraItems: unknown[] }>(await as.admin.get(summaryUrl(url, projectId)), 200)).extraItems);
        for (const [what, r] of [
          ["POST", await as.admin.post(otherUrl(url, projectId), { data: FREE_BODY("rgr-ord") })],
          ["PATCH", await as.admin.patch(otherUrl(url, projectId, expRow.id), { data: { quantity: 9 } })],
          ["DELETE", await as.admin.delete(otherUrl(url, projectId, expRow.id))],
        ] as const) {
          expect(r.status(), `${what}: ${await r.text()}`).toBe(409);
          expect(((await r.json()) as { code?: string }).code, what).toBe("QUOTATION_ORDERED");
        }
        expect(JSON.stringify((await body<{ extraItems: unknown[] }>(await as.admin.get(summaryUrl(url, projectId)), 200)).extraItems)).toBe(before);
      } finally {
        await rgrSetQuotationState(projectId, { status: "DRAFT" });
      }
    } finally {
      await other.restore();
      await restore();
    }
  });

  test("no quotation is 404 NO_QUOTATION and writes nothing; a deactivated Inventory code is refused on add", async ({ as, f, url }) => {
    test.setTimeout(180_000);
    const projectId = await submittedWall(f, as, url);
    const r = await as.admin.post(otherUrl(url, projectId), { data: FREE_BODY("rgr-nq") });
    expect(await body(r, 404)).toMatchObject({ code: "NO_QUOTATION" });
    expect((await body<{ extraItems: unknown[] }>(await as.admin.get(summaryUrl(url, projectId)), 200)).extraItems).toHaveLength(0);
    expect((await as.admin.patch(otherUrl(url, projectId, GHOST), { data: { quantity: 1 } })).status()).toBe(404);
    expect((await as.admin.delete(otherUrl(url, projectId, GHOST))).status()).toBe(404);
  });

  test("S41-3, D2, D3: items changed is a content comparison; Summary changes raise it, a quotation edit of the same row does not, Refresh clears it, a row the Summary removed is 409", async ({ as, f, url }) => {
    test.setTimeout(420_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const sUrl = summaryUrl(url, projectId);
      const A = (await body<{ extraItems: { id: string }[] }>(await as.admin.post(sUrl, { data: FREE_BODY("rgr-A", 1) }), 201)).extraItems[0].id;
      const B = (await body<{ extraItems: { id: string }[] }>(await as.admin.post(sUrl, { data: FREE_BODY("rgr-B", 1) }), 201)).extraItems[1].id;
      const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      expect(otherLine(q0 as OQ, A)).toMatchObject({ sourceQuantity: 1 });
      const flag = async () => ((await quotation(await as.admin.get(qUrl(url, projectId)))) as OQ).itemsChanged;
      expect(await flag()).toBe(false);

      // a Summary add raises it and never touches the quotation (L2); Refresh pulls it in and clears it
      const C = (await body<{ extraItems: { id: string }[] }>(await as.admin.post(sUrl, { data: FREE_BODY("rgr-C", 1) }), 201)).extraItems[2].id;
      expect(await flag()).toBe(true);
      expect(otherLine((await quotation(await as.admin.get(qUrl(url, projectId)))) as OQ, C)).toBeUndefined();
      expect(((await quotation(await as.admin.post(qUrl(url, projectId, "/refresh")))) as OQ).itemsChanged).toBe(false);
      expect(otherLine((await quotation(await as.admin.get(qUrl(url, projectId)))) as OQ, C)).toMatchObject({ sourceQuantity: 1 });

      // a Summary edit raises it; the quotation-page edit of the SAME row writes both sides: false again (D3)
      await body(await as.admin.patch(`${sUrl}/${A}`, { data: { quantity: 5 } }), 200);
      expect(await flag()).toBe(true);
      const sameRow = await body<OtherRes>(await as.admin.patch(otherUrl(url, projectId, A), { data: { quantity: 7 } }), 200);
      expect(sameRow.quotation.itemsChanged).toBe(false);
      expect(sameRow.extraItems.find((e) => e.id === A)!.quantity).toBe(7);

      // a Summary change to row A plus a quotation change to row B stays changed
      await body(await as.admin.patch(`${sUrl}/${A}`, { data: { quantity: 8 } }), 200);
      const other = await body<OtherRes>(await as.admin.patch(otherUrl(url, projectId, B), { data: { quantity: 4 } }), 200);
      expect(other.quotation.itemsChanged).toBe(true);
      expect(((await quotation(await as.admin.post(qUrl(url, projectId, "/refresh")))) as OQ).itemsChanged).toBe(false);

      // a Summary removal makes it changed; the quotation page then gets 409 for that row and never recreates it (D2)
      await body(await as.admin.delete(`${sUrl}/${B}`), 200);
      expect(await flag()).toBe(true);
      const edit = await as.admin.patch(otherUrl(url, projectId, B), { data: { quantity: 2 } });
      expect(await body(edit, 409)).toMatchObject({ code: "ROW_REMOVED", error: "This item was removed on the Summary. Refresh the quotation." });
      const del = await as.admin.delete(otherUrl(url, projectId, B));
      expect(await body(del, 409)).toMatchObject({ code: "ROW_REMOVED" });
      const list = await body<{ extraItems: { id: string }[] }>(await as.admin.get(sUrl), 200);
      expect(list.extraItems.map((e) => e.id)).not.toContain(B);
      const refreshed = (await quotation(await as.admin.post(qUrl(url, projectId, "/refresh")))) as OQ;
      expect(refreshed.itemsChanged).toBe(false);
      expect(otherLine(refreshed, B)).toBeUndefined();
    } finally {
      await restore();
    }
  });

  test("S38-7: removing a priced Other row that lowers the subtotal below a stored fixed discount shows the capped total and keeps the typed discount", async ({ as, f, url }) => {
    test.setTimeout(300_000);
    const { projectId, q0, restore } = await quotedWall(f, as, url);
    try {
      const added = await body<OtherRes>(await as.admin.post(otherUrl(url, projectId), { data: { ...FREE_BODY("rgr-cap"), unitPrice: "100.00" } }), 201);
      const rowId = added.extraItems[0].id;
      const subtotal = cents(added.quotation.totals.subtotal!);
      expect(subtotal).toBe(cents(q0.totals.subtotal!) + 10000);
      const typed = await quotation(await as.admin.patch(qUrl(url, projectId), { data: { discountType: "FIXED", discount: fixed(subtotal) } }));
      expect(typed.totals.grandTotal).toBe("0.00");
      const after = await body<OtherRes>(await as.admin.delete(otherUrl(url, projectId, rowId)), 200);
      expect(after.quotation.totals.subtotal).toBe(q0.totals.subtotal);
      expect(after.quotation.totals.discountAmount).toBe(q0.totals.subtotal); // capped at the new subtotal
      expect(after.quotation.totals.grandTotal).toBe("0.00");
      expect(after.quotation.discount).toBe(fixed(subtotal)); // the typed input is kept
    } finally {
      await restore();
    }
  });
});

// ─── negative matrix: 401, every 403 derived from the permission table, cross-tenant, 404s, 400s ─────────

const QPATH = (id: string, tail = "") => `/projects/${id}/quotation${tail}`;
const foreignQ = (tail = "") => async (c: Parameters<typeof foreignProjectId>[0]) => QPATH(await foreignProjectId(c), tail);
const noJson = { malformedJson: false } as const;

registerNegatives([
  {
    key: "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation", method: "GET", permission: "QUOTE",
    path: () => QPATH(GHOST), unknownId: () => QPATH(GHOST), foreignId: foreignQ(),
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation", method: "POST", permission: "QUOTE", ...noJson,
    path: () => QPATH(GHOST), unknownId: () => QPATH(GHOST), foreignId: foreignQ(),
  },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation", method: "PATCH", permission: "APPLY_DISCOUNT",
    path: () => QPATH(GHOST), body: () => ({ extraCharges: [{ label: "Transport", amount: "1.00" }, { label: "Installation", amount: "0.00" }] }), unknownId: () => QPATH(GHOST), foreignId: foreignQ(),
    invalid: [
      { name: "{} (nothing to update)", body: {}, status: 400 },
      { name: "an array body", body: [], status: 400 },
      { name: "unknown field", body: { foo: 1 }, status: 400 },
      { name: "old 'transport' key rejected (Q-D41)", body: { transport: "1.00" }, status: 400 },
      { name: "old 'otherCharges' key rejected (Q-D41)", body: { otherCharges: "1.005" }, status: 400 },
      { name: "extraCharges row with negative amount", body: { extraCharges: [{ label: "T", amount: "-1.00" }, { label: "I", amount: "0.00" }] }, status: 400 },
      { name: "taxPercent above 100", body: { taxPercent: 100.01 }, status: 400 },
      { name: "discountType AMOUNT", body: { discountType: "AMOUNT" }, status: 400 },
      { name: "non-numeric discount", body: { discount: "x" }, status: 400 },
    ],
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/refresh", method: "POST", permission: "QUOTE", ...noJson,
    path: () => QPATH(GHOST, "/refresh"), unknownId: () => QPATH(GHOST, "/refresh"), foreignId: foreignQ("/refresh"),
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/reset-prices", method: "POST", permission: "QUOTE", ...noJson,
    path: () => QPATH(GHOST, "/reset-prices"), unknownId: () => QPATH(GHOST, "/reset-prices"), foreignId: foreignQ("/reset-prices"),
  },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/lines", method: "PATCH", permission: "APPLY_DISCOUNT",
    path: () => QPATH(GHOST, "/lines"), body: () => ({ code: "X", reset: true }), unknownId: () => QPATH(GHOST, "/lines"), foreignId: foreignQ("/lines"),
    invalid: [
      { name: "{} (no code)", body: {}, status: 400 },
      { name: "an array body", body: [], status: 400 },
      { name: "code without unitPrice or reset", body: { code: "X" }, status: 400 },
      { name: "unitPrice and reset together", body: { code: "X", unitPrice: "1.00", reset: true }, status: 400 },
      { name: "reset false", body: { code: "X", reset: false }, status: 400 },
      { name: "negative unitPrice", body: { code: "X", unitPrice: -1 }, status: 400 },
      { name: "3 dp unitPrice", body: { code: "X", unitPrice: "1.005" }, status: 400 },
      { name: "unknown field", body: { code: "X", unitPrice: "1.00", foo: 1 }, status: 400 },
    ],
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items", method: "POST", permission: "QUOTE",
    path: () => QPATH(GHOST, "/other-items"), body: (c) => FREE_BODY(`${c.run.prefix}neg`),
    unknownId: () => QPATH(GHOST, "/other-items"), foreignId: foreignQ("/other-items"),
    invalid: [
      { name: "price key on the row", body: (c: Ctx) => ({ ...FREE_BODY(`${c.run.prefix}neg`), price: "1.00" }), status: 400 },
      { name: "unknown kind", body: { kind: "CUSTOM", name: "x", quantity: 1 }, status: 400 },
      { name: "FREE missing name", body: { kind: "FREE", quantity: 1, unit: "pieces" }, status: 400 },
      { name: "FREE unknown unit", body: (c: Ctx) => ({ ...FREE_BODY(`${c.run.prefix}neg`), unit: "lightyears" }), status: 400 },
      { name: "zero quantity", body: (c: Ctx) => ({ ...FREE_BODY(`${c.run.prefix}neg`), quantity: 0 }), status: 400 },
      { name: "4 decimals", body: (c: Ctx) => ({ ...FREE_BODY(`${c.run.prefix}neg`), quantity: 1.0001 }), status: 400 },
      { name: "INVENTORY missing code", body: { kind: "INVENTORY", quantity: 1 }, status: 400 },
      { name: "non-UUID id", body: (c: Ctx) => ({ ...FREE_BODY(`${c.run.prefix}neg`), id: "nope" }), status: 400 },
      { name: "negative unitPrice", body: (c: Ctx) => ({ ...FREE_BODY(`${c.run.prefix}neg`), unitPrice: -1 }), status: 400 },
      { name: "3 dp unitPrice", body: (c: Ctx) => ({ ...FREE_BODY(`${c.run.prefix}neg`), unitPrice: "1.005" }), status: 400 },
      { name: "an array body", body: [], status: 400 },
    ],
  },
  {
    key: "PATCH /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId]", method: "PATCH", permission: "QUOTE",
    path: () => QPATH(GHOST, `/other-items/${GHOST}`), body: () => ({ quantity: 2 }),
    unknownId: () => QPATH(GHOST, `/other-items/${GHOST}`), foreignId: foreignQ(`/other-items/${GHOST}`),
    invalid: [
      { name: "{} (nothing to change)", body: {}, status: 400 },
      { name: "an array body", body: [], status: 400 },
      { name: "unknown field (code is never editable)", body: { code: "X" }, status: 400 },
      { name: "price key", body: { price: "1.00" }, status: 400 },
      { name: "zero quantity", body: { quantity: 0 }, status: 400 },
      { name: "empty name", body: { name: "" }, status: 400 },
      { name: "unknown unit", body: { unit: "lightyears" }, status: 400 },
      { name: "negative unitPrice", body: { unitPrice: -1 }, status: 400 },
      { name: "3 dp unitPrice", body: { unitPrice: "1.005" }, status: 400 },
    ],
  },
  {
    key: "DELETE /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/other-items/[rowId]", method: "DELETE", permission: "QUOTE",
    path: () => QPATH(GHOST, `/other-items/${GHOST}`), unknownId: () => QPATH(GHOST, `/other-items/${GHOST}`), foreignId: foreignQ(`/other-items/${GHOST}`),
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots", method: "POST", permission: "QUOTE", ...noJson,
    path: () => QPATH(GHOST, "/snapshots"), unknownId: () => QPATH(GHOST, "/snapshots"), foreignId: foreignQ("/snapshots"),
  },
  {
    key: "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots", method: "GET", permission: "QUOTE",
    path: () => QPATH(GHOST, "/snapshots"), unknownId: () => QPATH(GHOST, "/snapshots"), foreignId: foreignQ("/snapshots"),
  },
  {
    key: "GET /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/snapshots/[revision]", method: "GET", permission: "QUOTE",
    path: () => QPATH(GHOST, "/snapshots/1"), unknownId: () => QPATH(GHOST, "/snapshots/1"), foreignId: foreignQ("/snapshots/1"),
  },
  {
    key: "POST /api/v1/orgs/[orgSlug]/projects/[projectId]/quotation/renew", method: "POST", permission: "EXTEND_QUOTE", ...noJson,
    path: () => QPATH(GHOST, "/renew"), unknownId: () => QPATH(GHOST, "/renew"), foreignId: foreignQ("/renew"),
  },
]);

// ─── Quotation page (Stage 38 Batch 4, UI AC1 to AC5, mockup B rev 3) ────────────────────────────────────
// These live in THIS file because they write Test Org item prices (ONE-WORKER RULE above). Every price change is
// put back by `restore` in `finally`.

/** "1234.5" to "1,234.50": how the page prints a 2 dp amount (test values are small, float-safe). */
const fmt = (v: string) => Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

test.describe("quotation page (UI)", () => {
  test("UI AC1, AC1c, AC2, AC3: admin creates it, sections by slot with no range text, totals change after Save only, discount cap, read-only first", async ({ browser, run, f, as, url }) => {
    test.setTimeout(360_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const o = await openAs(browser, run, "admin");
      try {
        const page = o.page;
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        // AC1: no quotation and a submitted design: Create is enabled; step 5 is open.
        const create = page.getByRole("button", { name: "Create quotation" });
        await expect(create).toBeEnabled();
        await expect.poll(() => isHydrated(create)).toBe(true);
        expect((await pillState(o)).Quotation).toBe("open");
        const [created] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "POST" && /\/quotation$/.test(r.url())),
          create.click(),
        ]);
        expect(created.status(), await created.text()).toBe(201);
        const q = (JSON.parse(await created.text()) as { quotation: Q }).quotation;
        const main = page.getByRole("main");
        await expect(main.getByTestId("quotation-number")).toHaveText(q.number);
        await expect(main.getByTestId("quotation-status")).toHaveText("Draft");

        // AC2: one row per stored line, sections grouped by slot (data-driven), no range text on any row (Q-D34).
        const rows = page.getByTestId("quotation-line");
        await expect(rows).toHaveCount(q.lines.length);
        const slots = [...new Set(q.lines.map((l) => (Array.isArray(l.slot) ? "shared" : l.slot)))].sort();
        const shown = await page.getByTestId("quotation-section").evaluateAll((els) => els.map((e) => e.getAttribute("data-slot") ?? ""));
        expect([...shown].sort()).toEqual(slots);
        const ledger = (await page.getByTestId("quotation-section").allInnerTexts()).join("\n");
        expect(ledger).not.toMatch(/No upper limit|and up|Range/);
        for (const l of q.lines) {
          const row = page.locator(`[data-testid="quotation-line"][data-code="${l.code}"]`);
          await expect(row).toContainText(fmt(l.unitPrice));
          await expect(row).toContainText(`AED/`);
          await expect(row).toContainText(fmt(l.amount));
        }
        // KPI tiles, Grand total on top and in the totals panel, from one response.
        const tile = main.getByTestId("quotation-grand-total-tile");
        await expect(tile).toContainText(fmt(q.totals.grandTotal!));
        await expect(page.getByTestId("totals-grand")).toHaveText(fmt(q.totals.grandTotal!));

        // AC3 + AC1c: read-only first; Edit opens the fields; nothing changes while typing, only after Save.
        const totals = main.getByTestId("quotation-totals");
        await expect(totals.getByLabel("Transport")).toHaveCount(0);
        await totals.getByRole("button", { name: "Edit", exact: true }).click();
        await totals.getByLabel("Transport").fill("1,000.00");
        await expect(tile).toContainText(fmt(q.totals.grandTotal!)); // typing changed nothing
        const [patched] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "PATCH" && /\/quotation$/.test(r.url())),
          totals.getByRole("button", { name: "Save", exact: true }).click(),
        ]);
        expect(patched.status(), await patched.text()).toBe(200);
        const q2 = (JSON.parse(await patched.text()) as { quotation: Q }).quotation;
        expect(q2.extraCharges[0]).toMatchObject({ label: "Transport", amount: "1000.00" });
        expect(q2.totals.grandTotal).not.toBe(q.totals.grandTotal);
        await expect(tile).toContainText(fmt(q2.totals.grandTotal!));
        await expect(page.getByTestId("totals-subtotal")).toHaveText(fmt(q2.totals.subtotal!));
        await expect(page.getByTestId("totals-grand")).toHaveText(fmt(q2.totals.grandTotal!));
        await expect(totals.getByLabel("Transport")).toHaveCount(0); // back to read-only

        // Q-D33: a typed fixed discount above the subtotal is refused in the form, Save disabled, nothing sent.
        await totals.getByRole("button", { name: "Edit", exact: true }).click();
        await totals.getByRole("group", { name: "Discount type" }).getByRole("button", { name: "AED" }).click();
        await totals.getByLabel("Discount", { exact: true }).fill("99,999,999.00");
        await expect(page.getByTestId("discount-cap-error")).toContainText(`Enter at most ${fmt(q2.totals.subtotal!)} (the subtotal).`);
        await expect(totals.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
        await totals.getByRole("button", { name: "Cancel", exact: true }).click();
        expect((await quotation(await as.admin.get(qUrl(url, projectId)))).discount).toBe("0.00");

        expect(await settledProblems(o)).toEqual([]);
      } finally {
        await o.ctx.close();
      }
    } finally {
      await restore();
    }
  });

  test("UI AC4 (38c), M-1: row popover edit shows the range only there, the Edited tag and per-line Reset, a distributor sees none of it, Prepared by is the quoting user's name", async ({ browser, run, f, as, url, ledger }) => {
    test.setTimeout(600_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      // The ADMIN quotes the distributor's project: "Prepared by" must be the admin, not the project creator (M-1).
      const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      const me = await body<{ name: string; username: string }>(await as.admin.get(url("/me")), 200);
      const adminName = me.name.trim() !== "" ? me.name : me.username;
      expect(q0.createdByName).toBe(adminName);
      const capped = q0.lines.find((l) => l.code === codes[1])!; // 110.00, min 90.00, capped at the stored default
      const rowOf = (page: { locator: import("@playwright/test").Page["locator"] }, code: string) => page.locator(`[data-testid="quotation-line"][data-code="${code}"]`);

      const o = await openAs(browser, run, "admin");
      try {
        const page = o.page;
        // scoped to <main>: a streamed hidden copy of the page can still be in the DOM right after goto (also on test.easeetool.com)
        const main = page.getByRole("main");
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        await expect(main.getByTestId("quotation-number")).toHaveText(q0.number);
        await expect(main.getByTestId("quotation-prepared-by")).toContainText(adminName);

        const row = rowOf(main, capped.code);
        // read-only first: a pencil per row, no Edited tag, no Reset icon, no popover, and no range on the row (Q-D34)
        await expect(main.getByTestId("quotation-line-edit")).toHaveCount(q0.lines.length);
        await expect(main.getByTestId("quotation-line-edited")).toHaveCount(0);
        await expect(main.getByTestId("quotation-line-reset")).toHaveCount(0);
        await expect(main.getByTestId("quotation-line-popover")).toHaveCount(0);
        await expect(row).not.toContainText(/Range|and up|No upper limit/);

        const pencil = row.getByTestId("quotation-line-edit");
        await expect.poll(() => isHydrated(pencil)).toBe(true);
        await pencil.click();
        const pop = main.getByTestId("quotation-line-popover");
        await expect(pop).toBeVisible();
        await expect(pop).toContainText(capped.code);
        await expect(pop.getByTestId("quotation-line-range")).toHaveText("Range 90 to 110");
        const input = pop.getByTestId("quotation-line-input");
        const save = pop.getByTestId("quotation-line-save");

        // out of range: the error names the range, Save is disabled, nothing is sent
        await input.fill("89");
        await expect(pop.getByTestId("quotation-line-error")).toHaveText("Enter a price from 90 to 110.");
        await expect(save).toBeDisabled();
        await input.fill("abc");
        await expect(pop.getByTestId("quotation-line-error")).toHaveText("Enter an amount with up to 2 decimal places.");
        await expect(save).toBeDisabled();

        // a valid price: one PATCH .../lines for this line, totals follow, the Edited tag and Reset icon appear
        await input.fill("95.50");
        await expect(save).toBeEnabled();
        const [res] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/quotation/lines")),
          save.click(),
        ]);
        expect(res.status(), await res.text()).toBe(200);
        expect(JSON.parse(res.request().postData() ?? "{}")).toEqual({ code: capped.code, unitPrice: "95.50" });
        const q1 = (JSON.parse(await res.text()) as { quotation: Q }).quotation;
        await expect(pop).toHaveCount(0);
        await expect(row.getByTestId("quotation-line-edited")).toHaveText("Edited");
        await expect(row).toContainText(fmt("95.50"));
        await expect(row).toContainText(fmt(q1.lines.find((l) => l.code === capped.code)!.amount!));
        await expect(main.getByTestId("totals-grand")).toHaveText(fmt(q1.totals.grandTotal!));
        await expect(main.getByTestId("quotation-line-edited")).toHaveCount(1);
        await expect(row).not.toContainText(/Range|and up|No upper limit/);

        // M-2: a FAILED row-icon Reset (popover closed) shows its error in the page strip; the line stays edited
        await page.route("**/quotation/lines", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Stubbed failure" }) }));
        await row.getByTestId("quotation-line-reset").click();
        await expect(main.getByTestId("quotation-error")).toBeVisible();
        await expect(row.getByTestId("quotation-line-edited")).toHaveText("Edited");
        await page.unroute("**/quotation/lines");

        // the row's Reset icon puts one line back to its stored default
        const [reset] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/quotation/lines")),
          row.getByTestId("quotation-line-reset").click(),
        ]);
        expect(reset.status(), await reset.text()).toBe(200);
        expect(JSON.parse(reset.request().postData() ?? "{}")).toEqual({ code: capped.code, reset: true });
        await expect(main.getByTestId("quotation-line-edited")).toHaveCount(0);
        await expect(main.getByTestId("quotation-line-reset")).toHaveCount(0);
        await expect(row).toContainText(fmt(capped.defaultPrice!));
        await expect(main.getByTestId("totals-grand")).toHaveText(fmt(q0.totals.grandTotal!));

        // Cancel closes without writing
        await pencil.click();
        await expect(main.getByTestId("quotation-line-popover")).toBeVisible();
        await main.getByTestId("quotation-line-cancel").click();
        await expect(main.getByTestId("quotation-line-popover")).toHaveCount(0);
        expect((await quotation(await as.admin.get(qUrl(url, projectId)))).anyLineEdited).toBe(false);
        // the only problems allowed are the two the M-2 stubbed 500 itself produces (the collector rightly flags a 5xx)
        const stubbed = (p: string) => (p.startsWith("HTTP 500 ") && p.endsWith("/quotation/lines")) || p === "console.error: Failed to load resource: the server responded with a status of 500 (Internal Server Error)";
        const problems = await settledProblems(o);
        expect(problems.filter(stubbed)).toHaveLength(2);
        expect(problems.filter((p) => !stubbed(p))).toEqual([]);
      } finally {
        await o.ctx.close();
      }

      // A distributor (external): the same quotation with an edited line shows no pencil, no Edited tag, no Reset icon
      expect((await quotation(await as.admin.patch(qUrl(url, projectId, "/lines"), { data: { code: capped.code, unitPrice: "95.50" } }))).anyLineEdited).toBe(true);
      const dist = await openAs(browser, run, "distributor");
      try {
        const page = dist.page;
        // scoped to <main>: right after goto the streamed (hidden) copy of the page can still be in the DOM on the alias
        const main = page.getByRole("main");
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        await expect(main.getByTestId("quotation-number")).toHaveText(q0.number);
        await expect(main.getByTestId("quotation-prepared-by")).toContainText(adminName);
        const row = rowOf(main, capped.code);
        await expect(row).toContainText(fmt("95.50"));
        await expect(main.getByTestId("quotation-line-edit")).toHaveCount(0);
        await expect(main.getByTestId("quotation-line-edited")).toHaveCount(0);
        await expect(main.getByTestId("quotation-line-reset")).toHaveCount(0);
        await expect(main.getByTestId("quotation-line-popover")).toHaveCount(0);
        await expect(main.getByTestId("quotation-section").first()).not.toContainText(/Range|and up|No upper limit/);
        expect(await settledProblems(dist)).toEqual([]);
      } finally {
        await dist.ctx.close();
      }
    } finally {
      await restore();
    }
  });

  test("UI AC4, AC5: Refresh, Reset all prices and Renew are confirm-gated; Export PDF carries the number, Rate (AED), every code and the grand total, no minimum, footer only", async ({ browser, run, f, as, url }) => {
    test.setTimeout(360_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      const o = await openAs(browser, run, "admin");
      try {
        const page = o.page;
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        await expect(page.getByRole("main").getByTestId("quotation-number")).toHaveText(q0.number);
        const dialog = page.getByRole("dialog");
        const confirm = async (open: string, title: string, confirmName: string, tail: string, toast: RegExp) => {
          const btn = page.getByRole("button", { name: open, exact: true }).first();
          await expect.poll(() => isHydrated(btn)).toBe(true);
          await btn.click();
          await expect(dialog.getByRole("heading", { name: title })).toBeVisible();
          // Cancel sends nothing and closes it
          await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
          await expect(dialog).toHaveCount(0);
          await btn.click();
          const [res] = await Promise.all([
            page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(tail)),
            dialog.getByRole("button", { name: confirmName, exact: true }).click(),
          ]);
          expect(res.status(), await res.text()).toBe(200);
          await expect(page.getByRole("status").filter({ hasText: toast })).toBeVisible();
          await expect(dialog).toHaveCount(0);
        };
        await confirm("Refresh", "Refresh quotation?", "Refresh", "/quotation/refresh", /Quotation refreshed/);
        await confirm("Reset all prices", "Reset all prices?", "Reset all prices", "/quotation/reset-prices", /All prices reset/);
        await confirm("Renew", "Renew quotation?", "Renew", "/quotation/renew", /Quotation renewed\. Valid until /);

        // AC5: Export PDF
        const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export PDF" }).click()]);
        expect(download.suggestedFilename()).toBe(`quotation-${q0.number}.pdf`);
        const bytes = fs.readFileSync((await download.path())!);
        expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
        const text = bytes.toString("latin1");
        expect(text.includes("FlateDecode"), "uncompressed PDF").toBe(false);
        const q1 = await quotation(await as.admin.get(qUrl(url, projectId)));
        const missing = [
          q1.number, "Rate \\(AED\\)", `AED ${fmt(q1.totals.grandTotal!)}`,
          ...q1.lines.map((l) => l.code).filter((c) => !text.includes(c)),
        ].filter((t) => !text.includes(t));
        expect(missing, "tokens missing from the PDF").toEqual([]);
        const printed = new Set(q1.lines.flatMap((l) => [fmt(l.unitPrice), fmt(l.amount)]));
        for (const l of q1.lines) {
          const min = fmt(l.minPrice!);
          if (!printed.has(min)) expect(text.includes(`(${min})`), `minimum ${min} of ${l.code} must not be printed`).toBe(false);
        }
        expect(text).toMatch(/\(Page 1 of \d+\) Tj/);
        expect(/terms|conditions/i.test(text)).toBe(false);
        expect(await settledProblems(o)).toEqual([]);
      } finally {
        await o.ctx.close();
      }
    } finally {
      await restore();
    }
  });

  test("UI AC1b, AC3, AC4, AC4b: missing prices popup is viewer specific; a distributor is read-only; step 5 stays open after Reset project; Refresh in the new currency is open to QUOTE", async ({ browser, run, f, as, url, ledger }) => {
    test.setTimeout(480_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const gaps = await priceItems(as.admin, url, codes, "AED", [codes[0]]); // every code but the first
    const restores: Array<() => Promise<void>> = [gaps.restore];
    try {
      // ── Q-D49: missing-prices popup removed; create now succeeds with a null-priced line. ──
      // The popup behavior was replaced by the Summary notice (AC3b) and the dedicated AC4 API test.
      // No browser click here — the quotation must not exist yet for the "Create" section below.

      // ── M-3: an architect (no QUOTE) sees the no-access state, no Create ──
      const arch = await openAs(browser, run, "architect");
      try {
        await arch.page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        const archMain = arch.page.getByRole("main");
        await expect(archMain.getByTestId("quotation-no-access")).toContainText("You don't have access to quotations");
        await expect(archMain.getByRole("button", { name: "Create quotation" })).toHaveCount(0);
      } finally {
        await arch.ctx.close();
      }

      // ── price the gap, the distributor creates it, read-only for an external user ──
      const gap = await priceItems(as.admin, url, [codes[0]], "AED");
      restores.push(gap.restore);
      const dist = await openAs(browser, run, "distributor");
      try {
        const page = dist.page;
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        const create = page.getByRole("button", { name: "Create quotation" });
        await expect.poll(() => isHydrated(create)).toBe(true);
        const [res] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "POST" && /\/quotation$/.test(r.url())),
          create.click(),
        ]);
        expect(res.status(), await res.text()).toBe(201);
        const q = (JSON.parse(await res.text()) as { quotation: Q }).quotation;
        const main = page.getByRole("main");
        await expect(main.getByTestId("quotation-number")).toHaveText(q.number);
        // AC3: no Edit on the totals, no Renew; Reset all prices stays (no edited line, Q-D33); no range keys in the payload
        await expect(page.getByTestId("quotation-totals").getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Renew", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Reset all prices", exact: true })).toBeVisible();
        await expect(page.getByTestId("quotation-banner-currency")).toHaveCount(0);

        // ── AC4b: the project moves to USD; a distributor (QUOTE only) gets an enabled "Refresh in USD" ──
        const cur = await as.admin.patch(url(`/projects/${projectId}`), { data: { currency: "USD" } });
        expect(cur.status(), await cur.text()).toBe(200);
        const usd = await priceItems(as.admin, url, codes, "USD");
        restores.push(usd.restore);
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        const banner = main.getByTestId("quotation-banner-currency");
        await expect(banner).toContainText("The project currency is now USD. This quotation is in AED.");
        const refreshIn = banner.getByRole("button", { name: "Refresh in USD" });
        await expect(refreshIn).toBeEnabled();
        await expect.poll(() => isHydrated(refreshIn)).toBe(true);
        await refreshIn.click();
        const dlg = page.getByRole("dialog");
        await expect(dlg.getByRole("heading", { name: "Refresh in USD?" })).toBeVisible();
        await expect(dlg).toContainText("edited line prices will be replaced");
        const [res2] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/refresh")),
          dlg.getByRole("button", { name: "Refresh in USD", exact: true }).click(),
        ]);
        expect(res2.status(), await res2.text()).toBe(200);
        const q3 = (JSON.parse(await res2.text()) as { quotation: Q }).quotation;
        expect(q3).toMatchObject({ currency: "USD", currencyDiffers: false });
        await expect(page.getByTestId("quotation-banner-currency")).toHaveCount(0);
        for (const l of q3.lines) {
          await expect(page.locator(`[data-testid="quotation-line"][data-code="${l.code}"]`)).toContainText(`USD/`);
        }

        // ── AC1b: Reset project deletes the calculation and clears designSubmittedAt; the quotation survives ──
        const reset = await as.admin.post(url(`/projects/${projectId}/reset`));
        expect(reset.status(), await reset.text()).toBe(200);
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        await expect(main.getByTestId("quotation-number")).toHaveText(q.number);
        expect(await pillState(dist)).toMatchObject({ Summary: "locked", Quotation: "open" });
        const designBanner = main.getByTestId("quotation-banner-design");
        await expect(designBanner).toContainText("Submit the design first.");
        await expect(designBanner.getByRole("link", { name: "Go to Design" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Refresh", exact: true }).first()).toBeDisabled();
        expect(await settledProblems(dist)).toEqual([]);
      } finally {
        await dist.ctx.close();
      }
    } finally {
      for (const r of restores.reverse()) await r();
    }
  });

  test("UI Q-D54: a no-default priced line shows Reset ('Reset to no price') but no Edited tag; Reset returns it to null", async ({ browser, run, f, as, url }) => {
    // submittedWall is faster than distributorWall (no external company).
    // The quotation is created AFTER removing codes[0]'s price so its defaultPrice starts as null.
    test.setTimeout(600_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    // Price all codes except codes[0]; the resulting quotation has a null-priced line for codes[0]
    const { restore } = await priceItems(as.admin, url, codes, "AED", [codes[0]]);
    try {
      const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      const nullLine = q0.lines.find((l) => l.code === codes[0]);
      expect(nullLine, `null-priced line for ${codes[0]}`).toBeTruthy();
      expect(nullLine!.unitPrice).toBeNull();
      expect(nullLine!.defaultPrice).toBeNull();

      const o = await openAs(browser, run, "admin");
      try {
        const page = o.page;
        const main = page.getByRole("main");
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        await expect(main.getByTestId("quotation-number")).toHaveText(q0.number);
        const nullRow = main.locator(`[data-testid="quotation-line"][data-code="${codes[0]}"]`);
        // Before typing: null-priced line shows "No price"; no Edited tag, no Reset icon
        await expect(nullRow).toContainText("No price");
        await expect(nullRow.getByTestId("quotation-line-edited")).toHaveCount(0);
        await expect(nullRow.getByTestId("quotation-line-reset")).toHaveCount(0);
        // Type a price on the null-default line; Save succeeds
        const pencil = nullRow.getByTestId("quotation-line-edit");
        await expect.poll(() => isHydrated(pencil)).toBe(true);
        await pencil.click();
        const pop = main.getByTestId("quotation-line-popover");
        await expect(pop).toBeVisible();
        const input = pop.getByTestId("quotation-line-input");
        await input.fill("2500.00");
        const save = pop.getByTestId("quotation-line-save");
        await expect(save).toBeEnabled();
        const [saveRes] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/quotation/lines")),
          save.click(),
        ]);
        expect(saveRes.status(), await saveRes.text()).toBe(200);
        // After typing: no Edited tag (Q-D54: defaultPrice === null), Reset icon visible titled "Reset to no price"
        await expect(nullRow.getByTestId("quotation-line-edited")).toHaveCount(0);
        const resetBtn = nullRow.getByTestId("quotation-line-reset");
        await expect(resetBtn).toBeVisible();
        await expect(resetBtn).toHaveAttribute("title", /no price/i);
        // Reset returns the line to null-priced
        const [resetRes] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/quotation/lines")),
          resetBtn.click(),
        ]);
        expect(resetRes.status(), await resetRes.text()).toBe(200);
        await expect(nullRow).toContainText("No price");
        await expect(nullRow.getByTestId("quotation-line-edited")).toHaveCount(0);
        await expect(nullRow.getByTestId("quotation-line-reset")).toHaveCount(0);
      } finally {
        await o.ctx.close();
      }
    } finally {
      await restore();
    }
  });

});

// ─── Other editing on the quotation page (Stage 41 Batch 2, M1 option A) ────────────────────────────────────────────

test.describe("quotation page Other editing (Stage 41 Batch 2)", () => {
  test("options ?prices=1: staff get the Inventory price band in the QUOTATION currency; a QUOTE-only user is refused; without the flag there is no price field", async ({ as, f, url, run, ledger }) => {
    test.setTimeout(300_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    const other = await pricedOtherItem(f, as, url);
    try {
      await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      const opt = `${summaryUrl(url, projectId)}/options`;
      const withPrices = await body<{ items: { code: string }[]; prices: Record<string, { price: string; min: string; allowAbove: boolean }> }>(await as.admin.get(`${opt}?prices=1`), 200);
      expect(withPrices.prices[other.code]).toEqual({ price: "50.00", min: "40.00", allowAbove: false, pack: false });
      expect(withPrices.items.some((i) => i.code === other.code)).toBe(true);
      const plain = await body<Record<string, unknown>>(await as.admin.get(opt), 200);
      expect(Object.keys(plain)).toEqual(["items"]);
      const refused = await as.distributor.get(`${opt}?prices=1`);
      expect(refused.status(), await refused.text()).toBe(403);
      // the distributor still reads the plain list (QUOTE holder, project not required to be Draft)
      expect(Object.keys(await body<Record<string, unknown>>(await as.distributor.get(opt), 200))).toEqual(["items"]);
    } finally {
      await other.restore();
      await restore();
    }
  });

  test("UI: staff add a custom item with a price and an Inventory item (prefilled price and range), edit mode hides the Other price pencil, edit, delete confirm names the Summary, a row removed on the Summary shows the conflict box", async ({ browser, run, f, as, url }) => {
    test.setTimeout(600_000);
    const { projectId, q0, restore } = await quotedWall(f, as, url);
    const other = await pricedOtherItem(f, as, url);
    try {
      const o = await openAs(browser, run, "admin");
      try {
        const page = o.page;
        const main = page.getByRole("main");
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        await expect(main.getByTestId("quotation-number")).toHaveText(q0.number);
        await expect(main.getByTestId("quotation-other-edit")).toHaveCount(0); // no Other lines yet: the Add row stands alone
        const addEmpty = main.getByTestId("quotation-other-add-empty");
        await expect.poll(() => isHydrated(addEmpty)).toBe(true);
        // ContextMenu closes on any scroll: scroll the button into view first
        await addEmpty.scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await addEmpty.click();
        await page.getByRole("menuitem", { name: "Custom item" }).click();
        const drawer = page.getByRole("dialog", { name: "Add custom item" });
        await expect(drawer).toBeVisible();
        const name = `${run.prefix}Fee`;
        await drawer.getByTestId("other-name").fill(name);
        await drawer.getByTestId("other-qty").fill("2");
        await drawer.getByTestId("other-unit").getByRole("combobox").click();
        await page.getByRole("option", { name: /^m \(Metre\)/ }).click();
        // staff: a Unit price field; blank allowed (the (i)), any price above 0
        await expect(drawer.getByTestId("other-price-range")).toHaveText("Any price above 0");
        await expect(drawer.getByTestId("other-price-blank-tip")).toBeVisible();
        await drawer.getByTestId("other-price").fill("0");
        await expect(drawer.getByTestId("other-price-error")).toHaveText("Enter a price above 0.");
        await expect(drawer.getByTestId("other-item-save")).toBeDisabled();
        await drawer.getByTestId("other-price").fill("25.00");
        const [added] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/other-items")),
          drawer.getByTestId("other-item-save").click(),
        ]);
        expect(added.status(), await added.text()).toBe(201);
        expect(JSON.parse(added.request().postData() ?? "{}")).toMatchObject({ kind: "FREE", name, quantity: 2, unitPrice: "25.00" });
        const row = main.getByTestId("quotation-line").filter({ hasText: name });
        await expect(row).toHaveCount(1);
        await expect(row).toContainText("25.00");
        await expect(row.getByTestId("quotation-line-edit")).toHaveCount(1); // read mode: the price pencil stays

        // Edit mode: row tools, no price pencil or Reset on Other rows, an Add item row
        await main.getByTestId("quotation-other-edit").click();
        await expect(main.getByTestId("quotation-other-done")).toBeVisible();
        await expect(row.getByTestId("quotation-line-edit")).toHaveCount(0);
        await expect(row.getByTestId("quotation-line-reset")).toHaveCount(0);
        const addItem = main.getByTestId("quotation-other-add-item");
        await addItem.scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await addItem.click();
        await page.getByRole("menuitem", { name: "Inventory item" }).click();
        const picker = page.getByRole("dialog", { name: "Add Inventory item" });
        await picker.getByTestId("other-picker-search").fill(other.code);
        await picker.locator(`[data-testid="other-picker-option"][data-code="${other.code}"]`).click();
        await expect(picker.getByTestId("other-price")).toHaveValue("50.00"); // prefilled from the Inventory price
        await expect(picker.getByTestId("other-price-range")).toHaveText("Range 40 to 50");
        await picker.getByTestId("other-picker-qty").fill("3");
        const [addedInv] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/other-items")),
          picker.getByTestId("other-picker-add").click(),
        ]);
        expect(addedInv.status(), await addedInv.text()).toBe(201);
        expect(JSON.parse(addedInv.request().postData() ?? "{}")).toEqual({ kind: "INVENTORY", code: other.code, quantity: 3 }); // price left at the prefill: not sent
        const invRow = main.getByTestId("quotation-line").filter({ hasText: other.code });
        await expect(invRow).toContainText("150.00");

        // D4: the added code now reads "In Other" and is disabled
        await main.getByTestId("quotation-other-add-item").click();
        await page.getByRole("menuitem", { name: "Inventory item" }).click();
        const picker2 = page.getByRole("dialog", { name: "Add Inventory item" });
        await picker2.getByTestId("other-picker-search").fill(other.code);
        await expect(picker2.locator(`[data-testid="other-picker-option"][data-code="${other.code}"]`)).toHaveAttribute("aria-disabled", "true");
        await picker2.getByRole("button", { name: "Cancel" }).click();

        // edit the Inventory row: typed quantity, price inside the range only
        await invRow.getByTestId("quotation-other-row-edit").click();
        const edit = page.getByRole("dialog", { name: "Edit item" });
        await expect(edit.getByTestId("other-qty")).toHaveValue("3");
        await edit.getByTestId("other-price").fill("55");
        await expect(edit.getByTestId("other-price-error")).toHaveText("Enter a price from 40 to 50.");
        await expect(edit.getByTestId("other-item-save")).toBeDisabled();
        await edit.getByTestId("other-price").fill("45.00");
        const [patched] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "PATCH" && /\/quotation\/other-items\/[^/]+$/.test(r.url())),
          edit.getByTestId("other-item-save").click(),
        ]);
        expect(patched.status(), await patched.text()).toBe(200);
        expect(JSON.parse(patched.request().postData() ?? "{}")).toEqual({ quantity: 3, unitPrice: "45.00" });
        await expect(invRow).toContainText("135.00");

        // delete: the confirm names the Summary
        await invRow.getByTestId("quotation-other-row-delete").click();
        const confirm = page.getByRole("dialog", { name: "Delete item?" });
        await expect(confirm).toContainText("is removed from Other on this quotation and on the Summary.");
        const [del] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "DELETE" && /\/quotation\/other-items\/[^/]+$/.test(r.url())),
          confirm.getByRole("button", { name: "Delete", exact: true }).click(),
        ]);
        expect(del.status(), await del.text()).toBe(200);
        await expect(main.getByTestId("quotation-line").filter({ hasText: other.code })).toHaveCount(0);

        // D2: the custom row is removed on the Summary while its edit drawer is open: Save shows the conflict box, Save stays off
        const stored = (await body<{ extraItems: { id: string; name?: string }[] }>(await as.admin.get(summaryUrl(url, projectId)), 200)).extraItems.find((e) => e.name === name)!;
        await row.getByTestId("quotation-other-row-edit").click();
        const edit2 = page.getByRole("dialog", { name: "Edit item" });
        await edit2.getByTestId("other-qty").fill("5");
        expect((await as.admin.delete(summaryUrl(url, projectId, stored.id))).status()).toBe(200);
        await edit2.getByTestId("other-item-save").click();
        await expect(edit2.getByTestId("other-drawer-error")).toContainText("This item was removed on the Summary. Refresh the quotation.");
        await expect(edit2.getByTestId("other-item-save")).toBeDisabled();
        await edit2.getByTestId("other-conflict-refresh").click();
        await expect(page.getByRole("dialog").getByRole("heading", { name: "Refresh quotation?" })).toBeVisible();
        await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
        await main.getByTestId("quotation-other-done").click();
        // the one 409 is the conflict this test provokes (the browser logs every 4xx)
        expect((await settledProblems(o)).filter((p) => p !== "console.error: Failed to load resource: the server responded with a status of 409 ()")).toEqual([]);
      } finally {
        await o.ctx.close();
      }
    } finally {
      await other.restore();
      await restore();
    }
  });

  test("UI: a QUOTE-only user adds without a price field and sees the (i) on No price; an ORDERED quotation has no Other editing and shows the Ordered pill", async ({ browser, run, f, as, url, ledger }) => {
    test.setTimeout(600_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      const dist = await openAs(browser, run, "distributor");
      try {
        const page = dist.page;
        const main = page.getByRole("main");
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        await expect(main.getByTestId("quotation-number")).toHaveText(q0.number);
        const addEmpty = main.getByTestId("quotation-other-add-empty");
        await expect.poll(() => isHydrated(addEmpty)).toBe(true);
        await addEmpty.scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await addEmpty.click();
        await page.getByRole("menuitem", { name: "Custom item" }).click();
        const drawer = page.getByRole("dialog", { name: "Add custom item" });
        await drawer.getByTestId("other-name").fill(`${run.prefix}Held`);
        await drawer.getByTestId("other-qty").fill("1");
        await drawer.getByTestId("other-unit").getByRole("combobox").click();
        await page.getByRole("option", { name: /^m \(Metre\)/ }).click();
        await expect(drawer.getByTestId("other-price")).toHaveCount(0); // D6: the live drawer, no price field
        const [res] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/other-items")),
          drawer.getByTestId("other-item-save").click(),
        ]);
        expect(res.status(), await res.text()).toBe(201);
        const row = main.getByTestId("quotation-line").filter({ hasText: `${run.prefix}Held` });
        await expect(row.getByTestId("quotation-line-no-price")).toBeVisible();
        const tip = row.getByTestId("quotation-no-price-tip");
        await expect(tip).toHaveCount(1);
        await expect(tip.locator("[role=tooltip]")).toHaveText("Ask your admin to price this line.");
        await expect(main.getByTestId("totals-grand")).toHaveText("Not priced");
        expect(await settledProblems(dist)).toEqual([]);
      } finally {
        await dist.ctx.close();
      }

      // D5: an ORDERED quotation is read only: the Ordered pill, no Edit, no Add row
      await rgrSetQuotationState(projectId, { status: "ORDERED" });
      try {
        const adm = await openAs(browser, run, "admin");
        try {
          const page = adm.page;
          const main = page.getByRole("main");
          await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
          await expect(main.getByTestId("quotation-status")).toHaveText("Ordered");
          await expect(main.getByTestId("quotation-other-edit")).toHaveCount(0);
          await expect(main.getByTestId("quotation-other-add-empty")).toHaveCount(0);
        } finally {
          await adm.ctx.close();
        }
      } finally {
        await rgrSetQuotationState(projectId, { status: "DRAFT" });
      }
    } finally {
      await restore();
    }
  });
});

// ─── quotation history (Stage 41 Batch 3, Q-D76, S41-4 to S41-8) ─────────────────────────────────────────────
// In THIS file because a quotation needs Test Org item prices (ONE-WORKER RULE above).

type SnapItem = { id: string; revision: number; quotationNumber: number; number: string; createdAt: string; createdByName: string; currency: string; grandTotal: string; validUntil: string };
type SnapBody = {
  formatVersion: number;
  header: { orgName: string; projectName: string; projectNumber: number; projectLocation: string | null; preparedBy: string | null; company: string | null; endClient: string | null; mainContractor?: Record<string, string | null> | null };
  quotation: { number: string; currency: string; lines: Array<Record<string, unknown>>; totals: Totals; extraCharges: { label: string; amount: string }[]; validUntil: string };
  componentTypes: { code: string; name: string }[];
  kpis: { glassM2: number; glassTypes: number; doors: number; doorTypes: number } | null;
};
type SnapFull = SnapItem & { body: SnapBody };
const snapUrl = (url: (p: string) => string, projectId: string, tail = "") => url(`/projects/${projectId}/quotation/snapshots${tail}`);
const listSnaps = async (g: { get: (u: string) => Promise<APIResponse> }, u: string) => (await body<{ snapshots: SnapItem[] }>(await g.get(u), 200)).snapshots;

test.describe("quotation history (Stage 41 Batch 3)", () => {
  test("L7, D7, D8, D10, S41-5: export saves a server-built frozen copy; unchanged re-export is 200 with no new row; a change is revision + 1; the copy never moves", async ({ as, f, url, run, ledger }) => {
    test.setTimeout(300_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const dist = as.distributor; // QUOTE only: D10, anyone who can open the quotation can export and read history
      // Stage 42b B3 (Q-D84): the copy carries the project's main contractor details, captured at export time
      const setMc = await as.admin.patch(url(`/projects/${projectId}`), { data: { mainContractorName: "MC Co", mainContractorPhone: "+971 4 000 0001", mainContractorCity: "Dubai", mainContractorTaxNumber: "TAX-1" } });
      expect(setMc.status(), await setMc.text()).toBe(200);
      const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      const list = snapUrl(url, projectId);
      expect(await listSnaps(dist, list)).toEqual([]);

      // 201: a body built on the server; the client sends nothing the server could take as content
      const r1 = await dist.post(list, { data: { revision: 99, body: { formatVersion: 1, evil: true }, contentHash: "x", createdByName: "Mallory" } });
      const raw1 = await r1.text();
      expect(r1.status(), raw1).toBe(201);
      expect(raw1).not.toContain("Mallory");
      expect(raw1).not.toContain("evil");
      const s1 = (JSON.parse(raw1) as { snapshot: SnapFull }).snapshot;
      const me = await body<{ name: string; username: string }>(await dist.get(url("/me")), 200);
      expect(s1).toMatchObject({ revision: 1, number: q0.number, quotationNumber: q0.quotationNumber, currency: "AED", grandTotal: q0.totals.grandTotal, createdByName: me.name.trim() !== "" ? me.name : me.username });
      expect(s1.body.formatVersion).toBe(2); // Stage 42b B3: version 2 adds header.mainContractor
      expect(s1.body.header.mainContractor).toMatchObject({ name: "MC Co", phone: "+971 4 000 0001", city: "Dubai", taxNumber: "TAX-1", contactName: null, email: null, addressLine1: null, state: null });
      expect(s1.body.header).toMatchObject({ projectNumber: expect.any(Number), projectLocation: "Dubai, UAE" });
      expect(s1.body.quotation).toMatchObject({ number: q0.number, currency: "AED", validUntil: q0.validUntil });
      expect(s1.body.quotation.lines).toHaveLength(q0.lines.length);
      expect(s1.body.quotation.totals.grandTotal).toBe(q0.totals.grandTotal);
      // Q-D78: the Glass and Doors tile figures are in the body
      expect(s1.body.kpis).toMatchObject({ glassM2: expect.any(Number), glassTypes: expect.any(Number), doors: expect.any(Number), doorTypes: expect.any(Number) });
      expect(s1.body.kpis!.glassM2).toBeGreaterThan(0);
      expect(s1.body.componentTypes.length).toBeGreaterThan(0);
      // Q-D34: the staff price range never enters a copy that an external user can read
      for (const k of ["defaultPrice", "minPrice", "allowAbove", "sourceQuantity"]) expect(raw1, k).not.toContain(`"${k}"`);

      // unchanged: 200, the same copy, no new row
      const r2 = await dist.post(list);
      expect(r2.status(), await r2.text()).toBe(200);
      expect(((await r2.json()) as { snapshot: SnapFull }).snapshot).toEqual(s1);
      expect(await listSnaps(dist, list)).toHaveLength(1);
      expect(await countQuotationSnapshots(projectId)).toBe(1);

      // a quotation change (admin sets an extra charge): revision 2, revision 1 does not move
      const patched = await quotation(
        await as.admin.patch(qUrl(url, projectId), { data: { extraCharges: [{ label: "Transport", amount: "7.00" }, { label: "Installation", amount: "0.00" }] } }),
      );
      const s2 = (await body<{ snapshot: SnapFull }>(await dist.post(list), 201)).snapshot;
      expect(s2.revision).toBe(2);
      expect(s2.grandTotal).toBe(patched.totals.grandTotal);
      expect(s2.grandTotal).not.toBe(s1.grandTotal);
      expect(s2.body.quotation.extraCharges[0]).toMatchObject({ label: "Transport", amount: "7.00" });

      // list: newest first, list columns only (D7), never the body
      const items = await listSnaps(dist, list);
      expect(items.map((i) => i.revision)).toEqual([2, 1]);
      expect(Object.keys(items[0]).sort()).toEqual(["createdAt", "createdByName", "currency", "grandTotal", "id", "number", "quotationNumber", "revision", "validUntil"]);
      // one revision: the full copy, equal to what the export returned
      expect((await body<{ snapshot: SnapFull }>(await dist.get(snapUrl(url, projectId, "/1")), 200)).snapshot).toEqual(s1);

      // D8: later project edits never change a copy; the edit itself is new content (header) so the next export is revision 3
      const renamed = `${run.prefix}Renamed ${Date.now() % 100000}`;
      const edit = await as.admin.patch(url(`/projects/${projectId}`), { data: { name: renamed, mainContractorPhone: "+971 4 000 0002" } });
      expect(edit.status(), await edit.text()).toBe(200);
      expect((await body<{ snapshot: SnapFull }>(await dist.get(snapUrl(url, projectId, "/1")), 200)).snapshot.body.header.projectName).not.toBe(renamed);
      const s3 = (await body<{ snapshot: SnapFull }>(await dist.post(list), 201)).snapshot;
      expect([s3.revision, s3.body.header.projectName]).toEqual([3, renamed]);
      // the copy keeps the main contractor it was exported with; the new one has the edited phone (never read live)
      expect((await body<{ snapshot: SnapFull }>(await dist.get(snapUrl(url, projectId, "/1")), 200)).snapshot.body.header.mainContractor?.phone).toBe("+971 4 000 0001");
      expect(s3.body.header.mainContractor?.phone).toBe("+971 4 000 0002");

      // unknown and malformed revisions: 404
      for (const rev of ["4", "0", "-1", "1.5", "abc", "99999999999"]) {
        expect((await dist.get(snapUrl(url, projectId, `/${rev}`))).status(), `revision ${rev}`).toBe(404);
      }
      expect(await body(await dist.get(snapUrl(url, projectId, "/4")), 404)).toMatchObject({ code: "NO_REVISION" });

      // L7: Reset keeps the copies (and the quotation); the project delete removes them
      const reset = await as.admin.post(url(`/projects/${projectId}/reset`));
      expect(reset.status(), await reset.text()).toBe(200);
      expect((await listSnaps(as.admin, list)).map((i) => i.revision)).toEqual([3, 2, 1]);
      expect(await countQuotationSnapshots(projectId)).toBe(3);
      const del = await as.admin.delete(url(`/projects/${projectId}`));
      expect(del.status(), await del.text()).toBe(200);
      expect(await countQuotationSnapshots(projectId)).toBe(0);
      expect(await countQuotations(projectId)).toBe(0);
    } finally {
      await restore();
    }
  });

  test("S41-4: parallel exports never 500 and never duplicate a revision, including one racing a quotation change", async ({ as, f, url }) => {
    test.setTimeout(300_000);
    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      const list = snapUrl(url, projectId);
      // same content twice at once: one copy, one 201 and one 200, same revision
      const same = await Promise.all([as.member.post(list), as.member.post(list)]);
      const sameBodies = await Promise.all(same.map(async (r) => ({ status: r.status(), snapshot: ((await r.json()) as { snapshot: SnapItem }).snapshot })));
      expect(sameBodies.map((b) => b.status).sort()).toEqual([200, 201]);
      expect([sameBodies[0].snapshot.revision, sameBodies[1].snapshot.revision]).toEqual([1, 1]);
      expect(await countQuotationSnapshots(projectId)).toBe(1);

      // a change racing two exports: whichever order the lock gives, no 5xx, revisions unique and contiguous
      const change = { data: { extraCharges: [{ label: "Transport", amount: "3.00" }, { label: "Installation", amount: "0.00" }] } };
      const racing = await Promise.all([as.admin.patch(qUrl(url, projectId), change), as.member.post(list), as.member.post(list)]);
      expect(racing[0].status(), await racing[0].text()).toBe(200);
      for (const r of racing.slice(1)) expect([200, 201], await r.text()).toContain(r.status());
      // one more export captures the change if no racer did; then the list is 1..n, newest first
      await as.member.post(list);
      const revs = (await listSnaps(as.member, list)).map((i) => i.revision);
      expect(revs).toEqual([...revs].sort((a, b) => b - a));
      expect([...revs].sort((a, b) => a - b)).toEqual(revs.map((_, i) => i + 1));
      expect(revs.length).toBeGreaterThanOrEqual(2);
      expect(revs.length).toBeLessThanOrEqual(3);
      // the latest copy is the stored quotation as it is now
      const now = await quotation(await as.member.get(qUrl(url, projectId)));
      const latest = (await body<{ snapshot: SnapFull }>(await as.member.get(snapUrl(url, projectId, `/${revs[0]}`)), 200)).snapshot;
      expect(latest.grandTotal).toBe(now.totals.grandTotal);
    } finally {
      await restore();
    }
  });

  test("Q-D53: an incomplete quotation (an unpriced line) cannot be exported: 422 INCOMPLETE, nothing saved; no quotation is 404 NO_QUOTATION", async ({ as, f, url }) => {
    test.setTimeout(240_000);
    const fresh = await f.project();
    expect(await body(await as.member.post(snapUrl(url, fresh.id)), 404)).toMatchObject({ code: "NO_QUOTATION" });
    expect(await body(await as.member.get(snapUrl(url, fresh.id)), 404)).toMatchObject({ code: "NO_QUOTATION" });

    const projectId = await submittedWall(f, as, url);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED", [codes[codes.length - 1]]);
    try {
      const q = await quotation(await as.member.post(qUrl(url, projectId)), 201);
      expect(q.totals.incomplete).toBe(true);
      expect(await body(await as.member.post(snapUrl(url, projectId)), 422)).toMatchObject({ code: "INCOMPLETE" });
      expect(await listSnaps(as.member, snapUrl(url, projectId))).toEqual([]);
      expect(await countQuotationSnapshots(projectId)).toBe(0);
    } finally {
      await restore();
    }
  });
});

// ─── quotation History UI (Stage 41 Batch 4, M1 options A and B, Q-D78) ──────────────────────────────────────────
// In THIS file for the same reason as the history API block: the quotation needs Test Org item prices.

test.describe("quotation History UI (Stage 41 Batch 4)", () => {
  test("UI AC1 + AC2 + AC3: History always shown, empty state; Export PDF saves the copy first and the PDF comes from it; unchanged re-export adds nothing; a failed save shows an error and builds no PDF; the saved view is read only, frozen and rebuilds the PDF", async ({ browser, run, f, as, url }) => {
    test.setTimeout(600_000);
    const { projectId, q0, restore } = await quotedWall(f, as, url);
    try {
      const o = await openAs(browser, run, "admin");
      try {
        const page = o.page;
        const main = page.getByRole("main");
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        await expect(main.getByTestId("quotation-number")).toHaveText(q0.number);
        const historyBtn = main.getByTestId("quotation-history-button");
        await expect(historyBtn).toBeVisible();
        await expect.poll(() => isHydrated(historyBtn)).toBe(true);

        // empty state: no copy yet; the drawer is 720 px wide and names the quotation
        await historyBtn.click();
        const drawer = page.getByRole("dialog", { name: "History" });
        await expect(drawer.getByTestId("quotation-history-empty")).toContainText("No saved versions yet");
        await expect(drawer).toContainText(q0.number);
        expect(Math.round((await drawer.boundingBox())!.width)).toBe(720);
        await page.keyboard.press("Escape");
        await expect(drawer).toHaveCount(0);

        // a failed save (stubbed 500) shows the error and builds no PDF; nothing was saved
        let downloads = 0;
        page.on("download", () => { downloads += 1; });
        await page.route("**/quotation/snapshots", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Stubbed failure" }) }) : route.continue()));
        const exportBtn = main.getByRole("button", { name: "Export PDF" });
        await exportBtn.click();
        await expect(page.getByTestId("quotation-error")).toContainText("Stubbed failure");
        await page.waitForTimeout(500);
        expect(downloads).toBe(0);
        await page.unroute("**/quotation/snapshots");
        expect(await countQuotationSnapshots(projectId)).toBe(0);

        // export: the POST comes first (201, rev 1) and the PDF downloads
        const [post1, dl1] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/snapshots")),
          page.waitForEvent("download"),
          exportBtn.click(),
        ]).then(([a, b]) => [a, b] as const);
        expect(post1.status(), await post1.text()).toBe(201);
        expect(dl1.suggestedFilename()).toBe(`quotation-${q0.number}.pdf`);
        const pdf1 = fs.readFileSync((await dl1.path())!).toString("latin1");
        for (const code of q0.lines.map((l) => l.code)) expect(pdf1.includes(code), `PDF has ${code}`).toBe(true);

        // unchanged re-export: 200, still one copy
        const [post2] = await Promise.all([
          page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/quotation/snapshots")),
          page.waitForEvent("download"),
          exportBtn.click(),
        ]);
        expect(post2.status(), await post2.text()).toBe(200);
        expect(await countQuotationSnapshots(projectId)).toBe(1);

        // the quotation moves on (live edits through the API), the copy must not
        const header = await body<{ quotation: { totals: { grandTotal: string }; lines: { code: string }[] } }>(await as.admin.get(qUrl(url, projectId)), 200);
        const renamed = `${run.prefix}Renamed`;
        const rn = await as.admin.patch(url(`/projects/${projectId}`), { data: { name: renamed } });
        expect(rn.status(), await rn.text()).toBe(200);
        const tax = await as.admin.patch(qUrl(url, projectId), { data: { taxPercent: "18" } });
        expect(tax.status(), await tax.text()).toBe(200);
        await page.reload();
        await expect(main.getByTestId("quotation-number")).toHaveText(q0.number);
        const historyBtn2 = main.getByTestId("quotation-history-button");
        await expect.poll(() => isHydrated(historyBtn2)).toBe(true);
        await historyBtn2.click();
        const drawer2 = page.getByRole("dialog", { name: "History" });
        const rows = drawer2.getByTestId("quotation-history-row");
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toContainText(`${q0.number} rev 1`);
        await expect(rows.first()).toContainText(fmtMoney(header.quotation.totals.grandTotal));
        await expect(rows.first()).toContainText("AED");
        await expect(drawer2.getByTestId("quotation-history-tip")).toBeVisible();

        // open rev 1: banner naming the exporter, Back, read only, header and totals frozen (old name, old totals)
        await rows.first().getByTestId("quotation-history-open").click();
        await expect(main.getByTestId("quotation-number")).toHaveText(`${q0.number} rev 1`);
        const banner = main.getByTestId("quotation-saved-banner");
        await expect(banner).toContainText("Saved version, read only. Exported");
        await expect(banner).toContainText(" by ");
        await expect(banner.getByRole("button", { name: "Back to current quotation" })).toBeVisible();
        await expect(main).toContainText(q0.number);
        await expect(main.getByTestId("quotation-line")).toHaveCount(q0.lines.length);
        await expect(main.getByTestId("quotation-grand-total-tile")).toContainText(fmtMoney(header.quotation.totals.grandTotal));
        await expect(main).not.toContainText(renamed);
        for (const absent of ["quotation-line-edit", "quotation-line-reset", "quotation-other-edit", "quotation-other-add-empty", "quotation-history-button", "quotation-status"]) {
          await expect(main.getByTestId(absent), absent).toHaveCount(0);
        }
        for (const name of ["Refresh", "Reset all prices", "Renew", "Export PDF", "Edit"]) await expect(main.getByRole("button", { name, exact: true }), name).toHaveCount(0);
        await expect(main.getByTestId("quotation-banner-items")).toHaveCount(0);
        await expect(main.getByTestId("quotation-banner-design")).toHaveCount(0);
        await expect(main.getByTestId("quotation-totals")).not.toContainText("18%");

        // Download PDF: rebuilt from the frozen data, saves nothing; equals the PDF the export gave (same text content)
        const [dl3] = await Promise.all([page.waitForEvent("download"), main.getByRole("button", { name: "Download PDF", exact: true }).click()]);
        expect(dl3.suggestedFilename()).toBe(`quotation-${q0.number}.pdf`);
        const pdf3 = fs.readFileSync((await dl3.path())!).toString("latin1");
        expect(pdfText(pdf3)).toEqual(pdfText(pdf1));
        expect(await countQuotationSnapshots(projectId)).toBe(1);

        // Back returns to the live quotation (with the new tax)
        await banner.getByRole("button", { name: "Back to current quotation" }).click();
        await expect(main.getByTestId("quotation-status")).toBeVisible();
        await expect(main.getByTestId("quotation-history-button")).toBeVisible();
        // only the one deliberate stubbed 500 may show: one HTTP line and one browser console line, nothing else
        const problems = await settledProblems(o);
        const http500 = problems.filter((p) => p.startsWith("HTTP 500 ") && p.endsWith("/quotation/snapshots"));
        const console500: string[] = problems.filter((p) => p === "console.error: Failed to load resource: the server responded with a status of 500 (Internal Server Error)");
        expect(http500.length).toBeLessThanOrEqual(1);
        expect(console500.length).toBeLessThanOrEqual(1);
        expect(problems.filter((p) => !http500.includes(p) && !console500.includes(p))).toEqual([]);
      } finally {
        await o.ctx.close();
      }
    } finally {
      await restore();
    }
  });

  test("D10: a QUOTE-only user (distributor) opens History and the same read-only saved view", async ({ browser, run, f, as, url, ledger }) => {
    test.setTimeout(420_000);
    const projectId = await distributorWall(f, as, url, run, ledger);
    const codes = await materialCodes(as.admin, url, projectId);
    const { restore } = await priceItems(as.admin, url, codes, "AED");
    try {
      const q0 = await quotation(await as.admin.post(qUrl(url, projectId)), 201);
      expect((await as.distributor.post(snapUrl(url, projectId))).status()).toBe(201);
      const o = await openAs(browser, run, "distributor");
      try {
        const page = o.page;
        const main = page.getByRole("main");
        await page.goto(orgTarget(run, `/projects/${projectId}/quotation`));
        const historyBtn = main.getByTestId("quotation-history-button");
        await expect.poll(() => isHydrated(historyBtn)).toBe(true);
        await historyBtn.click();
        await page.getByRole("dialog", { name: "History" }).getByTestId("quotation-history-open").click();
        await expect(main.getByTestId("quotation-saved-banner")).toBeVisible();
        await expect(main.getByTestId("quotation-number")).toHaveText(`${q0.number} rev 1`);
        await expect(main.getByTestId("quotation-line")).toHaveCount(q0.lines.length);
        await expect(main.getByTestId("quotation-line-edit")).toHaveCount(0);
        await expect(main.getByTestId("quotation-line-no-price")).toHaveCount(0);
        await expect(main.getByRole("button", { name: "Download PDF", exact: true })).toBeVisible();
        expect(await settledProblems(o)).toEqual([]);
      } finally {
        await o.ctx.close();
      }
    } finally {
      await restore();
    }
  });
});

const fmtMoney = (v: string) => Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** The drawn text of a jsPDF file (uncompressed, Q-D34): the "(...) Tj" operands, in order. */
function pdfText(raw: string): string[] {
  return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1]);
}
