/**
 * Unit tests for buildMaterials (Stage 24 Batch 4).
 *
 * Pure — no DB. Covers all cases from plan-b4.md's unit-test list:
 *  - door.md worked example (3-column table, width=2000, height=3000)
 *  - partition.md Scenario 1 (all 3 adjacency columns, widthMm=4000, heightMm=3000, no door)
 *  - Full-height vs transom door (doorWidthMmFullHeight behaviour)
 *  - doorConnector corner-door exclusion
 *  - Partition with no GLASS cell
 *  - MISSING_PARAM lazy semantics (tests 12–14)
 *  - Problem deduplication and exhaustiveness (tests 15–16)
 *  - Determinism (test 17)
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildMaterials } from "../../lib/materials/index";
import { ProblemCollector } from "../../lib/materials/problems";
import type { MaterialsInput } from "../../lib/materials/index";
import type { FormulaSetBody } from "../../lib/summary/types";
import type { ConfigSnapshot } from "../../lib/config-snapshot";
import type { RoomSide } from "../../lib/data/rooms";

// ─── Formula-set bodies (from door.md and partition.md) ───────────────────────

const DOOR_FORMULA_SET: FormulaSetBody = {
  schemaVersion: 2,
  slots: {
    DOOR: {
      role: "door",
      requiredParams: [
        { key: "hasFrame" }, { key: "hasLeaf" },
        { key: "frameCode" }, { key: "leafCode" },
        { key: "cornerConnBigCode" },
        { key: "cornerConnSmallFrameCode" }, { key: "cornerConnSmallLeafCode" },
        { key: "lAngleCode" }, { key: "hingeCode" },
        { key: "rubber25mmCode" },
        { key: "frameBumperGasketCode" }, { key: "frameBackGasketCode" },
        { key: "leafGlassGasket1Code" }, { key: "leafGlassGasket2Code" },
      ],
    },
  },
  formulas: [
    {
      id: "doorFrame", slot: "DOOR", grain: "CELL",
      condition: "param.hasFrame == 'Yes'",
      materialCode: "{param.frameCode}", unit: "metres",
      quantity: "(cell.widthMm + 2*cell.heightMm) / 1000",
    },
    {
      id: "doorLeaf", slot: "DOOR", grain: "CELL",
      condition: "param.hasLeaf == 'Yes'",
      materialCode: "{param.leafCode}", unit: "metres",
      quantity: "(2*(cell.widthMm + cell.heightMm)) / 1000",
    },
    {
      id: "cornerConnBig", slot: "DOOR", grain: "CELL",
      condition: "param.hasLeaf == 'Yes'",
      materialCode: "{param.cornerConnBigCode}", unit: "pieces",
      quantity: "3",
    },
    {
      id: "cornerConnSmallFrame", slot: "DOOR", grain: "CELL",
      condition: "param.hasFrame == 'Yes'",
      materialCode: "{param.cornerConnSmallFrameCode}", unit: "pieces",
      quantity: "2",
    },
    {
      id: "cornerConnSmallLeaf", slot: "DOOR", grain: "CELL",
      condition: "param.hasLeaf == 'Yes'",
      materialCode: "{param.cornerConnSmallLeafCode}", unit: "pieces",
      quantity: "1",
    },
    {
      id: "lAngle", slot: "DOOR", grain: "CELL",
      condition: "param.hasFrame == 'Yes'",
      materialCode: "{param.lAngleCode}", unit: "pieces",
      quantity: "4",
    },
    {
      id: "hinges", slot: "DOOR", grain: "CELL",
      condition: "param.hasFrame == 'Yes'",
      materialCode: "{param.hingeCode}", unit: "pieces",
      quantity: "4",
    },
    {
      id: "rubber25mm", slot: "DOOR", grain: "CELL",
      // NOTE: expr-eval uses `or` for logical OR; `||` is string concatenation in this library.
      // door.md writes `||` but the correct expr-eval operator is `or`.
      // Batch 3 seed data must use `or` here (DONE_WITH_CONCERNS flag in Batch 4 worklog).
      condition: "param.hasFrame == 'Yes' or param.hasLeaf == 'Yes'",
      materialCode: "{param.rubber25mmCode}", unit: "metres",
      quantity: "(param.hasFrame == 'Yes' ? calc.doorFrame : 0) + (param.hasLeaf == 'Yes' ? calc.doorLeaf : 0)",
    },
    {
      id: "frameBumperGasket", slot: "DOOR", grain: "CELL",
      condition: "param.hasFrame == 'Yes'",
      materialCode: "{param.frameBumperGasketCode}", unit: "metres",
      quantity: "calc.doorFrame",
    },
    {
      id: "frameBackGasket", slot: "DOOR", grain: "CELL",
      condition: "param.hasFrame == 'Yes'",
      materialCode: "{param.frameBackGasketCode}", unit: "metres",
      quantity: "(cell.heightMm * 4) / 1000",
    },
    {
      id: "leafGlassGasket1", slot: "DOOR", grain: "CELL",
      condition: "param.hasLeaf == 'Yes'",
      materialCode: "{param.leafGlassGasket1Code}", unit: "metres",
      quantity: "calc.doorLeaf",
    },
    {
      id: "leafGlassGasket2", slot: "DOOR", grain: "CELL",
      condition: "param.hasLeaf == 'Yes'",
      materialCode: "{param.leafGlassGasket2Code}", unit: "metres",
      quantity: "calc.doorLeaf",
    },
  ],
};

const GLASS_FORMULA_SET: FormulaSetBody = {
  schemaVersion: 2,
  slots: {
    GLASS: {
      role: "glass",
      requiredParams: [
        { key: "u_profile" }, { key: "i_profile" }, { key: "l_profile" },
        { key: "acousticGasketCode" }, { key: "whiteSealCode" }, { key: "woodWedgeCode" },
        { key: "lConnectorCode" }, { key: "degreeConnectorCode" }, { key: "doorConnectorCode" },
        { key: "straightConnectorCode" },
      ],
    },
  },
  formulas: [
    {
      id: "profileU", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.u_profile}", unit: "metres",
      quantity: "(partition.widthMm - partition.doorWidthMmFullHeight) / 1000",
    },
    {
      id: "profileL", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.l_profile}", unit: "metres",
      quantity: "(partition.widthMm + partition.heightMm*(partition.leftWallLike + partition.rightWallLike) - partition.doorWidthMmFullHeight) / 1000",
    },
    {
      id: "profileI", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.i_profile}", unit: "metres",
      quantity: "(partition.widthMm + partition.heightMm*(partition.leftWallLike + partition.rightWallLike) - partition.doorWidthMmFullHeight) / 1000",
    },
    {
      id: "acousticGasket", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.acousticGasketCode}", unit: "metres",
      quantity: "2*calc.profileU + calc.profileL + calc.profileI",
    },
    {
      id: "whiteSeal", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.whiteSealCode}", unit: "metres",
      quantity: "calc.profileU + calc.profileL",
    },
    {
      id: "woodWedge", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.woodWedgeCode}", unit: "metres",
      quantity: "(partition.widthMm / 1000) * 2",
    },
    {
      id: "lConnector", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.lConnectorCode}", unit: "pieces",
      quantity: "2*partition.leftWallLike + 2*partition.rightWallLike",
    },
    {
      id: "degreeConnector", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.degreeConnectorCode}", unit: "pieces",
      quantity: "partition.leftDegree + partition.rightDegree",
    },
    {
      id: "doorConnector", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.doorConnectorCode}", unit: "pieces",
      quantity: "4 * partition.nonCornerDoorCount",
    },
    {
      id: "straightConnector", slot: "GLASS", grain: "PARTITION",
      materialCode: "{param.straightConnectorCode}", unit: "pieces",
      quantity: "2*(ceil(partition.heightMm/3000) - 1) + 2*(ceil(partition.widthMm/3000) - 1)",
    },
  ],
};

// ─── Snapshot and side helpers ────────────────────────────────────────────────

function makeSnapshot(types: Array<{ id: string; code: string }>): ConfigSnapshot {
  return {
    takenAt: "2026-09-23T00:00:00.000Z",
    componentTypes: types.map(t => ({
      id: t.id,
      code: t.code,
      name: t.code,
      active: true,
      fieldsSchema: [],
      fieldOptionsConfig: {},
    })),
  };
}

const DOOR_SNAPSHOT = makeSnapshot([{ id: "ct-door", code: "DOOR" }]);
const GLASS_SNAPSHOT = makeSnapshot([{ id: "ct-glass", code: "GLASS" }]);

function plainSide(id: string): RoomSide {
  return { id, kind: "PLAIN", partitionId: null, turnDegrees: 0, lengthMm: null, label: null };
}

function partitionSide(id: string, partitionId: string): RoomSide {
  return { id, kind: "PARTITION", partitionId, turnDegrees: 0, lengthMm: null, label: null };
}

// ─── Full door config (all fields populated) ──────────────────────────────────

function doorConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hasFrame: "Yes", hasLeaf: "Yes",
    frameCode: "FRAME-001", leafCode: "LEAF-001",
    cornerConnBigCode: "CCB-001",
    cornerConnSmallFrameCode: "CCSF-001", cornerConnSmallLeafCode: "CCSL-001",
    lAngleCode: "LA-001", hingeCode: "HINGE-001",
    rubber25mmCode: "RUBBER-001",
    frameBumperGasketCode: "FBG-001", frameBackGasketCode: "FBKG-001",
    leafGlassGasket1Code: "LGG1-001", leafGlassGasket2Code: "LGG2-001",
    doorCloserCode: "DCLOSER-001", framedDoorSealCode: "FDSEAL-001",
    ...overrides,
  };
}

/** Full glass config for GLASS slot — Scenario 1 param values */
function glassConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    u_profile: "U-LUF-01", i_profile: "I-LUF-01", l_profile: "L-LUF-01",
    acousticGasketCode: "AGASK-001", whiteSealCode: "WSEAL-001", woodWedgeCode: "WWEDGE-001",
    lConnectorCode: "LCON-001", degreeConnectorCode: "DEGCON-001", doorConnectorCode: "DCON-001",
    straightConnectorCode: "STRCON-001",
    ...overrides,
  };
}

// ─── Simple input builders ────────────────────────────────────────────────────

/** Single-partition room input for DOOR CELL-grain tests. */
function makeDoorInput(
  config: Record<string, unknown>,
  design: unknown = {
    schemaVersion: 2,
    sections: [{ widthMm: 2000, cells: [{ heightMm: 3000, selectionId: "sel-door" }] }],
  },
): MaterialsInput {
  return {
    formulaSetBody: DOOR_FORMULA_SET,
    snapshot: DOOR_SNAPSHOT,
    floors: [{
      id: "f1", label: "Floor 1",
      rooms: [{
        id: "r1", label: "Room 1",
        isClosed: true,
        sides: [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")],
        partitions: [{
          id: "p1", label: "Wall 1",
          widthMm: 2000, heightMm: 3000,
          design,
        }],
      }],
    }],
    selections: [{ id: "sel-door", componentTypeId: "ct-door", config }],
  };
}

/** Single-partition room input for GLASS PARTITION-grain tests with specified adjacency. */
function makeGlassInput(
  sides: RoomSide[],
  partitions: Array<{ id: string; label: string; widthMm: number; heightMm: number; design: unknown }>,
  selections: MaterialsInput["selections"],
): MaterialsInput {
  return {
    formulaSetBody: GLASS_FORMULA_SET,
    snapshot: GLASS_SNAPSHOT,
    floors: [{
      id: "f1", label: "Floor 1",
      rooms: [{
        id: "r1", label: "Room 1",
        isClosed: true,
        sides,
        partitions,
      }],
    }],
    selections,
  };
}

/** Build a 4-section all-GLASS design (4000mm wide, 3000mm tall). */
function glassDesign4Panel(): unknown {
  return {
    schemaVersion: 2,
    sections: [
      { widthMm: 1000, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1000, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1000, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1000, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
    ],
  };
}

/** Extract requirement from rawLines by formulaId. Returns undefined if not found. */
function req(lines: { formulaId: string; requirement: number; unit: string }[], formulaId: string) {
  return lines.find(l => l.formulaId === formulaId)?.requirement;
}

// ─── Door worked example (door.md 3-column table, width=2000, height=3000) ───

describe("door.md worked example — frame + leaf", () => {
  const input = makeDoorInput(doorConfig());
  const result = buildMaterials(input);
  const lines = result.rawLines;

  test("doorFrame = 8m", () => assert.equal(req(lines, "doorFrame"), 8));
  test("doorLeaf = 10m", () => assert.equal(req(lines, "doorLeaf"), 10));
  test("cornerConnBig = 3 pcs", () => assert.equal(req(lines, "cornerConnBig"), 3));
  test("cornerConnSmallFrame = 2 pcs", () => assert.equal(req(lines, "cornerConnSmallFrame"), 2));
  test("cornerConnSmallLeaf = 1 pc", () => assert.equal(req(lines, "cornerConnSmallLeaf"), 1));
  test("lAngle = 4 pcs", () => assert.equal(req(lines, "lAngle"), 4));
  test("hinges = 4 pcs", () => assert.equal(req(lines, "hinges"), 4));
  test("rubber25mm = 18m (frame+leaf)", () => assert.equal(req(lines, "rubber25mm"), 18));
  test("frameBumperGasket = 8m", () => assert.equal(req(lines, "frameBumperGasket"), 8));
  test("frameBackGasket = 12m", () => assert.equal(req(lines, "frameBackGasket"), 12));
  test("leafGlassGasket1 = 10m", () => assert.equal(req(lines, "leafGlassGasket1"), 10));
  test("leafGlassGasket2 = 10m", () => assert.equal(req(lines, "leafGlassGasket2"), 10));
  test("no problems", () => assert.equal(result.collector.hasAny(), false));
});

describe("door.md worked example — frame only (hasLeaf=No)", () => {
  const input = makeDoorInput(doorConfig({ hasLeaf: "No" }));
  const result = buildMaterials(input);
  const lines = result.rawLines;

  test("doorFrame = 8m", () => assert.equal(req(lines, "doorFrame"), 8));
  test("doorLeaf not fired", () => assert.equal(req(lines, "doorLeaf"), undefined));
  test("cornerConnSmallFrame = 2 pcs", () => assert.equal(req(lines, "cornerConnSmallFrame"), 2));
  test("cornerConnBig not fired", () => assert.equal(req(lines, "cornerConnBig"), undefined));
  test("cornerConnSmallLeaf not fired", () => assert.equal(req(lines, "cornerConnSmallLeaf"), undefined));
  test("lAngle = 4 pcs", () => assert.equal(req(lines, "lAngle"), 4));
  test("hinges = 4 pcs", () => assert.equal(req(lines, "hinges"), 4));
  // rubber25mm conditional calc re-check (test 4): frame-only → 8m (reads calc.doorFrame=8, not NaN)
  test("rubber25mm = 8m (frame only)", () => assert.equal(req(lines, "rubber25mm"), 8));
  test("frameBumperGasket = 8m", () => assert.equal(req(lines, "frameBumperGasket"), 8));
  test("frameBackGasket = 12m", () => assert.equal(req(lines, "frameBackGasket"), 12));
  test("leafGlassGasket1 not fired", () => assert.equal(req(lines, "leafGlassGasket1"), undefined));
  test("leafGlassGasket2 not fired", () => assert.equal(req(lines, "leafGlassGasket2"), undefined));
  test("no problems", () => assert.equal(result.collector.hasAny(), false));
});

describe("door.md worked example — neither (hasFrame=No, hasLeaf=No)", () => {
  const input = makeDoorInput(doorConfig({ hasFrame: "No", hasLeaf: "No" }));
  const result = buildMaterials(input);

  test("no lines at all", () => assert.equal(result.rawLines.length, 0));
  test("no problems", () => assert.equal(result.collector.hasAny(), false));
});

// ─── partition.md Scenario 1 (widthMm=4000, heightMm=3000, no door, 3 adjacency columns) ───

describe("partition Scenario 1 — wall/wall (leftWallLike=1, rightWallLike=1)", () => {
  // Sides: PLAIN, p1, PLAIN — both ends wall
  const sides: RoomSide[] = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
  const input = makeGlassInput(
    sides,
    [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() }],
    [{ id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() }],
  );
  const result = buildMaterials(input);
  const lines = result.rawLines;

  test("profileU = 4m", () => assert.equal(req(lines, "profileU"), 4));
  test("profileL = 10m", () => assert.equal(req(lines, "profileL"), 10));
  test("profileI = 10m", () => assert.equal(req(lines, "profileI"), 10));
  test("acousticGasket = 28m", () => assert.equal(req(lines, "acousticGasket"), 28));
  test("whiteSeal = 14m", () => assert.equal(req(lines, "whiteSeal"), 14));
  test("woodWedge = 8m", () => assert.equal(req(lines, "woodWedge"), 8));
  test("lConnector = 4", () => assert.equal(req(lines, "lConnector"), 4));
  test("degreeConnector = 0", () => assert.equal(req(lines, "degreeConnector"), 0));
  test("doorConnector = 0", () => assert.equal(req(lines, "doorConnector"), 0));
  test("straightConnector = 2", () => assert.equal(req(lines, "straightConnector"), 2));
  test("no problems", () => assert.equal(result.collector.hasAny(), false));
});

describe("partition Scenario 1 — wall/partition (leftWallLike=1, rightWallLike=0, rightDegree=1)", () => {
  // Room: PLAIN, p1, p2. p1's right neighbor is p2 (glass); p2's left neighbor is p1 (glass).
  // p1: leftWallLike=1, rightWallLike=0, rightDegree=1
  const sides: RoomSide[] = [
    plainSide("s0"),
    partitionSide("s1", "p1"),
    partitionSide("s2", "p2"),
  ];
  // Both partitions have the same all-glass design
  const input = makeGlassInput(
    sides,
    [
      { id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() },
      { id: "p2", label: "Wall 2", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() },
    ],
    [{ id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() }],
  );
  const result = buildMaterials(input);
  // Filter to p1's lines only
  const p1Lines = result.rawLines.filter(l => l.partitionId === "p1");

  test("p1: profileU = 4m", () => assert.equal(req(p1Lines, "profileU"), 4));
  test("p1: profileL = 7m", () => assert.equal(req(p1Lines, "profileL"), 7));
  test("p1: profileI = 7m", () => assert.equal(req(p1Lines, "profileI"), 7));
  test("p1: acousticGasket = 22m", () => assert.equal(req(p1Lines, "acousticGasket"), 22));
  test("p1: whiteSeal = 11m", () => assert.equal(req(p1Lines, "whiteSeal"), 11));
  test("p1: lConnector = 2", () => assert.equal(req(p1Lines, "lConnector"), 2));
  test("p1: degreeConnector = 1", () => assert.equal(req(p1Lines, "degreeConnector"), 1));
  test("no problems", () => assert.equal(result.collector.hasAny(), false));
});

describe("partition Scenario 1 — partition/partition (leftDegree=1, rightDegree=1)", () => {
  // Room: p1, p2, p3 (closed). p2 has both neighbors as partitions with glass ends.
  const sides: RoomSide[] = [
    partitionSide("s0", "p1"),
    partitionSide("s1", "p2"),
    partitionSide("s2", "p3"),
  ];
  const input = makeGlassInput(
    sides,
    [
      { id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() },
      { id: "p2", label: "Wall 2", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() },
      { id: "p3", label: "Wall 3", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() },
    ],
    [{ id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() }],
  );
  const result = buildMaterials(input);
  const p2Lines = result.rawLines.filter(l => l.partitionId === "p2");

  test("p2: profileU = 4m", () => assert.equal(req(p2Lines, "profileU"), 4));
  test("p2: profileL = 4m", () => assert.equal(req(p2Lines, "profileL"), 4));
  test("p2: profileI = 4m", () => assert.equal(req(p2Lines, "profileI"), 4));
  test("p2: acousticGasket = 16m", () => assert.equal(req(p2Lines, "acousticGasket"), 16));
  test("p2: whiteSeal = 8m", () => assert.equal(req(p2Lines, "whiteSeal"), 8));
  test("p2: lConnector = 0", () => assert.equal(req(p2Lines, "lConnector"), 0));
  test("p2: degreeConnector = 2", () => assert.equal(req(p2Lines, "degreeConnector"), 2));
  test("no problems", () => assert.equal(result.collector.hasAny(), false));
});

// ─── Full-height vs transom door (test 8 and 9) ───────────────────────────────

describe("profileU: full-height door reduces doorWidthMmFullHeight", () => {
  // Partition: 4m wide, 3m tall. One section has a full-height door (900mm wide).
  // profileU = (4000 - 900) / 1000 = 3.1m
  const sides: RoomSide[] = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
  const design: unknown = {
    schemaVersion: 2,
    sections: [
      { widthMm: 900, cells: [{ heightMm: 3000, selectionId: "sel-door" }] },
      { widthMm: 1100, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1000, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1000, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
    ],
  };
  const input: MaterialsInput = {
    formulaSetBody: GLASS_FORMULA_SET,
    snapshot: makeSnapshot([{ id: "ct-glass", code: "GLASS" }, { id: "ct-door", code: "DOOR" }]),
    floors: [{
      id: "f1", label: "Floor 1",
      rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design }] }],
    }],
    selections: [
      { id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() },
      { id: "sel-door", componentTypeId: "ct-door", config: doorConfig() },
    ],
  };
  const result = buildMaterials(input);
  const p1Lines = result.rawLines.filter(l => l.partitionId === "p1");

  test("profileU = 3.1m (full-height door reduces it)", () => assert.equal(req(p1Lines, "profileU"), 3.1));
});

describe("profileU: transom door does NOT reduce doorWidthMmFullHeight", () => {
  // Partition: 4m wide, 3m tall. One section has a transom door (900mm wide, 2000mm tall).
  // The section has a glass transom above (1000mm) and the door below (2000mm).
  // doorWidthMmFullHeight = 0 (door cell heightMm=2000 ≠ partition heightMm=3000)
  // profileU = (4000 - 0) / 1000 = 4m
  const sides: RoomSide[] = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
  const design: unknown = {
    schemaVersion: 2,
    sections: [
      {
        widthMm: 900,
        cells: [
          { heightMm: 1000, selectionId: "sel-glass" }, // transom above
          { heightMm: 2000, selectionId: "sel-door" },  // door below
        ],
      },
      { widthMm: 1033, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1033, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1034, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
    ],
  };
  const input: MaterialsInput = {
    formulaSetBody: GLASS_FORMULA_SET,
    snapshot: makeSnapshot([{ id: "ct-glass", code: "GLASS" }, { id: "ct-door", code: "DOOR" }]),
    floors: [{
      id: "f1", label: "Floor 1",
      rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design }] }],
    }],
    selections: [
      { id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() },
      { id: "sel-door", componentTypeId: "ct-door", config: doorConfig() },
    ],
  };
  const result = buildMaterials(input);
  const p1Lines = result.rawLines.filter(l => l.partitionId === "p1");

  test("profileU = 4m (transom door unchanged)", () => assert.equal(req(p1Lines, "profileU"), 4));
});

// ─── cloisons formula set v2: no L/I profile or white seal above a transom door (2026-10-02) ─────
// v2 differs from v1 only in profileL/profileI, which subtract partition.doorWidthMm (every door)
// instead of partition.doorWidthMmFullHeight. Pure formula change — no code path differs.

const V2_QUANTITY =
  "(partition.widthMm + partition.heightMm*(partition.leftWallLike + partition.rightWallLike) - partition.doorWidthMm) / 1000";
const GLASS_FORMULA_SET_V2: FormulaSetBody = {
  ...GLASS_FORMULA_SET,
  formulas: (GLASS_FORMULA_SET.formulas ?? []).map(f =>
    f.id === "profileL" || f.id === "profileI" ? { ...f, quantity: V2_QUANTITY } : f,
  ),
};

describe("formula set v2: transom door removes L/I (and so white seal / gasket)", () => {
  // 4m × 3m partition, wall on both ends (leftWallLike = rightWallLike = 1), one 900mm transom door
  // (2000mm door under a 1000mm panel) plus glass. U = 4 (transom doesn't reduce it).
  // v1: L = I = (4000 + 3000*2 - 0)/1000 = 10   → whiteSeal 14, gasket 28
  // v2: L = I = (4000 + 3000*2 - 900)/1000 = 9.1 → whiteSeal 13.1, gasket 26.2
  const sides: RoomSide[] = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
  const design: unknown = {
    schemaVersion: 2,
    sections: [
      { widthMm: 1033, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      {
        widthMm: 900,
        cells: [
          { heightMm: 1000, selectionId: "sel-glass" },
          { heightMm: 2000, selectionId: "sel-door" },
        ],
      },
      { widthMm: 1033, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1034, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
    ],
  };
  function run(body: FormulaSetBody) {
    const input: MaterialsInput = {
      formulaSetBody: body,
      snapshot: makeSnapshot([{ id: "ct-glass", code: "GLASS" }, { id: "ct-door", code: "DOOR" }]),
      floors: [{
        id: "f1", label: "Floor 1",
        rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design }] }],
      }],
      selections: [
        { id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() },
        { id: "sel-door", componentTypeId: "ct-door", config: doorConfig() },
      ],
    };
    return buildMaterials(input).rawLines.filter(l => l.partitionId === "p1");
  }

  const v1 = run(GLASS_FORMULA_SET);
  const v2 = run(GLASS_FORMULA_SET_V2);

  test("v1 baseline: transom door leaves L/I untouched", () => {
    assert.equal(req(v1, "profileL"), 10);
    assert.equal(req(v1, "whiteSeal"), 14);
  });
  test("v2: profileL and profileI drop by the transom door width", () => {
    assert.equal(req(v2, "profileL"), 9.1);
    assert.equal(req(v2, "profileI"), 9.1);
  });
  test("v2: profileU unchanged", () => assert.equal(req(v2, "profileU"), 4));
  test("v2: white seal (U + L) = 13.1", () => assert.equal(req(v2, "whiteSeal"), 13.1));
  test("v2: acoustic gasket (2U + L + I) = 26.2", () => assert.equal(req(v2, "acousticGasket"), 26.2));
});

// ─── doorConnector corner-door exclusion (test 10) ───────────────────────────

describe("doorConnector excludes corner door (test 10)", () => {
  // Partition with left end = DOOR (corner door). No other doors.
  // nonCornerDoorCount = doorCount - leftEndIsDoor - rightEndIsDoor = 1 - 1 - 0 = 0
  // doorConnector = 4 * 0 = 0
  const sides: RoomSide[] = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
  const design: unknown = {
    schemaVersion: 2,
    sections: [
      { widthMm: 900, cells: [{ heightMm: 3000, selectionId: "sel-door" }] },   // corner door on left
      { widthMm: 1033, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1033, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
      { widthMm: 1034, cells: [{ heightMm: 3000, selectionId: "sel-glass" }] },
    ],
  };
  const input: MaterialsInput = {
    formulaSetBody: GLASS_FORMULA_SET,
    snapshot: makeSnapshot([{ id: "ct-glass", code: "GLASS" }, { id: "ct-door", code: "DOOR" }]),
    floors: [{
      id: "f1", label: "Floor 1",
      rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design }] }],
    }],
    selections: [
      { id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() },
      { id: "sel-door", componentTypeId: "ct-door", config: doorConfig() },
    ],
  };
  const result = buildMaterials(input);
  const p1Lines = result.rawLines.filter(l => l.partitionId === "p1");

  test("doorConnector = 0 (corner door excluded)", () => assert.equal(req(p1Lines, "doorConnector"), 0));
});

// ─── Partition with no GLASS cell (test 11) ───────────────────────────────────

describe("partition with no GLASS cell fires no PARTITION-grain GLASS formula", () => {
  // A partition with only DOOR cells — GLASS PARTITION-grain formulas should not fire
  const sides: RoomSide[] = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
  const design: unknown = {
    schemaVersion: 2,
    sections: [{ widthMm: 2000, cells: [{ heightMm: 3000, selectionId: "sel-door" }] }],
  };
  const input: MaterialsInput = {
    formulaSetBody: GLASS_FORMULA_SET,
    snapshot: makeSnapshot([{ id: "ct-door", code: "DOOR" }]),
    floors: [{
      id: "f1", label: "Floor 1",
      rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: [{ id: "p1", label: "Wall 1", widthMm: 2000, heightMm: 3000, design }] }],
    }],
    selections: [{ id: "sel-door", componentTypeId: "ct-door", config: doorConfig() }],
  };
  const result = buildMaterials(input);

  test("no GLASS PARTITION-grain lines emitted", () => assert.equal(result.rawLines.length, 0));
  test("no problems", () => assert.equal(result.collector.hasAny(), false));
});

// ─── MISSING_PARAM tests (decision 10b) ──────────────────────────────────────

describe("MISSING_PARAM — test 12: blank materialCode param → MISSING_PARAM, no line", () => {
  // frameCode is blank → MISSING_PARAM for "frameCode" recorded; doorFrame line not emitted
  const input = makeDoorInput(doorConfig({ frameCode: "" }));
  const result = buildMaterials(input);

  test("doorFrame line is not emitted (blank frameCode)", () => {
    assert.equal(result.rawLines.find(l => l.formulaId === "doorFrame"), undefined);
  });
  test("MISSING_PARAM problem recorded for frameCode", () => {
    const report = result.collector.report();
    const mp = report.problems.find(p => p.kind === "MISSING_PARAM" && p.locus?.fieldKey === "frameCode");
    assert.ok(mp, "expected a MISSING_PARAM problem for frameCode");
  });
});

describe("MISSING_PARAM — test 13: hasFrame='No', blank frameCode → zero problems", () => {
  // hasFrame='No' → doorFrame condition false → frameCode never dereferenced → no problems
  const input = makeDoorInput(doorConfig({ hasFrame: "No", hasLeaf: "No", frameCode: "" }));
  const result = buildMaterials(input);

  test("no lines", () => assert.equal(result.rawLines.length, 0));
  test("zero MISSING_PARAM problems", () => {
    const report = result.collector.report();
    const mp = report.problems.filter(p => p.kind === "MISSING_PARAM");
    assert.equal(mp.length, 0);
  });
});

describe("MISSING_PARAM — test 14: blank hasFrame → MISSING_PARAM naming 'hasFrame'", () => {
  // hasFrame is blank → condition reads it (proxy returns "", records MISSING_PARAM for hasFrame)
  // condition `"" == 'Yes'` = false → formula skipped
  const input = makeDoorInput(doorConfig({ hasFrame: "" }));
  const result = buildMaterials(input);

  test("MISSING_PARAM recorded for hasFrame", () => {
    const report = result.collector.report();
    const mp = report.problems.find(p => p.kind === "MISSING_PARAM" && p.locus?.fieldKey === "hasFrame");
    assert.ok(mp, "expected a MISSING_PARAM problem naming hasFrame");
  });
});

describe("MISSING_PARAM — Stage 34 AC4: message names room/wall/saved component by label, never by id", () => {
  const input = makeDoorInput(doorConfig({ frameCode: "" }));
  input.selections = [{ id: "sel-door", label: "Main Door", componentTypeId: "ct-door", config: doorConfig({ frameCode: "" }) }];
  const mp = buildMaterials(input).collector.report().problems.find(p => p.kind === "MISSING_PARAM" && p.locus?.fieldKey === "frameCode");

  test("message uses Room/wall/component labels and carries no id", () => {
    assert.ok(mp);
    assert.match(mp.message, /Room "Room 1", wall "Wall 1"/);
    assert.match(mp.message, /"Main Door"/);
    assert.doesNotMatch(mp.message, /sel-door|p1|r1/);
  });
  test("the ids stay in the locus", () => {
    assert.equal(mp!.locus?.selectionId, "sel-door");
    assert.equal(mp!.locus?.partitionId, "p1");
  });
});

// ─── Deduplication and exhaustiveness (tests 15–16) ──────────────────────────

describe("MISSING_PARAM deduplication — test 15: three cells same blank field → occurrenceCount=3", () => {
  // Three cells all pointing to the same DOOR selection with blank hasFrame.
  // All three deduplicate to the same problem → occurrenceCount=3.
  const input: MaterialsInput = {
    formulaSetBody: DOOR_FORMULA_SET,
    snapshot: DOOR_SNAPSHOT,
    floors: [{
      id: "f1", label: "Floor 1",
      rooms: [{
        id: "r1", label: "Room 1",
        isClosed: true,
        sides: [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")],
        partitions: [{
          id: "p1", label: "Wall 1",
          widthMm: 6000, heightMm: 3000,
          design: {
            schemaVersion: 2,
            sections: [
              { widthMm: 2000, cells: [{ heightMm: 3000, selectionId: "sel-door" }] },
              { widthMm: 2000, cells: [{ heightMm: 3000, selectionId: "sel-door" }] },
              { widthMm: 2000, cells: [{ heightMm: 3000, selectionId: "sel-door" }] },
            ],
          },
        }],
      }],
    }],
    selections: [{ id: "sel-door", componentTypeId: "ct-door", config: doorConfig({ hasFrame: "" }) }],
  };
  const result = buildMaterials(input);
  const report = result.collector.report();
  const mp = report.problems.filter(p => p.kind === "MISSING_PARAM" && p.locus?.fieldKey === "hasFrame");

  test("exactly one deduplicated MISSING_PARAM problem for hasFrame", () => {
    assert.equal(mp.length, 1);
  });
  test("occurrenceCount = 3 (three cells, same selection, same blank field)", () => {
    assert.equal(mp[0]?.occurrenceCount, 3);
  });
});

describe("problem exhaustiveness — test 16: two blank fields + non-finite quantity → all three problems", () => {
  // Two blank fields (hasFrame, hasLeaf) + a formula with non-finite quantity (inject via a fake formula set)
  // Use a formula set where one formula divides by zero (quantity = "0/0") — unconditional
  const nonFiniteFormulaSet: FormulaSetBody = {
    schemaVersion: 2,
    slots: {
      DOOR: {
        role: "door",
        requiredParams: [{ key: "hasFrame" }, { key: "hasLeaf" }, { key: "frameCode" }],
      },
    },
    formulas: [
      // Formula 1: blank param read in materialCode (hasFrame is blank)
      {
        id: "f1", slot: "DOOR", grain: "CELL",
        materialCode: "{param.hasFrame}", unit: "metres",
        quantity: "1",
      },
      // Formula 2: blank param read in materialCode (hasLeaf is blank)
      {
        id: "f2", slot: "DOOR", grain: "CELL",
        materialCode: "{param.hasLeaf}", unit: "metres",
        quantity: "1",
      },
      // Formula 3: non-finite quantity
      {
        id: "f3", slot: "DOOR", grain: "CELL",
        materialCode: "{param.frameCode}", unit: "metres",
        quantity: "0/0",
      },
    ],
  };
  const input = makeDoorInput({ hasFrame: "", hasLeaf: "", frameCode: "FRAME-001" }, {
    schemaVersion: 2,
    sections: [{ widthMm: 2000, cells: [{ heightMm: 3000, selectionId: "sel-door" }] }],
  });
  const inputPatched: MaterialsInput = { ...input, formulaSetBody: nonFiniteFormulaSet };
  const result = buildMaterials(inputPatched);
  const report = result.collector.report();

  test("MISSING_PARAM for hasFrame recorded", () => {
    assert.ok(report.problems.find(p => p.kind === "MISSING_PARAM" && p.locus?.fieldKey === "hasFrame"));
  });
  test("MISSING_PARAM for hasLeaf recorded", () => {
    assert.ok(report.problems.find(p => p.kind === "MISSING_PARAM" && p.locus?.fieldKey === "hasLeaf"));
  });
  test("NON_FINITE_QUANTITY recorded", () => {
    assert.ok(report.problems.find(p => p.kind === "NON_FINITE_QUANTITY"));
  });
  test("all three problems collected (not short-circuited)", () => {
    assert.equal(report.problems.length, 3);
  });
});

// ─── Determinism (test 17) ────────────────────────────────────────────────────

describe("determinism", () => {
  test("same input twice → identical rawLines order and collector.report()", () => {
    const input = makeDoorInput(doorConfig());
    const r1 = buildMaterials(input);
    const r2 = buildMaterials(input);

    assert.deepEqual(
      r1.rawLines.map(l => `${l.formulaId}:${l.code}:${l.requirement}:${l.unit}`),
      r2.rawLines.map(l => `${l.formulaId}:${l.code}:${l.requirement}:${l.unit}`),
    );
    assert.deepEqual(r1.collector.report(), r2.collector.report());
  });
});

// ─── Bug-fix tests (review-b4-1 findings) ────────────────────────────────────

describe("IMPORTANT #2 — condition that throws records a FORMULA_SET problem, not a silent skip", () => {
  // A typo'd namespace ("parm" instead of "param") causes expr-eval to throw.
  // Before the fix: caught → null → isConditionTrue(null)=false → formula silently skipped.
  // After the fix: caught → onThrow callback → NON_FINITE_QUANTITY recorded → formula skipped with problem.
  const throwingFormulaSet: FormulaSetBody = {
    schemaVersion: 2,
    slots: {
      DOOR: {
        role: "door",
        requiredParams: [{ key: "hasFrame" }, { key: "frameCode" }],
      },
    },
    formulas: [
      {
        id: "doorFrame",
        slot: "DOOR", grain: "CELL",
        // "parm" is not a valid scope variable — expr-eval will throw "undefined variable: parm"
        condition: "parm.hasFrame == 'Yes'",
        materialCode: "{param.frameCode}", unit: "metres",
        quantity: "1",
      },
    ],
  };
  const input = makeDoorInput(doorConfig());
  const inputPatched: MaterialsInput = { ...input, formulaSetBody: throwingFormulaSet };
  const result = buildMaterials(inputPatched);
  const report = result.collector.report();

  test("formula with throwing condition is skipped (no line emitted)", () => {
    assert.equal(result.rawLines.find(l => l.formulaId === "doorFrame"), undefined);
  });
  test("NON_FINITE_QUANTITY problem recorded naming the formula id", () => {
    const p = report.problems.find(p => p.kind === "NON_FINITE_QUANTITY" && p.locus?.formulaId === "doorFrame");
    assert.ok(p, `expected NON_FINITE_QUANTITY for doorFrame; got: ${JSON.stringify(report.problems)}`);
  });
  test("problem scope is FORMULA_SET", () => {
    const p = report.problems.find(p => p.kind === "NON_FINITE_QUANTITY" && p.locus?.formulaId === "doorFrame");
    assert.equal(p?.scope, "FORMULA_SET");
  });
});

describe("IMPORTANT #3 — arithmetic on missing calc.* yields NON_FINITE_QUANTITY, not a 0-quantity line", () => {
  // "calc.nonexistent" is undefined in the scope; expr-eval's "2*calc.nonexistent" returns null.
  // Before the fix: Number(null)=0 → finite → silent zero-quantity line emitted.
  // After the fix: null result → NaN → NON_FINITE_QUANTITY recorded.
  const missingCalcFormulaSet: FormulaSetBody = {
    schemaVersion: 2,
    slots: {
      DOOR: {
        role: "door",
        requiredParams: [{ key: "frameCode" }],
      },
    },
    formulas: [
      {
        id: "derived",
        slot: "DOOR", grain: "CELL",
        materialCode: "{param.frameCode}", unit: "metres",
        // "calc.nonexistent" is not a prior formula id → undefined in scope
        // expr-eval: 2 * undefined → null (not NaN); Number(null)=0 was the silent bug
        quantity: "2 * calc.nonexistent",
      },
    ],
  };
  const input = makeDoorInput(doorConfig());
  const inputPatched: MaterialsInput = { ...input, formulaSetBody: missingCalcFormulaSet };
  const result = buildMaterials(inputPatched);
  const report = result.collector.report();

  test("no line emitted for formula with missing calc.*", () => {
    assert.equal(result.rawLines.find(l => l.formulaId === "derived"), undefined);
  });
  test("NON_FINITE_QUANTITY problem recorded (not a 0-quantity line)", () => {
    const p = report.problems.find(p => p.kind === "NON_FINITE_QUANTITY" && p.locus?.formulaId === "derived");
    assert.ok(p, `expected NON_FINITE_QUANTITY for derived; got: ${JSON.stringify(report.problems)}`);
  });
});

// ─── PARTITION-grain onThrow (review-b4-2 MINOR) ────────────────────────────
// Covers the PARTITION pass's condition-throw wiring (review-b4-2 noted both
// prior throw tests were CELL-grain only).

describe("PARTITION-grain — condition that throws records a FORMULA_SET problem", () => {
  // A PARTITION-grain formula whose condition contains "parm" (typo; undefined variable in
  // expr-eval). Before the fix this would be a silent skip. After the fix it must produce a
  // NON_FINITE_QUANTITY problem with scope FORMULA_SET.
  const throwingPartitionFormulaSet: FormulaSetBody = {
    schemaVersion: 2,
    slots: {
      GLASS: {
        role: "glass",
        requiredParams: [{ key: "u_profile" }],
      },
    },
    formulas: [
      {
        id: "profileU",
        slot: "GLASS",
        grain: "PARTITION",
        // "parm" is not defined in the scope → expr-eval will throw "undefined variable: parm"
        condition: "parm.u_profile == 'Yes'",
        materialCode: "{param.u_profile}",
        unit: "metres",
        quantity: "partition.widthMm / 1000",
      },
    ],
  };

  const sides: RoomSide[] = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
  const input: MaterialsInput = {
    formulaSetBody: throwingPartitionFormulaSet,
    snapshot: makeSnapshot([{ id: "ct-glass", code: "GLASS" }]),
    floors: [{
      id: "f1", label: "Floor 1",
      rooms: [{
        id: "r1", label: "Room 1",
        isClosed: true,
        sides,
        partitions: [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() }],
      }],
    }],
    selections: [{ id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() }],
  };
  const result = buildMaterials(input);
  const report = result.collector.report();

  test("PARTITION-grain formula with throwing condition is skipped (no line emitted)", () => {
    assert.equal(result.rawLines.find(l => l.formulaId === "profileU"), undefined);
  });
  test("PARTITION-grain: NON_FINITE_QUANTITY problem recorded naming the formula id", () => {
    const p = report.problems.find(p => p.kind === "NON_FINITE_QUANTITY" && p.locus?.formulaId === "profileU");
    assert.ok(p, `expected NON_FINITE_QUANTITY for PARTITION-grain profileU; got: ${JSON.stringify(report.problems)}`);
  });
  test("PARTITION-grain: problem scope is FORMULA_SET", () => {
    const p = report.problems.find(p => p.kind === "NON_FINITE_QUANTITY" && p.locus?.formulaId === "profileU");
    assert.equal(p?.scope, "FORMULA_SET");
  });
  test("PARTITION-grain: problem locus includes partitionId", () => {
    const p = report.problems.find(p => p.kind === "NON_FINITE_QUANTITY" && p.locus?.formulaId === "profileU");
    assert.equal(p?.locus?.partitionId, "p1");
  });
});

// ─── v1 fast-path ─────────────────────────────────────────────────────────────

describe("v1 fast-path", () => {
  test("v1 formula set returns empty rawLines and empty byRoom lines", () => {
    const v1Input: MaterialsInput = {
      formulaSetBody: { schemaVersion: 1, slots: { GLASS: { role: "glass" } } },
      snapshot: GLASS_SNAPSHOT,
      floors: [{
        id: "f1", label: "Floor 1",
        rooms: [{
          id: "r1", label: "Room 1",
          isClosed: true,
          sides: [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")],
          partitions: [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() }],
        }],
      }],
      selections: [{ id: "sel-glass", componentTypeId: "ct-glass", config: glassConfig() }],
    };
    const result = buildMaterials(v1Input);
    assert.equal(result.rawLines.length, 0);
    // v1 fast-path returns byRoom: [] (not per-room empty entries) to match Stage 23's prior behavior
    // (formula-engine.md + stage-24.md step 6: "v1 must be byte-identical to Stage 23 which wrote []").
    assert.deepEqual(result.byRoom, []);
    assert.equal(result.collector.hasAny(), false);
  });
});

// ─── Stage 35 (formula-engine.md rule 8): hidden fields are absent; HIDDEN_PARAM for a FIRING formula ──────────

const dd = (key: string, showWhen?: { field: string; in: string[] }) => ({
  key, label: key, type: "dropdown", required: true, basic: false, ...(showWhen ? { showWhen } : {}),
});
const snapshotWith = (id: string, code: string, fieldsSchema: unknown[]): ConfigSnapshot => ({
  takenAt: "2026-11-14T00:00:00.000Z",
  componentTypes: [{ id, code, name: code, active: true, fieldsSchema: fieldsSchema as never, fieldOptionsConfig: {} }],
});
const hiddenProblems = (r: ReturnType<typeof buildMaterials>) => r.collector.report().problems.filter(p => p.kind === "HIDDEN_PARAM");

describe("Stage 35 rule 8 — leaf fields hidden when hasLeaf = No", () => {
  const snapshot = snapshotWith("ct-door", "DOOR", [
    dd("hasFrame"), dd("hasLeaf"), dd("frameCode"),
    dd("leafCode", { field: "hasLeaf", in: ["Yes"] }),
    dd("leafGlassGasket1Code", { field: "hasLeaf", in: ["Yes"] }),
  ]);
  const run = (config: Record<string, unknown>) => buildMaterials({ ...makeDoorInput(config), snapshot });

  test("hasLeaf=No with blank hidden leaf codes: same lines as before, no MISSING_PARAM, no HIDDEN_PARAM", () => {
    const r = run(doorConfig({ hasLeaf: "No", leafCode: "", leafGlassGasket1Code: null }));
    assert.equal(r.collector.hasAny(), false);
    assert.equal(r.rawLines.find(l => l.formulaId === "doorLeaf"), undefined);
    assert.equal(req(r.rawLines, "doorFrame"), 8);
  });

  test("a stale hidden value is ignored (no line, no problem)", () => {
    const r = run(doorConfig({ hasLeaf: "No", leafCode: "STALE-LEAF" }));
    assert.equal(r.collector.hasAny(), false);
    assert.ok(!r.rawLines.some(l => l.code === "STALE-LEAF"));
  });

  test("hasLeaf=Yes: the leaf fields are visible and bill as today; a blank visible one is still MISSING_PARAM", () => {
    const ok = run(doorConfig({ hasLeaf: "Yes" }));
    assert.equal(ok.collector.hasAny(), false);
    assert.equal(req(ok.rawLines, "doorLeaf"), 10);
    const blank = run(doorConfig({ hasLeaf: "Yes", leafCode: "" }));
    assert.ok(blank.collector.report().problems.some(p => p.kind === "MISSING_PARAM" && p.locus?.fieldKey === "leafCode"));
    assert.equal(hiddenProblems(blank).length, 0);
  });
});

describe("Stage 35 rule 8 — HIDDEN_PARAM only when the formula fires (CELL grain)", () => {
  // authoring mismatch: doorFrame fires on hasFrame, but frameCode is gated on hasLeaf = Yes
  const snapshot = snapshotWith("ct-door", "DOOR", [
    dd("hasFrame"), dd("hasLeaf"), dd("frameCode", { field: "hasLeaf", in: ["Yes"] }),
  ]);
  const run = (config: Record<string, unknown>) => {
    const input = makeDoorInput(config);
    input.selections = [{ id: "sel-door", label: "Main Door", componentTypeId: "ct-door", config }];
    return buildMaterials({ ...input, snapshot });
  };

  test("firing formula reads a hidden field: exactly one HIDDEN_PARAM, FORMULA_SET, naming formula + field; never MISSING_PARAM", () => {
    const r = run(doorConfig({ hasLeaf: "No", frameCode: "STALE-FRAME" }));
    const hp = hiddenProblems(r);
    assert.equal(hp.length, 1);
    assert.equal(hp[0].scope, "FORMULA_SET");
    assert.equal(hp[0].locus?.formulaId, "doorFrame");
    assert.equal(hp[0].locus?.fieldKey, "frameCode");
    assert.match(hp[0].message, /formula "doorFrame" reads field "frameCode"/);
    assert.match(hp[0].message, /"Main Door"/);
    assert.equal(r.collector.report().problems.filter(p => p.kind === "MISSING_PARAM").length, 0);
    // rubber25mm / frameBumperGasket read calc.doorFrame: the hidden code drops doorFrame's LINE, not its quantity, so no cascade
    assert.deepEqual(r.collector.report().problems.map(p => p.kind), ["HIDDEN_PARAM"]);
    assert.ok(!r.rawLines.some(l => l.code === "STALE-FRAME"), "the stale hidden value never reaches a line");
  });

  test("the formula is skipped (hasFrame = No): no HIDDEN_PARAM", () => {
    const r = run(doorConfig({ hasFrame: "No", hasLeaf: "No" }));
    assert.equal(r.collector.hasAny(), false);
  });

  test("the same field visible (hasLeaf = Yes): no problem, the line bills", () => {
    const r = run(doorConfig({ hasLeaf: "Yes" }));
    assert.equal(r.collector.hasAny(), false);
    assert.equal(req(r.rawLines, "doorFrame"), 8);
  });
});

describe("Stage 35 rule 8 — HIDDEN_PARAM at PARTITION grain", () => {
  const snapshot = snapshotWith("ct-glass", "GLASS", [dd("category"), dd("u_profile", { field: "category", in: ["Alt"] })]);
  const sides: RoomSide[] = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
  const run = (config: Record<string, unknown>) =>
    buildMaterials({
      ...makeGlassInput(
        sides,
        [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 3000, design: glassDesign4Panel() }],
        [{ id: "sel-glass", componentTypeId: "ct-glass", config }],
      ),
      snapshot,
    });

  test("profileU fires and reads the hidden u_profile: one HIDDEN_PARAM", () => {
    const r = run(glassConfig({ category: "Single" }));
    const hp = hiddenProblems(r);
    assert.equal(hp.length, 1);
    assert.equal(hp[0].locus?.formulaId, "profileU");
    assert.equal(hp[0].locus?.fieldKey, "u_profile");
    assert.equal(hp[0].scope, "FORMULA_SET");
  });

  test("visible when category = Alt: no problem", () => {
    assert.equal(run(glassConfig({ category: "Alt" })).collector.hasAny(), false);
  });
});

// ─── Stage 39 (Q-D38) / Batch 2 rename: v5 fixture = production v5 (hotfix corner edge sub-formulas) ─

import cloisonsV5 from "./fixtures/cloisons_formula_set.v5.json";
import { resolveAndAggregate } from "../../lib/materials/resolve";
import type { InventoryRow } from "../../lib/data/inventory";

describe("v5 fixture (production v5: corner edge sub-formulas)", () => {
  // Renamed from "v5 fixture worked example (perRun L and I)" — the v5 fixture now holds the
  // hotfix content (32 formulas: profileLBottom/profileLLeftWallEdge/profileLRightWallEdge/
  // profileLRightGlassCorner replacing the old perRun profileL, same for I).
  // Values: closed-4 room gives same total 24.8 m requirement but split pool=14.0 + perRun=10.8;
  // resolveAndAggregate gives 9 sticks (pool 5 + perRun 4) rather than 10 (all-perRun).
  const body = cloisonsV5 as unknown as FormulaSetBody;
  const glassDesign = (w: number): unknown => ({
    schemaVersion: 2,
    sections: [{ widthMm: w, cells: [{ heightMm: 2700, selectionId: "sel-glass" }] }],
  });
  const inv = (perUnitQuantity: number): InventoryRow => ({
    name: "Item", measurementUnit: "metres", perUnitQuantity, active: true, componentTypeId: null, soldInWholePacks: true,
  });
  const inventory = new Map<string, InventoryRow>([
    ["U-LUF-01", inv(3)], ["I-LUF-01", inv(3)], ["L-LUF-01", inv(3)],
    ["AGASK-001", inv(1)], ["WSEAL-001", inv(1)],
  ]);
  const cfg = glassConfig({ woodWedgeCode: "", lConnectorCode: "", degreeConnectorCode: "", doorConnectorCode: "", straightConnectorCode: "" });

  const lSubIds = ["profileLBottom", "profileLLeftWallEdge", "profileLRightWallEdge", "profileLRightGlassCorner"];
  const iSubIds = ["profileIBottom", "profileILeftWallEdge", "profileIRightWallEdge", "profileIRightGlassCorner"];

  function run(sides: RoomSide[], widths: number[]) {
    const result = buildMaterials({
      formulaSetBody: body,
      snapshot: GLASS_SNAPSHOT,
      floors: [{
        id: "f1", label: "Floor 1",
        rooms: [{
          id: "r1", label: "Room 1", isClosed: true, sides,
          partitions: widths.map((w, i) => ({ id: `p${i + 1}`, label: `Wall ${i + 1}`, widthMm: w, heightMm: 2700, design: glassDesign(w) })),
        }],
      }],
      selections: [{ id: "sel-glass", componentTypeId: "ct-glass", config: cfg }],
    });
    return result;
  }

  const closed4 = [partitionSide("s1", "p1"), partitionSide("s2", "p2"), partitionSide("s3", "p3"), partitionSide("s4", "p4")];
  const result4 = run(closed4, [4000, 3000, 4000, 3000]);
  const sumSub = (ids: string[]) => result4.rawLines.filter((l) => ids.includes(l.formulaId)).reduce((a, l) => a + l.requirement, 0);

  test("total profileL and profileI are 24.8 m over 4 corner pairs (pool 14.0 + perRun 10.8)", () => {
    // Closed 4-partition all-glass room: each partition contributes profileLBottom=width/1000 (pool)
    // and profileLRightGlassCorner=2.7 (perRun); wall-edge formulas are 0.
    // Total = (4+3+4+3) + 4*2.7 = 14.0 + 10.8 = 24.8 m (same aggregate as former perRun single formula).
    assert.ok(Math.abs(sumSub(lSubIds) - 24.8) < 1e-9, `L req = ${sumSub(lSubIds)}`);
    assert.ok(Math.abs(sumSub(iSubIds) - 24.8) < 1e-9, `I req = ${sumSub(iSubIds)}`);
    assert.ok(Math.abs(sumSub(["profileU"]) - 14.0) < 1e-9, `U req = ${sumSub(["profileU"])}`);
  });

  test("corner sub-formulas carry correct aggregation keys (bottom: pool, edges: perRun)", () => {
    const agg = (id: string) => [...new Set(result4.rawLines.filter((l) => l.formulaId === id).map((l) => l.aggregation))];
    assert.deepEqual(agg("profileLBottom"), ["pool"], "profileLBottom must carry aggregation 'pool'");
    assert.deepEqual(agg("profileLRightGlassCorner"), ["perRun"], "profileLRightGlassCorner must be perRun");
    assert.deepEqual(agg("profileU"), ["pool"], "profileU must carry aggregation 'pool'");
  });

  test("through resolveAndAggregate: L sticks 9 (pool 5 + perRun 4), gasket 77.6 m, white seal 38.8 m", () => {
    // Pool 14.0 m -> ceil(14/3)=5; each perRun 2.7 m -> ceil(2.7/3)=1 x4 = 4; total 9.
    const c = new ProblemCollector();
    const list = resolveAndAggregate(result4.rawLines, inventory, c, new Map(), new Map());
    const by = (code: string) => list.find((l) => l.code === code);
    assert.equal(by("L-LUF-01")?.quantity, 9, `L sticks = ${by("L-LUF-01")?.quantity}`);
    assert.equal(by("I-LUF-01")?.quantity, 9, `I sticks = ${by("I-LUF-01")?.quantity}`);
    assert.equal(by("U-LUF-01")?.quantity, 5, `U sticks = ${by("U-LUF-01")?.quantity}`);
    assert.ok(Math.abs((by("AGASK-001")?.requirement ?? 0) - 77.6) < 1e-9, `gasket = ${by("AGASK-001")?.requirement}`);
    assert.ok(Math.abs((by("WSEAL-001")?.requirement ?? 0) - 38.8) < 1e-9, `seal = ${by("WSEAL-001")?.requirement}`);
  });

  test("3 glass partitions + one wall side give same total L requirement: widths + 4 height units", () => {
    const sides = [plainSide("s0"), partitionSide("s1", "p1"), partitionSide("s2", "p2"), partitionSide("s3", "p3")];
    const r = run(sides, [3000, 3000, 3000]);
    const l = r.rawLines.filter((x) => lSubIds.includes(x.formulaId)).reduce((a, x) => a + x.requirement, 0);
    const widths = 9.0;
    // 4 corner-edge perRun lines (leftEdge p1, rightEdge p3, rightCorner p1, rightCorner p2) each = 2.7 m
    assert.ok(Math.abs(l - (widths + 4 * 2.7)) < 1e-9, `profileL total ${l}`);
  });
});

// ─── Stage 40 Batch 2: v6 fixture (doorCloser, framedDoorSeal, doorGlass, Glazed-17) ─────────────

import cloisonsV6 from "./fixtures/cloisons_formula_set.v6.json";

describe("v6 fixture (Stage 40: doorCloser, framedDoorSeal, doorGlass, Glazed-17)", () => {
  const body = cloisonsV6 as unknown as FormulaSetBody;
  const snapBoth = makeSnapshot([{ id: "ct-glass", code: "GLASS" }, { id: "ct-door", code: "DOOR" }]);

  /** All-glass partition design with a single section of the full wall width. */
  const glassDesign = (w: number, h: number): unknown => ({
    schemaVersion: 2,
    sections: [{ widthMm: w, cells: [{ heightMm: h, selectionId: "sel-glass" }] }],
  });

  const inv = (perUnitQuantity: number): InventoryRow => ({
    name: "Item", measurementUnit: "metres", perUnitQuantity, active: true, componentTypeId: null, soldInWholePacks: true,
  });
  const inventory = new Map<string, InventoryRow>([
    ["U-LUF-01", inv(3)], ["I-LUF-01", inv(3)], ["L-LUF-01", inv(3)],
    ["AGASK-001", inv(1)], ["WSEAL-001", inv(1)],
  ]);
  const cfg = glassConfig({ woodWedgeCode: "", lConnectorCode: "", degreeConnectorCode: "", doorConnectorCode: "", straightConnectorCode: "" });
  // Minimal door config: only params the v6 GLASS formulas read; DOOR formulas run but their codes are blank.
  const dCfg = doorConfig({ isDoubleLeaf: "No", handleCode: "", floorMachineCode: "", patchFittingCode: "", dropSealCode: "", cornerConnBigLeafCode: "", cornerConnSmallLeafCode: "" });
  const selGlass = { id: "sel-glass", componentTypeId: "ct-glass", config: cfg };
  const selDoor = { id: "sel-door", componentTypeId: "ct-door", config: dCfg };

  function run(sides: RoomSide[], partitions: Array<{ id: string; widthMm: number; heightMm: number; design: unknown }>, extraSels: typeof selGlass[] = []) {
    return buildMaterials({
      formulaSetBody: body,
      snapshot: snapBoth,
      floors: [{ id: "f1", label: "Floor 1", rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: partitions.map((p, i) => ({ id: p.id, label: `Wall ${i + 1}`, widthMm: p.widthMm, heightMm: p.heightMm, design: p.design })) }] }],
      selections: [selGlass, ...extraSels],
    });
  }

  // AC1: v6 has 36 formulas; profileL/I absent; 8 replacement ids present; doorCloser/framedDoorSeal/doorGlass/glassPane added.
  test("AC1: v6 has 36 formulas; profileL and profileI absent; corner sub-formulas and new door formulas present", () => {
    const ids = (cloisonsV6 as { formulas: Array<{ id: string }> }).formulas.map((f) => f.id);
    assert.equal(ids.length, 36, `expected 36, got ${ids.length}`);
    assert.ok(!ids.includes("profileL"), "profileL must be removed in v6");
    assert.ok(!ids.includes("profileI"), "profileI must be removed in v6");
    for (const id of ["profileLBottom", "profileLLeftWallEdge", "profileLRightWallEdge", "profileLRightGlassCorner",
      "profileIBottom", "profileILeftWallEdge", "profileIRightWallEdge", "profileIRightGlassCorner"]) {
      assert.ok(ids.includes(id), `${id} must be present in v6`);
    }
    // Batch 2: new door formulas
    assert.ok(ids.includes("doorCloser"), "doorCloser must be present in v6");
    assert.ok(ids.includes("framedDoorSeal"), "framedDoorSeal must be present in v6");
    assert.ok(ids.includes("doorGlass"), "doorGlass must be present in v6 (Batch 3 scope)");
    // Batch 7 (Q-D68): glassPane is the last formula.
    assert.equal(ids[ids.length - 1], "glassPane", "glassPane must be the last v6 formula");
    const dg = (cloisonsV6 as { formulas: Array<{ id: string; quantity?: string }> }).formulas.find((f) => f.id === "doorGlass");
    assert.equal(dg?.quantity, "max(0, cell.widthMm - 220) * max(0, cell.heightMm - 175) / 1000000", "doorGlass deducts 220 mm width and 175 mm height");
  });

  test("AC1: profileLBottom and profileIBottom carry no aggregation key (absent means pool)", () => {
    const fById = (id: string) => (cloisonsV6 as { formulas: Array<Record<string, unknown>> }).formulas.find((f) => f["id"] === id);
    assert.ok(!("aggregation" in (fById("profileLBottom") ?? {})), "profileLBottom must not have aggregation key");
    assert.ok(!("aggregation" in (fById("profileIBottom") ?? {})), "profileIBottom must not have aggregation key");
  });

  // AC3: Reported room (closed; Bottom 4000x4000 glass1200 door1300 glass1500; Left 3000x4000 all glass).
  // Flags: Bottom leftWallLike=1 rightDegree=1; Left rightWallLike=1.
  // L/I pool: 2.7+3.0=5.7 m -> 2 sticks; perRun: 4+4+4=12 m -> 2+2+2 sticks; total 8 sticks, req 17.7.
  // U: 5.7 m; gasket: 46.8 m; white seal: 23.4 m.
  const bottomDesign: unknown = {
    schemaVersion: 2,
    sections: [
      { widthMm: 1200, cells: [{ heightMm: 4000, selectionId: "sel-glass" }] },
      { widthMm: 1300, cells: [{ heightMm: 4000, selectionId: "sel-door" }] },
      { widthMm: 1500, cells: [{ heightMm: 4000, selectionId: "sel-glass" }] },
    ],
  };
  const reported = buildMaterials({
    formulaSetBody: body,
    snapshot: snapBoth,
    floors: [{ id: "f1", label: "Floor 1", rooms: [{ id: "r1", label: "Room 1", isClosed: true,
      sides: [plainSide("s0"), plainSide("s1"), partitionSide("s2", "p-bottom"), partitionSide("s3", "p-left")],
      partitions: [
        { id: "p-bottom", label: "Bottom Wall", widthMm: 4000, heightMm: 4000, design: bottomDesign },
        { id: "p-left", label: "Left Wall", widthMm: 3000, heightMm: 4000, design: glassDesign(3000, 4000) },
      ],
    }] }],
    selections: [selGlass, selDoor],
  });
  const sumReq = (ids: string[]) => reported.rawLines.filter((l) => ids.includes(l.formulaId)).reduce((a, l) => a + l.requirement, 0);
  const lIds = ["profileLBottom", "profileLLeftWallEdge", "profileLRightWallEdge", "profileLRightGlassCorner"];
  const iIds = ["profileIBottom", "profileILeftWallEdge", "profileIRightWallEdge", "profileIRightGlassCorner"];

  test("AC3: L requirement is 17.7 m (pool 5.7 + perRun 4+4+4)", () => {
    assert.ok(Math.abs(sumReq(lIds) - 17.7) < 1e-9, `L req = ${sumReq(lIds)}`);
  });

  test("AC3: I requirement is 17.7 m", () => {
    assert.ok(Math.abs(sumReq(iIds) - 17.7) < 1e-9, `I req = ${sumReq(iIds)}`);
  });

  test("AC3: U requirement is 5.7 m", () => {
    assert.ok(Math.abs(sumReq(["profileU"]) - 5.7) < 1e-9, `U req = ${sumReq(["profileU"])}`);
  });

  test("AC3: through resolveAndAggregate: L sticks 8, I sticks 8, gasket 46.8 m, white seal 23.4 m", () => {
    const c = new ProblemCollector();
    const list = resolveAndAggregate(reported.rawLines, inventory, c, new Map(), new Map());
    const by = (code: string) => list.find((l) => l.code === code);
    assert.equal(by("L-LUF-01")?.quantity, 8, `L sticks = ${by("L-LUF-01")?.quantity}`);
    assert.equal(by("I-LUF-01")?.quantity, 8, `I sticks = ${by("I-LUF-01")?.quantity}`);
    assert.equal(by("U-LUF-01")?.quantity, 2, `U sticks = ${by("U-LUF-01")?.quantity}`);
    assert.ok(Math.abs((by("AGASK-001")?.requirement ?? 0) - 46.8) < 1e-9, `gasket = ${by("AGASK-001")?.requirement}`);
    assert.ok(Math.abs((by("WSEAL-001")?.requirement ?? 0) - 23.4) < 1e-9, `seal = ${by("WSEAL-001")?.requirement}`);
  });

  // AC4: Stage 39 four-sided room (H 2700, 4000/3000/4000/3000, no doors, all glass corners).
  // Pool 14.0 m -> 5 sticks; perRun 4x2.7 m -> 4x1 sticks; total 9 sticks, req 24.8 m.
  const closed4Sides = [partitionSide("s1", "p1"), partitionSide("s2", "p2"), partitionSide("s3", "p3"), partitionSide("s4", "p4")];
  const closed4Partitions = [4000, 3000, 4000, 3000].map((w, i) => ({ id: `p${i + 1}`, widthMm: w, heightMm: 2700, design: glassDesign(w, 2700) }));
  const result4 = run(closed4Sides, closed4Partitions);
  const sum4 = (ids: string[]) => result4.rawLines.filter((l) => ids.includes(l.formulaId)).reduce((a, l) => a + l.requirement, 0);

  test("AC4: four-sided room L requirement is 24.8 m", () => {
    assert.ok(Math.abs(sum4(lIds) - 24.8) < 1e-9, `L req = ${sum4(lIds)}`);
  });

  test("AC4: four-sided room U requirement is 14.0 m", () => {
    assert.ok(Math.abs(sum4(["profileU"]) - 14.0) < 1e-9, `U req = ${sum4(["profileU"])}`);
  });

  test("AC4: four-sided room through resolveAndAggregate: L sticks 9, I sticks 9, gasket 77.6 m, white seal 38.8 m", () => {
    const c = new ProblemCollector();
    const list = resolveAndAggregate(result4.rawLines, inventory, c, new Map(), new Map());
    const by = (code: string) => list.find((l) => l.code === code);
    assert.equal(by("L-LUF-01")?.quantity, 9, `L sticks = ${by("L-LUF-01")?.quantity}`);
    assert.equal(by("I-LUF-01")?.quantity, 9, `I sticks = ${by("I-LUF-01")?.quantity}`);
    assert.ok(Math.abs((by("AGASK-001")?.requirement ?? 0) - 77.6) < 1e-9, `gasket = ${by("AGASK-001")?.requirement}`);
    assert.ok(Math.abs((by("WSEAL-001")?.requirement ?? 0) - 38.8) < 1e-9, `seal = ${by("WSEAL-001")?.requirement}`);
  });

  // AC5: Per edge not per wall — single 4000x4000 all-glass wall between plain sides (leftWallLike=rightWallLike=1).
  // L req 12.0, qty 6 (pool 4.0->2 sticks, leftEdge 4.0->2 sticks, rightEdge 4.0->2 sticks).
  // Pooling all 12.0 m at once would give only 4 sticks.
  test("AC5: per edge not per wall: single all-glass wall between plains gives L req 12.0, qty 6", () => {
    const sides = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
    const r = run(sides, [{ id: "p1", widthMm: 4000, heightMm: 4000, design: glassDesign(4000, 4000) }]);
    const req = r.rawLines.filter((l) => lIds.includes(l.formulaId)).reduce((a, l) => a + l.requirement, 0);
    assert.ok(Math.abs(req - 12.0) < 1e-9, `L req = ${req}`);
    const c = new ProblemCollector();
    const list = resolveAndAggregate(r.rawLines, inventory, c, new Map(), new Map());
    assert.equal(list.find((l) => l.code === "L-LUF-01")?.quantity, 6, `L sticks = ${list.find((l) => l.code === "L-LUF-01")?.quantity}`);
  });

  // AC6: Door end gives 0 vertical edge.
  // A glass+door wall [glass 2700mm, full-height door 1300mm] between plain sides:
  //   rightEndIsDoor=1 -> rightWallLike=0 (endFlags: "if (endIsDoor) return wallLike=0").
  //   leftWallLike=1 (glass at left, plain on left side).
  // Expected: profileLRightWallEdge=0 (door-end gives 0); bottom 2.7, left edge 4.0; total req 6.7 m, qty 3.
  // Note: the spec's example shows doorWidthMm=widthMm=4000 (all-door partition; req 4.0, qty 2) which
  // requires no glass cells and so GLASS formulas would not run. The testable engine case uses a glass+door
  // design; the core AC6 behavior (door-end gives 0 for the right vertical edge) is verified here.
  test("AC6: door end gives 0 vertical edge: door at right end zeros rightWallLike, right edge L contribution is 0", () => {
    const sides = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
    const doorEndDesign: unknown = {
      schemaVersion: 2,
      sections: [
        { widthMm: 2700, cells: [{ heightMm: 4000, selectionId: "sel-glass" }] },
        { widthMm: 1300, cells: [{ heightMm: 4000, selectionId: "sel-door" }] },
      ],
    };
    const r = buildMaterials({
      formulaSetBody: body, snapshot: snapBoth,
      floors: [{ id: "f1", label: "Floor 1", rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 4000, design: doorEndDesign }] }] }],
      selections: [selGlass, selDoor],
    });
    // rightWallLike=0 (door-end), so profileLRightWallEdge=0 for all walls in this room
    const rightEdge = r.rawLines.filter((l) => l.formulaId === "profileLRightWallEdge").reduce((a, l) => a + l.requirement, 0);
    assert.equal(rightEdge, 0, `right wall edge L should be 0 for door-end partition, got ${rightEdge}`);
    // bottom pool = (4000-1300)/1000 = 2.7; left wall edge perRun = 4.0; total req = 6.7
    const req = r.rawLines.filter((l) => lIds.includes(l.formulaId)).reduce((a, l) => a + l.requirement, 0);
    assert.ok(Math.abs(req - 6.7) < 1e-9, `L req = ${req}`);
    const c = new ProblemCollector();
    const list = resolveAndAggregate(r.rawLines, inventory, c, new Map(), new Map());
    // sticks: pool ceil(2.7/3)=1 + perRun ceil(4.0/3)=2 = 3
    assert.equal(list.find((l) => l.code === "L-LUF-01")?.quantity, 3, `L sticks = ${list.find((l) => l.code === "L-LUF-01")?.quantity}`);
  });

  // AC7: Blank l_profile reports exactly one MISSING_PARAM per wall, not four (dedup across 4 L formulas).
  test("AC7: blank l_profile gives exactly one MISSING_PARAM per wall, not four", () => {
    const cfgBlank = { ...cfg, l_profile: "" };
    const sides = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
    const r = buildMaterials({
      formulaSetBody: body, snapshot: snapBoth,
      floors: [{ id: "f1", label: "Floor 1", rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: [{ id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 4000, design: glassDesign(4000, 4000) }] }] }],
      selections: [{ id: "sel-glass", componentTypeId: "ct-glass", config: cfgBlank }],
    });
    const lParamProblems = r.collector.report().problems.filter((p) => p.locus?.fieldKey === "l_profile" && p.kind === "MISSING_PARAM");
    assert.equal(lParamProblems.length, 1, `expected 1 MISSING_PARAM for l_profile, got ${lParamProblems.length}`);
  });

  // ─── Batch 2 AC1: doorCloser and framedDoorSeal billing (Q-D43) ─────────────
  // Single door cell, plain-wall room. The codes come from the catalog params doorCloserCode and
  // framedDoorSealCode (Q-D70); rawLines are checked pre-resolve, so no inventory is needed.

  function makeDoorCell(dCfg: Record<string, unknown>) {
    const doorDesign: unknown = {
      schemaVersion: 2,
      sections: [{ widthMm: 1200, cells: [{ heightMm: 2700, selectionId: "sel-door" }] }],
    };
    return buildMaterials({
      formulaSetBody: body,
      snapshot: snapBoth,
      floors: [{ id: "f1", label: "Floor 1", rooms: [{ id: "r1", label: "Room 1", isClosed: true,
        sides: [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")],
        partitions: [{ id: "p1", label: "Wall 1", widthMm: 1200, heightMm: 2700, design: doorDesign }],
      }] }],
      selections: [{ id: "sel-door", componentTypeId: "ct-door", config: dCfg }],
    });
  }

  test("Batch 2 AC1: single leaf (hasLeaf=Yes, isDoubleLeaf=No) bills doorCloser=1 and framedDoorSeal=1", () => {
    const dCfg = doorConfig({
      isDoubleLeaf: "No", handleCode: "", floorMachineCode: "", patchFittingCode: "",
      dropSealCode: "", cornerConnBigLeafCode: "", cornerConnSmallLeafCode: "",
    });
    const result = makeDoorCell(dCfg);
    const closer = result.rawLines.filter((l) => l.formulaId === "doorCloser");
    const seal = result.rawLines.filter((l) => l.formulaId === "framedDoorSeal");
    assert.equal(closer.length, 1, "doorCloser: expected 1 raw line for single leaf");
    assert.equal(closer[0].requirement, 1, "doorCloser: requirement must be 1 for single leaf");
    assert.equal(closer[0].code, "DCLOSER-001", "doorCloser: code must come from param.doorCloserCode");
    assert.equal(seal.length, 1, "framedDoorSeal: expected 1 raw line for single leaf");
    assert.equal(seal[0].requirement, 1, "framedDoorSeal: requirement must be 1 for single leaf");
    assert.equal(seal[0].code, "FDSEAL-001", "framedDoorSeal: code must come from param.framedDoorSealCode");
    // dropSeal must NOT fire when hasLeaf=Yes
    const drop = result.rawLines.filter((l) => l.formulaId === "dropSeal");
    assert.equal(drop.length, 0, "dropSeal must not fire when hasLeaf=Yes");
  });

  test("Q-D70: a blank doorCloserCode or framedDoorSealCode gives MISSING_PARAM for that field and no line", () => {
    const blank = (over: Record<string, unknown>) => makeDoorCell(doorConfig({
      isDoubleLeaf: "No", handleCode: "", floorMachineCode: "", patchFittingCode: "",
      dropSealCode: "", cornerConnBigLeafCode: "", cornerConnSmallLeafCode: "", ...over,
    }));
    const noCloser = blank({ doorCloserCode: "" });
    assert.equal(noCloser.rawLines.filter((l) => l.formulaId === "doorCloser").length, 0);
    assert.equal(noCloser.rawLines.filter((l) => l.formulaId === "framedDoorSeal").length, 1);
    const missing = (r: ReturnType<typeof blank>, key: string) =>
      r.collector.report().problems.filter((p) => p.kind === "MISSING_PARAM" && p.locus?.fieldKey === key);
    assert.equal(missing(noCloser, "doorCloserCode").length, 1);
    assert.equal(missing(noCloser, "framedDoorSealCode").length, 0);
    const noSeal = blank({ framedDoorSealCode: "" });
    assert.equal(noSeal.rawLines.filter((l) => l.formulaId === "framedDoorSeal").length, 0);
    assert.equal(missing(noSeal, "framedDoorSealCode").length, 1);
    assert.equal(missing(noSeal, "doorCloserCode").length, 0);
  });

  test("Batch 2 AC1: double leaf (hasLeaf=Yes, isDoubleLeaf=Yes) bills doorCloser=2 and framedDoorSeal=2", () => {
    const dCfg = doorConfig({
      isDoubleLeaf: "Yes", handleCode: "", floorMachineCode: "", patchFittingCode: "",
      dropSealCode: "", cornerConnBigLeafCode: "", cornerConnSmallLeafCode: "",
    });
    const result = makeDoorCell(dCfg);
    const closer = result.rawLines.filter((l) => l.formulaId === "doorCloser");
    const seal = result.rawLines.filter((l) => l.formulaId === "framedDoorSeal");
    assert.equal(closer.length, 1, "doorCloser: expected 1 raw line for double leaf");
    assert.equal(closer[0].requirement, 2, "doorCloser: requirement must be 2 for double leaf");
    assert.equal(seal.length, 1, "framedDoorSeal: expected 1 raw line for double leaf");
    assert.equal(seal[0].requirement, 2, "framedDoorSeal: requirement must be 2 for double leaf");
  });

  test("Batch 2 AC1: hasLeaf=No bills neither doorCloser nor framedDoorSeal; dropSeal fires", () => {
    const dCfg = doorConfig({
      hasLeaf: "No", isDoubleLeaf: "No", handleCode: "", floorMachineCode: "", patchFittingCode: "",
      dropSealCode: "DROPSEAL-001", cornerConnBigLeafCode: "", cornerConnSmallLeafCode: "",
    });
    const result = makeDoorCell(dCfg);
    const closer = result.rawLines.filter((l) => l.formulaId === "doorCloser");
    const seal = result.rawLines.filter((l) => l.formulaId === "framedDoorSeal");
    const drop = result.rawLines.filter((l) => l.formulaId === "dropSeal");
    assert.equal(closer.length, 0, "doorCloser must not fire when hasLeaf=No");
    assert.equal(seal.length, 0, "framedDoorSeal must not fire when hasLeaf=No");
    assert.equal(drop.length, 1, "dropSeal must fire when hasLeaf=No");
    assert.equal(drop[0].requirement, 1, "dropSeal: requirement must be 1 for single (isDoubleLeaf=No)");
    assert.equal(drop[0].code, "DROPSEAL-001", "dropSeal: code must come from param.dropSealCode");
  });

  // ─── Batch 2 AC2: Glazed-17 glass type (Q-D44) ───────────────────────────────
  // Glazed-17 uses GLAZE-17-* profile codes and BK-ACOUSTIC-SEAL instead of the white seal.
  // No formula change is needed: the existing GLASS formulas use {param.u_profile} etc.
  // Proof: running with Glazed-17 codes in the config produces the same quantities as ID1,
  // just on different inventory codes.

  // ─── Batch 3 AC1: doorGlass materialMatch (Q-D42) ───────────────────────────
  // doorGlass is a DOOR-slot CELL-grain materialMatch formula. It fires for every door cell and
  // tries to match a DOOR-typed inventory item whose Matches rows equal the selection's visible
  // values. The snapshot must carry a doorThickness field on the DOOR type for the matching to
  // work; without it fieldTypes.get("doorThickness") is undefined and no item matches.
  //
  // Proof: no GLASS-only assumption exists in emitMatchLines or matchItems. The typeId used in
  // the match query is sel.componentTypeId (the DOOR selection's type), so only DOOR-typed items
  // are ever candidates. glassPane (GLASS slot) is unaffected.

  describe("Batch 3 AC1: doorGlass materialMatch (Q-D42)", () => {
    // Minimal formula set: just the doorGlass formula. No conditions; always fires for a DOOR cell.
    const DOOR_GLASS_FS: FormulaSetBody = {
      schemaVersion: 2,
      slots: { DOOR: { role: "door", requiredParams: [{ key: "doorThickness" }] } },
      formulas: [{
        id: "doorGlass",
        slot: "DOOR",
        grain: "CELL",
        unit: "m²",
        // The real v6 quantity (Q-D68): 220 mm off the width, 175 mm off the height, floored at 0.
        quantity: "max(0, cell.widthMm - 220) * max(0, cell.heightMm - 175) / 1000000",
        materialMatch: { itemType: "DOOR" },
      }],
    };

    // Snapshot with doorThickness as a free-text field on the DOOR type.
    // Required: without it, fieldTypes.get("doorThickness") === undefined and no item matches.
    const doorGlassSnap = snapshotWith("ct-door", "DOOR", [
      { key: "doorThickness", label: "Door Thickness", type: "field", required: true, basic: true },
    ]);

    // A DOOR-typed m² inventory item with a doorThickness Matches row.
    function doorGlassCandidate(thickness: string, code?: string): import("../../lib/materials/match").MatchCandidate {
      return {
        code: code ?? `DOOR-GLASS-${thickness}`,
        componentTypeId: "ct-door",
        measurementUnit: "m²",
        active: true,
        rows: { doorThickness: thickness },
      };
    }

    // Single door cell: 1300 mm wide, 4000 mm tall. Quantity = (1300-220)*(4000-175)/1000000 = 4.131 m².
    function runDoorGlass(
      doorThicknessValue: string | number,
      candidates: import("../../lib/materials/match").MatchCandidate[],
    ) {
      const doorDesign: unknown = {
        schemaVersion: 2,
        sections: [{ widthMm: 1300, cells: [{ heightMm: 4000, selectionId: "sel-door" }] }],
      };
      return buildMaterials({
        formulaSetBody: DOOR_GLASS_FS,
        snapshot: doorGlassSnap,
        floors: [{
          id: "f1", label: "Floor 1",
          rooms: [{ id: "r1", label: "Room 1", isClosed: true,
            sides: [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")],
            partitions: [{ id: "p1", label: "Wall 1", widthMm: 1300, heightMm: 4000, design: doorDesign }],
          }],
        }],
        selections: [{ id: "sel-door", componentTypeId: "ct-door", config: { doorThickness: doorThicknessValue } }],
        inventory: candidates,
      });
    }

    test("AC1a: doorThickness 10 matches DOOR item with doorThickness '10'; bills the deducted cell area in m²", () => {
      const r = runDoorGlass("10", [doorGlassCandidate("10")]);
      const lines = r.rawLines.filter((l) => l.formulaId === "doorGlass");
      assert.equal(lines.length, 1, "must produce exactly 1 doorGlass line");
      assert.equal(lines[0].code, "DOOR-GLASS-10", "code must be the matched item code");
      assert.equal(lines[0].unit, "m²", "unit must be m²");
      assert.ok(Math.abs(lines[0].requirement - 4.131) < 1e-9, `requirement must be 4.131 m², got ${lines[0].requirement}`);
      assert.equal(lines[0].slot, "DOOR", "slot must be DOOR (not GLASS)");
      assert.equal(lines[0].viaMatch, true, "viaMatch must be true");
      assert.equal(r.collector.hasAny(), false, "no problems expected");
    });

    test("AC1b: doorThickness 12 with no matching item gives UNRESOLVED_MATCH for doorGlass", () => {
      // Only an item for thickness "10" exists; selection has "12".
      const r = runDoorGlass("12", [doorGlassCandidate("10")]);
      const lines = r.rawLines.filter((l) => l.formulaId === "doorGlass");
      assert.equal(lines.length, 0, "must produce no doorGlass line when no match");
      const problems = r.collector.report().problems;
      const unresolved = problems.filter((p) => p.kind === "UNRESOLVED_MATCH" && p.locus?.formulaId === "doorGlass");
      assert.equal(unresolved.length, 1, `must have exactly 1 UNRESOLVED_MATCH for doorGlass, got ${problems.map((p) => p.kind).join(",")}`);
    });

    test("AC1c: canonical number comparison — selection doorThickness '10.0' matches item '10'", () => {
      // canonicalMatchValue("10.0", "field") = "10" === stored "10" (canonical form enforced on save).
      const r = runDoorGlass("10.0", [doorGlassCandidate("10")]);
      const lines = r.rawLines.filter((l) => l.formulaId === "doorGlass");
      assert.equal(lines.length, 1, "canonical '10.0' must match item with doorThickness '10'");
      assert.equal(r.collector.hasAny(), false, "no problems expected");
    });

    test("AC1d: GLASS-typed item with doorThickness Matches does NOT match the DOOR formula (no cross-type)", () => {
      // A GLASS-typed item (componentTypeId ct-glass, not ct-door) is never a candidate for a DOOR formula.
      const glassCrossItem: import("../../lib/materials/match").MatchCandidate = {
        code: "GLASS-DOOR-WRONG",
        componentTypeId: "ct-glass",
        measurementUnit: "m²",
        active: true,
        rows: { doorThickness: "10" },
      };
      const r = runDoorGlass("10", [glassCrossItem]);
      const lines = r.rawLines.filter((l) => l.formulaId === "doorGlass");
      assert.equal(lines.length, 0, "GLASS-typed item must never match the DOOR doorGlass formula");
      // Should give UNRESOLVED_MATCH (no active DOOR-typed match) not INACTIVE_ITEM
      const problems = r.collector.report().problems;
      assert.ok(problems.some((p) => p.kind === "UNRESOLVED_MATCH"), "must give UNRESOLVED_MATCH, not INACTIVE_ITEM");
    });
  });

  test("Batch 2 AC2: Glazed-17 config resolves profiles to GLAZE-17-* and seal to BK-ACOUSTIC-SEAL", () => {
    const id1Cfg = glassConfig({ woodWedgeCode: "", lConnectorCode: "", degreeConnectorCode: "", doorConnectorCode: "", straightConnectorCode: "" });
    const glazed17Cfg = glassConfig({
      u_profile: "GLAZE-17-U-PROFILE", l_profile: "GLAZE-17-L-PROFILE", i_profile: "GLAZE-17-I-PROFILE",
      whiteSealCode: "BK-ACOUSTIC-SEAL",
      woodWedgeCode: "", lConnectorCode: "", degreeConnectorCode: "", doorConnectorCode: "", straightConnectorCode: "",
    });
    const sides = [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")];
    const partitionConfig = { id: "p1", label: "Wall 1", widthMm: 4000, heightMm: 2700, design: glassDesign(4000, 2700) };

    function runGlass(glassCfg: Record<string, unknown>) {
      return buildMaterials({
        formulaSetBody: body, snapshot: snapBoth,
        floors: [{ id: "f1", label: "Floor 1", rooms: [{ id: "r1", label: "Room 1", isClosed: true, sides, partitions: [partitionConfig] }] }],
        selections: [{ id: "sel-glass", componentTypeId: "ct-glass", config: glassCfg }],
      });
    }

    const id1Result = runGlass(id1Cfg);
    const g17Result = runGlass(glazed17Cfg);

    // Verify that Glazed-17 raw lines use the new codes but have the same requirement values
    const reqById = (result: ReturnType<typeof runGlass>, fId: string) =>
      result.rawLines.filter((l) => l.formulaId === fId).reduce((a, l) => a + l.requirement, 0);

    // Check the acoustic seal / white seal line requirement is identical
    const id1SealReq = reqById(id1Result, "whiteSeal");
    const g17SealReq = reqById(g17Result, "whiteSeal");
    assert.ok(Math.abs(id1SealReq - g17SealReq) < 1e-9, `Seal requirement must match: ID1=${id1SealReq} Glazed-17=${g17SealReq}`);
    assert.ok(g17SealReq > 0, "white-seal formula must fire");

    // Glazed-17 seal raw line uses BK-ACOUSTIC-SEAL code (not WSEAL-001)
    const g17SealLine = g17Result.rawLines.find((l) => l.formulaId === "whiteSeal");
    assert.equal(g17SealLine?.code, "BK-ACOUSTIC-SEAL", "whiteSeal formula must use BK-ACOUSTIC-SEAL for Glazed-17 config");

    // Glazed-17 profile raw lines use GLAZE-17-* codes
    const g17ProfileU = g17Result.rawLines.find((l) => l.formulaId === "profileU");
    assert.equal(g17ProfileU?.code, "GLAZE-17-U-PROFILE", "profileU must use GLAZE-17-U-PROFILE for Glazed-17 config");

    // Verify via resolveAndAggregate: Glazed-17 inventory yields the same resolved quantity as ID1
    const invSeal = (perUnitQuantity: number, soldInWholePacks: boolean): InventoryRow => ({
      name: "Seal", measurementUnit: "metres", perUnitQuantity, active: true, componentTypeId: null, soldInWholePacks,
    });
    const invProfile = (perUnitQuantity: number): InventoryRow => ({
      name: "Profile", measurementUnit: "metres", perUnitQuantity, active: true, componentTypeId: null, soldInWholePacks: true,
    });
    const id1Inventory = new Map<string, InventoryRow>([
      ["U-LUF-01", invProfile(3)], ["I-LUF-01", invProfile(3)], ["L-LUF-01", invProfile(3)],
      ["AGASK-001", invSeal(1, true)], ["WSEAL-001", invSeal(1, false)],
    ]);
    const g17Inventory = new Map<string, InventoryRow>([
      ["GLAZE-17-U-PROFILE", invProfile(3)], ["GLAZE-17-I-PROFILE", invProfile(3)], ["GLAZE-17-L-PROFILE", invProfile(3)],
      ["AGASK-001", invSeal(1, true)], ["BK-ACOUSTIC-SEAL", invSeal(1, false)],
    ]);
    const c1 = new ProblemCollector(); const c2 = new ProblemCollector();
    const id1List = resolveAndAggregate(id1Result.rawLines, id1Inventory, c1, new Map(), new Map());
    const g17List = resolveAndAggregate(g17Result.rawLines, g17Inventory, c2, new Map(), new Map());
    // No problems for either
    assert.equal(c1.report().problems.length, 0, `ID1 must have no problems, got: ${c1.report().problems.map((p) => p.kind).join(", ")}`);
    assert.equal(c2.report().problems.length, 0, `Glazed-17 must have no problems, got: ${c2.report().problems.map((p) => p.kind).join(", ")}`);
    // Seal quantity: exact (soldInWholePacks=false), must be equal
    const id1SealQty = id1List.find((l) => l.code === "WSEAL-001")?.quantity ?? 0;
    const g17SealQty = g17List.find((l) => l.code === "BK-ACOUSTIC-SEAL")?.quantity ?? 0;
    assert.ok(Math.abs(id1SealQty - g17SealQty) < 1e-9, `Seal quantity must match: ID1=${id1SealQty} Glazed-17=${g17SealQty}`);
    assert.ok(g17SealQty > 0, "BK-ACOUSTIC-SEAL quantity must be positive");
  });
});

// ─── Stage 40 Batch 7 (Q-D68): glassPane and the doorGlass deductions in v6 ─────────────

describe("v6 glassPane and doorGlass deductions (Stage 40 Batch 7, Q-D68)", () => {
  const v6 = cloisonsV6 as unknown as FormulaSetBody;
  // Real v6 formulas only (glassPane, doorGlass), so the assertions read the shipped quantities.
  const fs: FormulaSetBody = {
    schemaVersion: 2,
    slots: { GLASS: { role: "glass", requiredParams: [] }, DOOR: { role: "door", requiredParams: [] } },
    formulas: (v6.formulas ?? []).filter((f) => f.id === "glassPane" || f.id === "doorGlass"),
  } as FormulaSetBody;
  const fld = (key: string) => ({ key, label: key, type: "field", required: true, basic: true });
  const snapshot: ConfigSnapshot = {
    takenAt: "2026-12-05T00:00:00.000Z",
    componentTypes: [
      { id: "ct-glass", code: "GLASS", name: "GLASS", active: true, fieldsSchema: [fld("glassType"), fld("thickness")] as never, fieldOptionsConfig: {} },
      { id: "ct-door", code: "DOOR", name: "DOOR", active: true, fieldsSchema: [fld("doorType"), fld("doorThickness")] as never, fieldOptionsConfig: {} },
    ],
  };
  type Cand = import("../../lib/materials/match").MatchCandidate;
  const glassItem = (code: string, glassType: string, thickness: string): Cand =>
    ({ code, componentTypeId: "ct-glass", measurementUnit: "m²", active: true, rows: { glassType, thickness } });
  const doorItem: Cand = { code: "DOOR-GLASS-10", componentTypeId: "ct-door", measurementUnit: "m²", active: true, rows: { doorType: "Simple Glass", doorThickness: "10" } };
  const selGlass = (glassType = "ID1", thickness = "12.76") => ({ id: "sel-glass", componentTypeId: "ct-glass", config: { glassType, thickness } });
  const selDoor = { id: "sel-door", componentTypeId: "ct-door", config: { doorType: "Simple Glass", doorThickness: "10" } };

  function run(w: number, h: number, sections: unknown[], selections: unknown[], inventory: Cand[]) {
    return buildMaterials({
      formulaSetBody: fs,
      snapshot,
      floors: [{ id: "f1", label: "Floor 1", rooms: [{ id: "r1", label: "Room 1", isClosed: true,
        sides: [plainSide("s0"), partitionSide("s1", "p1"), plainSide("s2")],
        partitions: [{ id: "p1", label: "Wall 1", widthMm: w, heightMm: h, design: { schemaVersion: 2, sections } }] }] }],
      selections: selections as never,
      inventory,
    });
  }
  const lines = (r: ReturnType<typeof run>, id: string) => r.rawLines.filter((l) => l.formulaId === id);
  const unresolved = (r: ReturnType<typeof run>, id: string) =>
    r.collector.report().problems.filter((p) => p.kind === "UNRESOLVED_MATCH" && p.locus?.formulaId === id);
  const glassOnly = (w: number, h: number) => [{ widthMm: w, cells: [{ heightMm: h, selectionId: "sel-glass" }] }];

  test("AC2: 1200 x 2400 glass partition bills 2.88 m2 exactly on the matching GLASS item", () => {
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass()], [glassItem("GL-ID1-12.76", "ID1", "12.76")]);
    const l = lines(r, "glassPane");
    assert.equal(l.length, 1);
    assert.equal(l[0].code, "GL-ID1-12.76");
    assert.equal(l[0].unit, "m²");
    assert.equal(l[0].slot, "GLASS");
    assert.ok(Math.abs(l[0].requirement - 2.88) < 1e-9, `got ${l[0].requirement}`);
    assert.equal(l[0].viaMatch, true);
    assert.equal(r.collector.hasAny(), false);
  });

  test("AC2: 3000 x 2400 partition with a 900 x 2100 door cell bills glassPane 7.2 and doorGlass 1.309", () => {
    const sections = [
      { widthMm: 2100, cells: [{ heightMm: 2400, selectionId: "sel-glass" }] },
      { widthMm: 900, cells: [{ heightMm: 2100, selectionId: "sel-door" }, { heightMm: 300, selectionId: "sel-glass" }] },
    ];
    const r = run(3000, 2400, sections, [selGlass(), selDoor], [glassItem("GL-ID1-12.76", "ID1", "12.76"), doorItem]);
    assert.ok(Math.abs(lines(r, "glassPane").reduce((a, l) => a + l.requirement, 0) - 7.2) < 1e-9);
    const dg = lines(r, "doorGlass");
    assert.equal(dg.length, 1);
    assert.ok(Math.abs(dg[0].requirement - 1.309) < 1e-9, `got ${dg[0].requirement}`);
    assert.equal(r.collector.hasAny(), false);
  });

  test("AC3: no GLASS item for the Selection's type + thickness gives UNRESOLVED_MATCH naming glassPane", () => {
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass()], [glassItem("GL-ID1-10", "ID1", "10")]);
    assert.equal(lines(r, "glassPane").length, 0);
    assert.equal(unresolved(r, "glassPane").length, 1);
  });

  test("AC3: a Glazed-17 17.52 Selection matches only its own item", () => {
    const inv = [glassItem("GL-ID1-12.76", "ID1", "12.76"), glassItem("GL-G17-17.52", "Glazed-17", "17.52")];
    const r = run(1000, 2000, glassOnly(1000, 2000), [selGlass("Glazed-17", "17.52")], inv);
    const l = lines(r, "glassPane");
    assert.equal(l.length, 1);
    assert.equal(l[0].code, "GL-G17-17.52");
    assert.ok(Math.abs(l[0].requirement - 2) < 1e-9);
  });

  test("AC3: a partition with no GLASS cell bills no glassPane", () => {
    const sections = [{ widthMm: 900, cells: [{ heightMm: 2100, selectionId: "sel-door" }] }];
    const r = run(900, 2100, sections, [selDoor], [doorItem]);
    assert.equal(lines(r, "glassPane").length, 0);
    assert.equal(unresolved(r, "glassPane").length, 0);
  });

  const doorOnly = (w: number, cells: number[]) =>
    run(w, 2400, [{ widthMm: w, cells: cells.map((h) => ({ heightMm: h, selectionId: "sel-door" })) }], [selDoor], [doorItem]);

  test("AC4: door glass deducts 220 x 175: 900 x 2100 = 1.309 and 1000 x 2400 = 1.7355 (max() evaluates)", () => {
    const a = lines(doorOnly(900, [2100]), "doorGlass");
    assert.ok(Math.abs(a[0].requirement - 1.309) < 1e-9, `got ${a[0].requirement}`);
    const b = lines(doorOnly(1000, [2400]), "doorGlass");
    assert.ok(Math.abs(b[0].requirement - 1.7355) < 1e-9, `got ${b[0].requirement}`);
  });

  test("AC4: the max(0, ...) guard floors a 200 mm wide door cell at 0, never negative", () => {
    const r = doorOnly(200, [2100]);
    const dg = lines(r, "doorGlass");
    assert.equal(r.collector.hasAny(), false);
    assert.ok(dg.every((l) => l.requirement === 0), `got ${dg.map((l) => l.requirement).join(",")}`);
  });

  test("AC4: a transom door uses its own cell height, not the partition height", () => {
    // Door cell 2100 under a 300 transom in a 2400 partition: (900-220)*(2100-175)/1e6 = 1.309.
    const sections = [{ widthMm: 900, cells: [{ heightMm: 2100, selectionId: "sel-door" }, { heightMm: 300, selectionId: "sel-glass" }] }];
    const r = run(900, 2400, sections, [selGlass(), selDoor], [glassItem("GL-ID1-12.76", "ID1", "12.76"), doorItem]);
    const dg = lines(r, "doorGlass");
    assert.equal(dg.length, 1);
    assert.ok(Math.abs(dg[0].requirement - 1.309) < 1e-9, `got ${dg[0].requirement}`);
  });
  // ─── Q-D69 exactKeys (Unit AC6) ─────────────────────────────────────────────
  const glassMsg = (r: ReturnType<typeof run>) => unresolved(r, "glassPane").map((p) => p.message);

  test("AC6 worked example: thickness-only item is skipped and named; adding the exact item bills 2.88", () => {
    const a: Cand = { code: "A", componentTypeId: "ct-glass", measurementUnit: "m²", active: true, rows: { thickness: "12" } };
    const only = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], [a]);
    assert.equal(lines(only, "glassPane").length, 0);
    assert.deepEqual(glassMsg(only), ["No active GLASS inventory item matches ID1 · 12; Matches fields must be exactly glassType, thickness; skipped (different fields): A"]);
    const both = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], [a, glassItem("B", "ID1", "12")]);
    const l = lines(both, "glassPane");
    assert.deepEqual(l.map((x) => x.code), ["B"]);
    assert.ok(Math.abs(l[0].requirement - 2.88) < 1e-9);
    assert.equal(both.collector.hasAny(), false);
    const other = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID2", "12")], [a, glassItem("B", "ID1", "12")]);
    assert.equal(lines(other, "glassPane").length, 0);
  });

  test("AC6 message without near misses has no skipped clause", () => {
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], []);
    assert.deepEqual(glassMsg(r), ["No active GLASS inventory item matches ID1 · 12; Matches fields must be exactly glassType, thickness"]);
  });

  test("AC6 skipped list is cut at 3 codes, then 'and N more'", () => {
    const misses: Cand[] = ["M1", "M2", "M3", "M4"].map((code) => ({ code, componentTypeId: "ct-glass", measurementUnit: "m²", active: true, rows: { thickness: "12" } }));
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], misses);
    assert.deepEqual(glassMsg(r), ["No active GLASS inventory item matches ID1 · 12; Matches fields must be exactly glassType, thickness; skipped (different fields): M1, M2, M3 and 1 more"]);
  });

  test("AC6 doorGlass: a thickness-only door item gives UNRESOLVED_MATCH naming doorType, doorThickness; door type + thickness bills 1.309", () => {
    const thicknessOnly: Cand = { code: "DG-T", componentTypeId: "ct-door", measurementUnit: "m²", active: true, rows: { doorThickness: "10" } };
    const sections = [{ widthMm: 900, cells: [{ heightMm: 2100, selectionId: "sel-door" }] }];
    const bad = run(900, 2100, sections, [selDoor], [thicknessOnly]);
    assert.equal(lines(bad, "doorGlass").length, 0);
    assert.deepEqual(unresolved(bad, "doorGlass").map((p) => p.message),
      ["No active DOOR inventory item matches Simple Glass · 10; Matches fields must be exactly doorType, doorThickness; skipped (different fields): DG-T"]);
    const good = run(900, 2100, sections, [selDoor], [thicknessOnly, doorItem]);
    const dg = lines(good, "doorGlass");
    assert.deepEqual(dg.map((l) => l.code), ["DOOR-GLASS-10"]);
    assert.ok(Math.abs(dg[0].requirement - 1.309) < 1e-9);
  });
  // Stage 42a B0: unit near misses in UNRESOLVED_MATCH (AC2 + AC4)
  const wrongUnit = (code: string, extra: Partial<Cand> = {}): Cand =>
    ({ code, componentTypeId: "ct-glass", measurementUnit: "m", active: true, rows: { glassType: "ID1", thickness: "12" }, ...extra });
  const msgs = (r: ReturnType<typeof run>) => unresolved(r, "glassPane").map((p) => p.message);

  test("AC2: an item in m is named with both units when the formula wants m\u00b2", () => {
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], [wrongUnit("GL-M")]);
    assert.equal(lines(r, "glassPane").length, 0);
    assert.deepEqual(msgs(r), ["No active GLASS inventory item matches ID1 \u00b7 12; Matches fields must be exactly glassType, thickness; skipped (different unit): GL-M (m, needs m\u00b2)"]);
  });

  test("the unit clause follows the fields clause, and is cut at 3 then 'and N more'", () => {
    const sub: Cand = { code: "A", componentTypeId: "ct-glass", measurementUnit: "m\u00b2", active: true, rows: { thickness: "12" } };
    const many = ["U1", "U2", "U3", "U4"].map((c) => wrongUnit(c));
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], [sub, ...many]);
    assert.deepEqual(msgs(r), ["No active GLASS inventory item matches ID1 \u00b7 12; Matches fields must be exactly glassType, thickness; skipped (different fields): A; skipped (different unit): U1 (m, needs m\u00b2), U2 (m, needs m\u00b2), U3 (m, needs m\u00b2) and 1 more"]);
  });

  test("an inactive wrong-unit item is not named", () => {
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], [wrongUnit("OFF", { active: false })]);
    assert.deepEqual(msgs(r), ["No active GLASS inventory item matches ID1 \u00b7 12; Matches fields must be exactly glassType, thickness"]);
  });

  test("billing is unchanged: a right-unit match still bills 2.88 and a wrong-unit twin is silent", () => {
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], [wrongUnit("GL-M"), glassItem("B", "ID1", "12")]);
    const l = lines(r, "glassPane");
    assert.deepEqual(l.map((x) => x.code), ["B"]);
    assert.ok(Math.abs(l[0].requirement - 2.88) < 1e-9);
    assert.equal(r.collector.hasAny(), false);
  });

  test("AC4: the new message text has no em dash, en dash or spaced hyphen", () => {
    const r = run(1200, 2400, glassOnly(1200, 2400), [selGlass("ID1", "12")], [wrongUnit("GL-M")]);
    for (const m of msgs(r)) {
      assert.ok(/^[^\u2013\u2014]*$/.test(m), m);
      assert.ok(!m.includes(" - "), m);
    }
  });
});
