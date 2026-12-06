import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPANY_DETAIL_FIELDS,
  MAIN_CONTRACTOR_DETAIL_FIELDS,
  canReadCompanyDetails,
  isValidEmailShape,
  parseDetailFields,
} from "../../lib/company-details";

test("absent keys are omitted from the result", () => {
  const r = parseDetailFields({ phone: "1" }, COMPANY_DETAIL_FIELDS);
  assert.deepEqual(r, { ok: true, values: { phone: "1" } });
});

test("strings are trimmed; blank, whitespace and null clear to null", () => {
  const r = parseDetailFields(
    { contactName: "  Ann ", phone: "", city: "   ", state: null },
    COMPANY_DETAIL_FIELDS,
  );
  assert.deepEqual(r, {
    ok: true,
    values: { contactName: "Ann", phone: null, city: null, state: null },
  });
});

test("non-string values are rejected naming the field", () => {
  const r = parseDetailFields({ taxNumber: 12 }, COMPANY_DETAIL_FIELDS);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /taxNumber/);
});

test("text cap is 200, email cap is 254, naming the field", () => {
  assert.equal(parseDetailFields({ city: "x".repeat(200) }, COMPANY_DETAIL_FIELDS).ok, true);
  const bad = parseDetailFields({ city: "x".repeat(201) }, COMPANY_DETAIL_FIELDS);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /city/);
  const local = "a".repeat(240);
  assert.equal(parseDetailFields({ email: `${local}@b.co` }, COMPANY_DETAIL_FIELDS).ok, true);
  const longEmail = parseDetailFields({ email: `${"a".repeat(250)}@b.co` }, COMPANY_DETAIL_FIELDS);
  assert.equal(longEmail.ok, false);
});

test("email shape is checked only when filled; phone and tax are free text", () => {
  assert.equal(parseDetailFields({ email: "a@b.co" }, COMPANY_DETAIL_FIELDS).ok, true);
  assert.equal(parseDetailFields({ email: "" }, COMPANY_DETAIL_FIELDS).ok, true);
  const bad = parseDetailFields({ email: "nope" }, COMPANY_DETAIL_FIELDS);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /email/);
  assert.equal(
    parseDetailFields({ phone: "call me maybe", taxNumber: "??" }, COMPANY_DETAIL_FIELDS).ok,
    true,
  );
  assert.equal(isValidEmailShape("a b@c.d"), false);
});

test("works for the mainContractor field list, email rule included", () => {
  const ok = parseDetailFields(
    { mainContractorEmail: " x@y.zz ", mainContractorCity: "Pune" },
    MAIN_CONTRACTOR_DETAIL_FIELDS,
  );
  assert.deepEqual(ok, {
    ok: true,
    values: { mainContractorEmail: "x@y.zz", mainContractorCity: "Pune" },
  });
  const bad = parseDetailFields({ mainContractorEmail: "nope" }, MAIN_CONTRACTOR_DETAIL_FIELDS);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /mainContractorEmail/);
});

test("canReadCompanyDetails: internal any, external own only", () => {
  assert.equal(canReadCompanyDetails({ isExternal: false, externalCompanyId: null }, "c1"), true);
  assert.equal(canReadCompanyDetails({ isExternal: true, externalCompanyId: "c1" }, "c1"), true);
  assert.equal(canReadCompanyDetails({ isExternal: true, externalCompanyId: "c2" }, "c1"), false);
  assert.equal(canReadCompanyDetails({ isExternal: true, externalCompanyId: null }, "c1"), false);
});
