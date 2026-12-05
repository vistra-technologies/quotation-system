import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkTypedPrice } from "@/lib/extra-items-ui";

/** Stage 41 Batch 2: the typed Unit price of the quotation-page Other drawer, and the D13 / Q-D25 text rules. */
const band = { minPrice: "200.00", defaultPrice: "220.00", allowAbove: false };

test("blank is allowed (no price on add, unchanged on edit)", () => {
  assert.deepEqual(checkTypedPrice("", band), { blank: true, cents: null, error: null });
  assert.deepEqual(checkTypedPrice("   ", null), { blank: true, cents: null, error: null });
});

test("inside the band: cents, no error; commas are ignored", () => {
  assert.deepEqual(checkTypedPrice("210.50", band), { blank: false, cents: 21050, error: null });
  assert.equal(checkTypedPrice("1,000", { ...band, minPrice: "200.00", defaultPrice: "1200.00" }).cents, 100000);
});

test("outside the band: the same message the server gives", () => {
  assert.equal(checkTypedPrice("199.99", band).error, "Enter a price from 200 to 220.");
  assert.equal(checkTypedPrice("220.01", band).error, "Enter a price from 200 to 220.");
  // No upper limit: only the floor applies.
  assert.equal(checkTypedPrice("900", { ...band, allowAbove: true }).error, null);
  assert.match(checkTypedPrice("100", { ...band, allowAbove: true }).error ?? "", /200 or more/);
});

test("no band (custom row, or an Inventory item with no price): any price above 0", () => {
  assert.equal(checkTypedPrice("0.01", null).error, null);
  assert.equal(checkTypedPrice("0", null).error, "Enter a price above 0.");
  assert.equal(checkTypedPrice("abc", null).error, "Enter a price above 0.");
  assert.equal(checkTypedPrice("12.345", null).error, "Enter a price above 0.");
});

test("D13: the Quick Estimate unpriced line reads 'Not set' and the new files carry no em or en dash", () => {
  const root = path.join(__dirname, "../..");
  const messages = JSON.parse(readFileSync(path.join(root, "messages/en.json"), "utf8")) as Record<string, Record<string, string>>;
  assert.equal(messages.quickEstimate.notSet, "Not set");
  const popup = readFileSync(path.join(root, "app/[orgSlug]/quick-estimate/quick-estimate-popup.tsx"), "utf8");
  assert.ok(!popup.includes('className="qe-dash">—'), "the unpriced mark is no longer an em dash");
  const DASH = /[–—]/;
  const files = [
    "components/info-tip.tsx",
    "app/[orgSlug]/projects/[projectId]/summary/other-section.tsx",
    "app/[orgSlug]/projects/[projectId]/quotation/_parts.tsx",
    "app/[orgSlug]/projects/[projectId]/quotation/quotation-page.tsx",
    "lib/extra-items-ui.ts",
  ];
  assert.deepEqual(files.filter((f) => DASH.test(readFileSync(path.join(root, f), "utf8"))), []);
  assert.deepEqual(Object.values(messages.otherItems).filter((v) => DASH.test(v)), []);
  assert.deepEqual(Object.entries(messages.quotation).filter(([, v]) => DASH.test(v)).map(([k]) => k), []);
});

test("the staff add drawer suffix: per-pack prices read /pack, others the unit symbol, bare currency before a pick", async () => {
  const { priceSuffix } = await import("@/lib/extra-items-ui");
  assert.equal(priceSuffix("AED", null, false), "AED");
  assert.equal(priceSuffix("AED", { unit: "pieces" }, false), "AED/pc");
  assert.equal(priceSuffix("AED", { unit: "metres" }, false), "AED/m");
  assert.equal(priceSuffix("AED", { unit: "metres" }, true), "AED/pack");
});
