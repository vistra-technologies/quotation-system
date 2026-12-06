/**
 * Stage 41 Batch 3 (Q-D76, Q-D78, S41-4, S41-5): the quotation history copy. The pure body (PDF input + Glass and Doors
 * KPI figures, no price range), the canonical hash, the read path for every formatVersion, and the export transaction
 * against a stub whose quotation lock really serialises two parallel exports.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SNAPSHOT_FORMAT_VERSION,
  SnapshotFormatError,
  buildSnapshotBody,
  canonicalJson,
  readSnapshotBody,
  snapshotPdfArgs,
} from "../../lib/quotation/snapshot";
import { buildQuotationPdf, type QuotationPdfLabels } from "../../lib/quotation/pdf-model";
import { serializeQuotation, type QuotationRow } from "../../lib/quotation/view";
import { contentHashOf, exportSnapshotInTx, nextRevision } from "../../lib/data/quotation-snapshots";
import type { Summary } from "../../lib/summary/types";

const SUMMARY = {
  floors: [{ floorId: "f", floorLabel: "F", rooms: [{ roomId: "r", roomLabel: "R", walls: [{
    partitionId: "p", wallLabel: "W", glass: [],
    doors: [
      { widthMm: 900, heightMm: 2100, handing: "LH", category: "Single", doorType: "Simple Glass", quantity: 4 },
      { widthMm: 900, heightMm: 2100, handing: "RH", category: "Single", doorType: "Sliding", quantity: 1 },
    ],
  }] }] }],
  kpis: { totalPartitionSqm: 0, sqmByGlassType: [{ glassType: "ID1", thickness: "12", areaM2: 86.42 }, { glassType: "NT2", thickness: "15.3", areaM2: 24.18 }], doorsByType: [] },
} as unknown as Summary;

const dec = (v: string) => ({ toString: () => v });

function row(over: Partial<QuotationRow> = {}): QuotationRow {
  return {
    id: "q1", projectId: "p1", externalCompanyId: null, createdByUserId: "u1", quotationNumber: 7, status: "DRAFT", currency: "AED",
    lines: [
      {
        code: "GL-1", name: "Glass", slot: "GLASS", unit: "m²", perUnitQuantity: 1, quantity: 2, defaultPrice: "100.00", minPrice: "90.00",
        allowAbove: false, unitPrice: "100.00", amount: "200.00", source: "MATERIAL",
      },
      {
        code: "", name: "Custom", slot: "", unit: "pieces", perUnitQuantity: 1, quantity: 3, defaultPrice: null, minPrice: null,
        allowAbove: null, unitPrice: "10.00", amount: "30.00", key: "row-1", source: "OTHER", sourceQuantity: 3,
      },
    ],
    extraCharges: [{ label: "Transport", amount: "5.00" }], discount: dec("0"), discountType: "PERCENT", discountAppliedAt: null,
    taxPercent: dec("0"), subtotal: dec("235.00"), grandTotal: dec("235.00"), pricedAt: new Date("2026-12-01T00:00:00Z"),
    quantitiesAt: new Date("2026-12-01T00:00:00Z"), validUntil: new Date("2026-12-31T00:00:00Z"), createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"), ...over,
  };
}

const HEADER = { orgName: "Org", projectName: "Proj", projectNumber: 4, projectLocation: "Site", preparedBy: "Ritika", company: "Arcline", endClient: null };
const CT = { takenAt: "x", componentTypes: [{ id: "1", code: "GLASS", name: "Partition", active: true, fieldsSchema: [], fieldOptionsConfig: {} }] };

function view(over: Partial<QuotationRow> = {}) {
  return serializeQuotation(row(over), { projectCurrency: "AED", calcComputedAt: null, now: new Date("2026-12-06T00:00:00Z"), showRange: false, createdByName: "Ritika" });
}

test("body: carries the header, the PDF lines without the price range, the section names and the Glass and Doors KPI figures", () => {
  const body = buildSnapshotBody({ view: view(), header: HEADER, configSnapshot: CT as never, calcSummary: SUMMARY });
  assert.equal(body.formatVersion, SNAPSHOT_FORMAT_VERSION);
  assert.deepEqual(body.header, HEADER);
  assert.equal(body.quotation.number, "QT-2026-0007");
  assert.equal(body.quotation.validUntil, "2026-12-31T00:00:00.000Z");
  assert.deepEqual(body.componentTypes, [{ code: "GLASS", name: "Partition" }]);
  // Q-D78: tiles frozen: 86.42 + 24.18 m2 over 2 glass types, 5 doors of 2 door types
  assert.equal(Math.round(body.kpis!.glassM2 * 100), 11060);
  assert.deepEqual([body.kpis!.glassTypes, body.kpis!.doors, body.kpis!.doorTypes], [2, 5, 2]);
  const json = JSON.stringify(body);
  for (const k of ["defaultPrice", "minPrice", "allowAbove", "sourceQuantity"]) assert.ok(!json.includes(k), `${k} must not enter a copy`);
  assert.deepEqual(body.quotation.lines[1].key, "row-1");
});

test("body: no finished calculation means null KPIs, not a crash", () => {
  assert.equal(buildSnapshotBody({ view: view(), header: HEADER, configSnapshot: null, calcSummary: null }).kpis, null);
});

test("hash: independent of key order, changes with any frozen figure, the header or the KPIs", () => {
  const a = buildSnapshotBody({ view: view(), header: HEADER, configSnapshot: CT as never, calcSummary: SUMMARY });
  const reordered = JSON.parse(JSON.stringify({ kpis: a.kpis, componentTypes: a.componentTypes, quotation: a.quotation, header: a.header, formatVersion: a.formatVersion }));
  assert.equal(contentHashOf(reordered), contentHashOf(a));
  assert.equal(canonicalJson({ b: 1, a: [undefined, { z: undefined, y: 2 }] }), '{"a":[null,{"y":2}],"b":1}');
  const changed = (over: Partial<QuotationRow>) => contentHashOf(buildSnapshotBody({ view: view(over), header: HEADER, configSnapshot: CT as never, calcSummary: SUMMARY }));
  assert.notEqual(changed({ validUntil: new Date("2027-01-30T00:00:00Z") }), contentHashOf(a), "renew is new content");
  assert.notEqual(changed({ discount: dec("5") }), contentHashOf(a));
  assert.notEqual(contentHashOf(buildSnapshotBody({ view: view(), header: { ...HEADER, projectName: "Renamed" }, configSnapshot: CT as never, calcSummary: SUMMARY })), contentHashOf(a));
  assert.notEqual(contentHashOf(buildSnapshotBody({ view: view(), header: HEADER, configSnapshot: CT as never, calcSummary: null })), contentHashOf(a));
});

test("revision: max + 1, starting at 1", () => {
  assert.equal(nextRevision(null), 1);
  assert.equal(nextRevision(1), 2);
  assert.equal(nextRevision(9), 10);
});

const LABELS: QuotationPdfLabels = {
  title: "QUOTATION", preparedFor: "Prepared for", issued: (d) => `Issued ${d}`, validUntil: (d) => `Valid until ${d}`, bandProject: "Project",
  bandParties: "Parties", quotationNo: "No", projectName: "Name", projectNo: "No.", location: "Location", preparedBy: "Prepared by", company: "Company",
  endClient: "End client", mainContractor: "Main Contractor", taxNo: "Tax No.", item: "Item", qty: "Qty", rate: (c) => `Rate ${c}`, amount: "Amount", packOf: (s, u) => `pack of ${s} ${u}`,
  packs: (n) => `${n} packs`, linesTotal: "Lines total", subtotal: "Subtotal", discount: (p) => (p ? `Discount ${p}%` : "Discount"),
  tax: (p) => `Tax ${p}%`, total: "Total", otherSectionTitle: "Other", footerPage: (p, t) => `${p}/${t}`,
};

test("read path: a version 1 body renders the PDF from frozen data alone, section titles from the body", () => {
  const stored = JSON.parse(JSON.stringify(buildSnapshotBody({ view: view(), header: HEADER, configSnapshot: CT as never, calcSummary: SUMMARY })));
  const { q, ctx } = snapshotPdfArgs(readSnapshotBody(stored));
  const pdf = buildQuotationPdf(q, ctx, LABELS);
  assert.deepEqual(pdf.sections.map((s) => s.title), ["Partition", "Other"]);
  assert.equal(pdf.filename, "quotation-QT-2026-0007.pdf");
  assert.ok(pdf.band.some((b) => b.rows.some((r) => r.value === "Proj")));
});

test("read path: an older body without the optional keys still reads (components default empty, KPIs null)", () => {
  const stored = JSON.parse(JSON.stringify(buildSnapshotBody({ view: view(), header: HEADER, configSnapshot: CT as never, calcSummary: SUMMARY })));
  delete stored.kpis;
  delete stored.componentTypes;
  const body = readSnapshotBody(stored);
  assert.equal(body.kpis, null);
  assert.deepEqual(body.componentTypes, []);
  assert.doesNotThrow(() => { const { q, ctx } = snapshotPdfArgs(body); buildQuotationPdf(q, ctx, LABELS); });
});

test("read path: a newer or missing formatVersion and a malformed body are refused with SnapshotFormatError", () => {
  const good = JSON.parse(JSON.stringify(buildSnapshotBody({ view: view(), header: HEADER, configSnapshot: null, calcSummary: null })));
  for (const bad of [null, [], "x", { ...good, formatVersion: SNAPSHOT_FORMAT_VERSION + 1 }, { ...good, formatVersion: undefined }, { ...good, formatVersion: 0 }, { ...good, header: undefined }, { ...good, quotation: { lines: "no" } }]) {
    assert.throws(() => readSnapshotBody(bad), SnapshotFormatError);
  }
});

// ─── the export transaction against a stub with a real lock ─────────────────────────────────────────────

/** A one-slot async mutex per row: what `SELECT ... FOR UPDATE` gives a transaction until it commits. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();
  acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    const ready = this.tail.then(() => release);
    this.tail = this.tail.then(() => next);
    return ready;
  }
}

function makeDb() {
  const lock = new Mutex();
  const snapshots: Array<Record<string, unknown>> = [];
  const events: string[] = [];
  const session = { organizationId: "o1", userId: "u1", name: "Exporter", username: "exp", isExternal: false } as never;
  /** `discountOf(txIndex)`: what the quotation row looks like to the n-th transaction after it got the lock. */
  async function run(index: number, discountOf: (i: number) => string) {
    const held: { release: (() => void) | null } = { release: null };
    const tx = {
      project: { findFirst: async () => ({ id: "p1" }), findUniqueOrThrow: async () => ({ id: "p1", name: "Proj", projectNumber: 4, projectLocation: null, endClientName: null, currency: "AED", configSnapshot: null, externalCompany: null }) },
      quotation: {
        findFirst: async () => ({ id: "q1" }),
        findUniqueOrThrow: async () => {
          events.push(`reread:${index}`);
          return row({ discount: dec(discountOf(index)) });
        },
      },
      user: { findFirst: async () => ({ name: "Ritika", username: "r" }) },
      organization: { findUnique: async () => ({ name: "Org" }) },
      projectCalculation: { findFirst: async () => null },
      quotationSnapshot: {
        findFirst: async () => [...snapshots].sort((a, b) => (b.revision as number) - (a.revision as number))[0] ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          events.push(`create:${index}`);
          if (snapshots.some((s) => s.quotationId === data.quotationId && s.revision === data.revision)) {
            throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
          }
          const stored = { id: `s${snapshots.length + 1}`, createdAt: new Date(), quotation: { createdAt: new Date("2026-12-01T00:00:00Z") }, ...data };
          snapshots.push(stored);
          return stored;
        },
      },
      $queryRaw: async (strings: TemplateStringsArray) => {
        const table = /FROM "(\w+)"/.exec(strings.join(""))?.[1] ?? "?";
        events.push(`lock:${table}:${index}`);
        if (table === "Project") return [];
        held.release = await lock.acquire();
        return [];
      },
    };
    try {
      return await exportSnapshotInTx(tx as never, session, "p1");
    } finally {
      held.release?.(); // commit: the next waiting export gets the lock only now
    }
  }
  return { run, snapshots, events };
}

test("export: two parallel exports of DIFFERENT content get distinct revisions, no unique-index error", async () => {
  const db = makeDb();
  // The row each export reads after its lock differs (a PATCH committed between them).
  const [a, b] = await Promise.all([db.run(0, (i) => (i === 0 ? "0" : "5")), db.run(1, (i) => (i === 0 ? "0" : "5"))]);
  assert.ok(a.kind === "ok" && b.kind === "ok");
  assert.deepEqual([a.created, b.created], [true, true]);
  assert.deepEqual(db.snapshots.map((s) => s.revision).sort(), [1, 2]);
  // the allocation read the latest copy only after the lock: the second create came after the first
  assert.ok(db.events.indexOf("create:0") < db.events.indexOf("reread:1"), db.events.join(","));
});

test("export: locks Project, then Quotation (the Other writes' and the project delete's order), and reads the header after the locks", async () => {
  const db = makeDb();
  await db.run(0, () => "0");
  const e = db.events;
  const lp = e.indexOf("lock:Project:0");
  const lq = e.indexOf("lock:Quotation:0");
  assert.ok(lp >= 0 && lq > lp, e.join(","));
  assert.ok(lq < e.indexOf("reread:0") && e.indexOf("reread:0") < e.indexOf("create:0"), e.join(","));
});

test("export: two parallel exports of the SAME content write one copy; the second gets it back unchanged", async () => {
  const db = makeDb();
  const [a, b] = await Promise.all([db.run(0, () => "0"), db.run(1, () => "0")]);
  assert.ok(a.kind === "ok" && b.kind === "ok");
  assert.deepEqual([a.created, b.created], [true, false]);
  assert.equal(db.snapshots.length, 1);
  assert.equal(b.snapshot.revision, 1);
});

test("export: an unchanged re-export returns the latest copy with no new row; a change makes the next revision", async () => {
  const db = makeDb();
  const first = await db.run(0, () => "0");
  const again = await db.run(1, () => "0");
  const changed = await db.run(2, () => "5");
  assert.ok(first.kind === "ok" && again.kind === "ok" && changed.kind === "ok");
  assert.deepEqual([first.created, again.created, changed.created], [true, false, true]);
  assert.deepEqual([first.snapshot.revision, again.snapshot.revision, changed.snapshot.revision], [1, 1, 2]);
  assert.equal(first.snapshot.number, "QT-2026-0007");
  assert.equal(db.snapshots[0].createdByName, "Exporter");
});

test("export: an incomplete quotation (an unpriced line) writes nothing", async () => {
  const db = makeDb();
  const tx = {
    project: { findFirst: async () => ({ id: "p1" }), findUniqueOrThrow: async () => ({ id: "p1", name: "P", projectNumber: 1, projectLocation: null, endClientName: null, currency: "AED", configSnapshot: null, externalCompany: null }) },
    quotation: { findFirst: async () => ({ id: "q1" }), findUniqueOrThrow: async () => row({ lines: [{ code: "A", name: "A", slot: "X", unit: "pieces", perUnitQuantity: 1, quantity: 1, defaultPrice: null, minPrice: null, allowAbove: null, unitPrice: null, amount: null }], subtotal: null, grandTotal: null }) },
    user: { findFirst: async () => null },
    quotationSnapshot: { create: async () => { throw new Error("must not write"); } },
    $queryRaw: async () => [],
  };
  const out = await exportSnapshotInTx(tx as never, { organizationId: "o1", userId: "u1", name: "n", username: "u", isExternal: false } as never, "p1");
  assert.deepEqual(out, { kind: "incomplete" });
  assert.equal(db.snapshots.length, 0);
});

test("export: a foreign project and a project without a quotation are refused before anything is locked", async () => {
  const session = { organizationId: "o1", userId: "u1", name: "n", username: "u", isExternal: false } as never;
  const locked: string[] = [];
  const base = { $queryRaw: async () => { locked.push("lock"); return []; } };
  const none = await exportSnapshotInTx({ ...base, project: { findFirst: async () => null } } as never, session, "p1");
  assert.deepEqual(none, { kind: "projectNotFound" });
  const noq = await exportSnapshotInTx({ ...base, project: { findFirst: async () => ({ id: "p1" }) }, quotation: { findFirst: async () => null } } as never, session, "p1");
  assert.deepEqual(noq, { kind: "noQuotation" });
  assert.equal(locked.length, 0);
});

test("parity (Stage 41 Batch 4): the PDF built from a saved copy equals the PDF built from the live view at the same moment", () => {
  const live = JSON.parse(JSON.stringify(view())) as Parameters<typeof buildQuotationPdf>[0];
  const livePdf = buildQuotationPdf(
    live,
    { orgName: HEADER.orgName, projectName: HEADER.projectName, projectNumber: HEADER.projectNumber, projectLocation: HEADER.projectLocation, preparedBy: "Ritika", company: HEADER.company, endClient: HEADER.endClient, snapshot: CT as never },
    LABELS,
  );
  const stored = JSON.parse(JSON.stringify(buildSnapshotBody({ view: view(), header: { ...HEADER, preparedBy: "Ritika" }, configSnapshot: CT as never, calcSummary: SUMMARY })));
  const { q, ctx } = snapshotPdfArgs(readSnapshotBody(stored));
  const copyPdf = buildQuotationPdf(q, ctx, LABELS);
  // footerPage is a function (same LABELS instance); everything else is data and must be identical.
  assert.deepEqual({ ...copyPdf, footerPage: undefined }, { ...livePdf, footerPage: undefined });
});

// ─── Stage 42b B3: formatVersion 2 adds header.mainContractor; version 1 copies render exactly as before ─────────

const MC = {
  name: "Al Wasl", contactName: "Rahul", phone: "+971 4", email: "r@mc.example", addressLine1: "Office 1", addressLine2: null,
  city: "Dubai", state: null, taxNumber: "100",
};

test("B3 (AC2): a new body is written as version 2 and carries the main contractor copy; the hash moves with it", () => {
  const withMc = buildSnapshotBody({ view: view(), header: { ...HEADER, mainContractor: MC }, configSnapshot: CT as never, calcSummary: null });
  assert.equal(SNAPSHOT_FORMAT_VERSION, 2);
  assert.equal(withMc.formatVersion, 2);
  assert.deepEqual(withMc.header.mainContractor, MC);
  const other = buildSnapshotBody({ view: view(), header: { ...HEADER, mainContractor: { ...MC, phone: "other" } }, configSnapshot: CT as never, calcSummary: null });
  assert.notEqual(contentHashOf(withMc), contentHashOf(other));
});

test("B3 (AC2): a stored version 1 body still reads and renders byte for byte as before (no Main Contractor row)", () => {
  const v2 = JSON.parse(JSON.stringify(buildSnapshotBody({ view: view(), header: HEADER, configSnapshot: CT as never, calcSummary: SUMMARY })));
  // exactly what Stage 41 wrote: version 1, header without the mainContractor key
  const v1 = { ...v2, formatVersion: 1 };
  delete v1.header.mainContractor;
  assert.ok(!("mainContractor" in v1.header));
  const body = readSnapshotBody(v1);
  assert.equal(body.formatVersion, 1);
  assert.deepEqual(body.header, HEADER);
  const { q, ctx } = snapshotPdfArgs(body);
  const modelV1 = buildQuotationPdf(q, ctx, LABELS);
  // the same context as the version 1 code built it (no mainContractor property) gives the identical model
  const { mainContractor: _dropped, ...legacyCtx } = ctx;
  void _dropped;
  assert.deepEqual(modelV1, buildQuotationPdf(q, legacyCtx, LABELS));
  assert.deepEqual(modelV1.band[1].rows, [{ key: "Company", value: "Arcline" }]);
  assert.equal(JSON.stringify(modelV1).includes("Main Contractor"), false);
});

test("B3: a version 2 body renders the Main Contractor row from the frozen header", () => {
  const stored = JSON.parse(JSON.stringify(buildSnapshotBody({ view: view(), header: { ...HEADER, mainContractor: MC }, configSnapshot: CT as never, calcSummary: null })));
  const { q, ctx } = snapshotPdfArgs(readSnapshotBody(stored));
  const rows = buildQuotationPdf(q, ctx, LABELS).band[1].rows;
  assert.deepEqual(rows[1], { key: "Main Contractor", value: "Al Wasl\nRahul\n+971 4\nr@mc.example\nOffice 1, Dubai\nTax No. 100" });
});
