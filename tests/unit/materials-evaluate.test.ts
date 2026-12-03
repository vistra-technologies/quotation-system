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

// ─── Stage 39 (Q-D38): v5 corner pair worked example (Unit AC3) ───────────────

import cloisonsV5 from "./fixtures/cloisons_formula_set.v5.json";
import { resolveAndAggregate } from "../../lib/materials/resolve";
import type { InventoryRow } from "../../lib/data/inventory";

describe("v5 fixture worked example (perRun L and I)", () => {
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
  const sum = (id: string) => result4.rawLines.filter((l) => l.formulaId === id).reduce((a, l) => a + l.requirement, 0);

  test("profileL and profileI are 24.8 m over 4 corner pairs (6.7 + 5.7 + 6.7 + 5.7)", () => {
    assert.ok(Math.abs(sum("profileL") - 24.8) < 1e-9);
    assert.ok(Math.abs(sum("profileI") - 24.8) < 1e-9);
    assert.equal(sum("profileU"), 14);
  });

  test("lines carry the formula aggregation (profileL/I perRun, profileU pool)", () => {
    const agg = (id: string) => [...new Set(result4.rawLines.filter((l) => l.formulaId === id).map((l) => l.aggregation))];
    assert.deepEqual(agg("profileL"), ["perRun"]);
    assert.deepEqual(agg("profileI"), ["perRun"]);
    assert.deepEqual(agg("profileU"), ["pool"]);
  });

  test("through resolveAndAggregate: L sticks 10, gasket 77.6 m, white seal 38.8 m", () => {
    const c = new ProblemCollector();
    const list = resolveAndAggregate(result4.rawLines, inventory, c, new Map(), new Map());
    const by = (code: string) => list.find((l) => l.code === code);
    assert.equal(by("L-LUF-01")?.quantity, 10);
    assert.equal(by("I-LUF-01")?.quantity, 10);
    assert.equal(by("U-LUF-01")?.quantity, 5);
    assert.ok(Math.abs((by("AGASK-001")?.requirement ?? 0) - 77.6) < 1e-9);
    assert.ok(Math.abs((by("WSEAL-001")?.requirement ?? 0) - 38.8) < 1e-9);
  });

  test("3 glass partitions + one wall side give 4 height pairs", () => {
    const sides = [plainSide("s0"), partitionSide("s1", "p1"), partitionSide("s2", "p2"), partitionSide("s3", "p3")];
    const r = run(sides, [3000, 3000, 3000]);
    const l = r.rawLines.filter((x) => x.formulaId === "profileL").reduce((a, x) => a + x.requirement, 0);
    const widths = 9.0;
    assert.ok(Math.abs(l - (widths + 4 * 2.7)) < 1e-9, `profileL ${l}`);
  });
});

// ─── Hotfix: v6 fixture (bottom pool + perRun corner edges) ──────────────────

import cloisonsV6 from "./fixtures/cloisons_formula_set.v6.json";

describe("v6 fixture: vertical only L and I per corner edge (hotfix-2026-12-03)", () => {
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

  // AC1: v6 has 32 formulas; profileL/I absent; 8 replacement ids present; pooling flags correct.
  test("AC1: v6 has 32 formulas; profileL and profileI are absent; the 8 replacement ids are present", () => {
    const ids = (cloisonsV6 as { formulas: Array<{ id: string }> }).formulas.map((f) => f.id);
    assert.equal(ids.length, 32, `expected 32, got ${ids.length}`);
    assert.ok(!ids.includes("profileL"), "profileL must be removed in v6");
    assert.ok(!ids.includes("profileI"), "profileI must be removed in v6");
    for (const id of ["profileLBottom", "profileLLeftWallEdge", "profileLRightWallEdge", "profileLRightGlassCorner",
      "profileIBottom", "profileILeftWallEdge", "profileIRightWallEdge", "profileIRightGlassCorner"]) {
      assert.ok(ids.includes(id), `${id} must be present in v6`);
    }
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
});
