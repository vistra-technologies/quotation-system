/**
 * Stage 41 Batch 3 (S41-7, L7, review-2 finding 2): the explicit delete order, checked on the source because the two
 * deletes run inside `prisma.$transaction` on the shared client. History copies go before the quotation; the project
 * delete locks the Project row before it touches the Quotation (the order the quotation-page Other writes use); a project
 * Reset (`wipeProjectData`) never touches the copies.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const at = (src: string, needle: string, from = 0) => {
  const i = src.indexOf(needle, from);
  assert.ok(i >= 0, `${needle} not found`);
  return i;
};

test("deleteProject: Project locked first, then copies, then the quotation, then the project", () => {
  const src = read("lib/data/projects.ts");
  const start = at(src, "export async function deleteProject");
  const lock = at(src, 'lockRow(tx, "Project", projectId)', start);
  const snaps = at(src, "tx.quotationSnapshot.deleteMany", start);
  const quote = at(src, "tx.quotation.deleteMany", start);
  const project = at(src, "tx.project.delete(", start);
  assert.ok(lock < snaps && snaps < quote && quote < project, [lock, snaps, quote, project].join(","));
  assert.ok(lock < at(src, "wipeProjectData(tx", start), "the lock comes before any child is touched");
});

test("Reset keeps the copies: wipeProjectData and resetProject never delete a QuotationSnapshot", () => {
  const src = read("lib/data/projects.ts");
  const wipe = src.slice(at(src, "async function wipeProjectData"), at(src, "export async function deleteProject"));
  assert.ok(!wipe.includes("quotationSnapshot") && !wipe.includes("quotation."), "wipeProjectData must leave quotations and copies");
  const reset = src.slice(at(src, "export async function resetProject"));
  assert.ok(!reset.includes("quotationSnapshot"));
});

test("org hard-delete: copies are deleted before the quotations, before the projects", () => {
  const src = read("lib/data/superadmin/orgs.ts");
  const snaps = at(src, "tx.quotationSnapshot.deleteMany");
  const quote = at(src, "tx.quotation.deleteMany");
  const project = at(src, "tx.project.deleteMany");
  assert.ok(snaps < quote && quote < project, [snaps, quote, project].join(","));
});
