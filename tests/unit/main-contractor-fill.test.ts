import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_MC_VALUES,
  MC_KEYS,
  hasBadMainContractorEmail,
  mcValuesFrom,
  planFill,
  readMainContractorDetails,
} from "../../lib/main-contractor-fill";

const COMPANY = {
  name: "Shreeji Glass Systems Pvt Ltd",
  contactName: "Kavita Deshpande",
  phone: "+91 98204 41736",
  email: "kavita@shreejiglass.in",
  addressLine1: "Unit 14, Kanakia Wall Street",
  addressLine2: "Chakala",
  city: "Mumbai",
  state: "Maharashtra",
  taxNumber: "27AAKCS4821M1Z6",
};

test("all fields empty: every field fills, the name from the company name (M4 Q1)", () => {
  const r = planFill(EMPTY_MC_VALUES, COMPANY);
  assert.equal(r.outcome, "filled");
  assert.equal(r.filled, 9);
  assert.equal(r.values.mainContractorName, COMPANY.name);
  assert.equal(r.values.mainContractorTaxNumber, COMPANY.taxNumber);
  assert.equal(r.values.mainContractorState, "Maharashtra");
});

test("typed fields are never overwritten", () => {
  const typed = { ...EMPTY_MC_VALUES, mainContractorName: "Shreeji Mumbai branch", mainContractorPhone: "+91 22 4972 1180" };
  const r = planFill(typed, COMPANY);
  assert.equal(r.values.mainContractorName, "Shreeji Mumbai branch");
  assert.equal(r.values.mainContractorPhone, "+91 22 4972 1180");
  assert.equal(r.filled, 7);
  assert.equal(r.values.mainContractorCity, "Mumbai");
});

test("a whitespace only field counts as empty", () => {
  const r = planFill({ ...EMPTY_MC_VALUES, mainContractorCity: "   " }, COMPANY);
  assert.equal(r.values.mainContractorCity, "Mumbai");
});

test("a company with fewer details never clears a filled field (company changed)", () => {
  const first = planFill(EMPTY_MC_VALUES, COMPANY).values;
  const second = planFill(first, { name: "Gulf Crest", city: "Dubai", taxNumber: "1003" });
  assert.deepEqual(second.values, first);
  assert.equal(second.outcome, "nothing");
  assert.equal(second.filled, 0);
});

test("company changed: only the still-empty fields fill", () => {
  const partial = { ...EMPTY_MC_VALUES, mainContractorName: "Typed", mainContractorCity: "Pune" };
  const r = planFill(partial, { name: "Gulf Crest", city: "Dubai", taxNumber: "1003" });
  assert.equal(r.values.mainContractorName, "Typed");
  assert.equal(r.values.mainContractorCity, "Pune");
  assert.equal(r.values.mainContractorTaxNumber, "1003");
  assert.equal(r.filled, 1);
});

test("a company with no detail fields fills nothing, not even the name", () => {
  const r = planFill(EMPTY_MC_VALUES, { name: "Northbay Architects", phone: "", email: null });
  assert.equal(r.outcome, "no-details");
  assert.equal(r.filled, 0);
  assert.deepEqual(r.values, EMPTY_MC_VALUES);
});

test("mcValuesFrom maps null columns to empty strings and keeps the key set", () => {
  const v = mcValuesFrom({ mainContractorName: "A", mainContractorCity: null });
  assert.equal(v.mainContractorName, "A");
  assert.equal(v.mainContractorCity, "");
  assert.deepEqual(Object.keys(v), [...MC_KEYS]);
});

test("readMainContractorDetails trims and sends blank as null; the name key is not in it", () => {
  const fd = new FormData();
  fd.set("mainContractorName", "ignored");
  fd.set("mainContractorPhone", "  123 ");
  fd.set("mainContractorCity", "   ");
  const d = readMainContractorDetails(fd);
  assert.equal(d.mainContractorPhone, "123");
  assert.equal(d.mainContractorCity, null);
  assert.equal(d.mainContractorTaxNumber, null);
  assert.ok(!("mainContractorName" in d));
  assert.equal(Object.keys(d).length, 8);
});

test("email check applies only when filled", () => {
  const base = readMainContractorDetails(new FormData());
  assert.equal(hasBadMainContractorEmail(base), false);
  assert.equal(hasBadMainContractorEmail({ ...base, mainContractorEmail: "kavita@shreejiglass" }), true);
  assert.equal(hasBadMainContractorEmail({ ...base, mainContractorEmail: "kavita@shreejiglass.in" }), false);
});
