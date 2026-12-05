/**
 * Stage 41 Batch 1 review fix: the locked quotation frame re-reads the project's Other list AFTER the quotation lock,
 * so Refresh cannot rebuild lines from a list read before a concurrent quotation-page add committed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { lockQuotationFrame } from "../../lib/data/quotations";

const SESSION = { organizationId: "o1", userId: "u1", isExternal: false } as never;

function stubTx(log: string[], over: { status?: string } = {}) {
  const stale = [{ id: "r0" }];
  const fresh = [{ id: "r0" }, { id: "r1" }];
  let locked = false;
  return {
    project: {
      findFirst: async () => {
        log.push("project.owned");
        return { id: "p1", currency: "AED", externalCompanyId: null, extraItems: locked ? fresh : stale, extraItemsUpdatedAt: null };
      },
      findUniqueOrThrow: async () => {
        log.push("project.reread");
        return { extraItems: locked ? fresh : stale, extraItemsUpdatedAt: new Date("2026-12-05T10:00:00Z") };
      },
    },
    quotation: {
      findFirst: async () => ({ id: "q1" }),
      findUniqueOrThrow: async () => {
        log.push("quotation.reread");
        return { id: "q1", status: over.status ?? "DRAFT" };
      },
    },
    // lockRow tagged-template raw query: the quotation lock is "taken" here
    $queryRaw: async () => {
      log.push("lock.quotation");
      locked = true;
      return [];
    },
  } as never;
}

test("lockQuotationFrame: the Other list handed to the mutation is read after the quotation lock", async () => {
  const log: string[] = [];
  const frame = await lockQuotationFrame(stubTx(log), SESSION, "p1");
  assert.ok(!("kind" in frame));
  const f = frame as { project: { extraItems: unknown; extraItemsUpdatedAt: Date | null } };
  assert.deepEqual(f.project.extraItems, [{ id: "r0" }, { id: "r1" }], "the post-lock list, not the pre-lock one");
  assert.equal(f.project.extraItemsUpdatedAt?.toISOString(), "2026-12-05T10:00:00.000Z");
  assert.ok(log.indexOf("lock.quotation") < log.indexOf("project.reread"), log.join(","));
  assert.ok(log.indexOf("project.owned") < log.indexOf("lock.quotation"), log.join(","));
});

test("lockQuotationFrame: an ORDERED quotation is refused before the project is re-read", async () => {
  const log: string[] = [];
  const out = await lockQuotationFrame(stubTx(log, { status: "ORDERED" }), SESSION, "p1");
  assert.deepEqual(out, { kind: "ordered" });
  assert.ok(!log.includes("project.reread"));
});
