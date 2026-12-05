/**
 * J6 — a formula set's life, seen from the projects that use it. A SuperAdmin authors a set (a copy of the
 * Test Org's cloisons body), assigns it to this run's own throwaway org, drafts a new VERSION that changes the
 * profileL / profileI formulas, assigns that — and the journey follows what the org's projects compute:
 *
 *   - a project pinned to v1 keeps computing v1 after v2 is assigned (Recompute does not re-pin);
 *   - "Update configuration" re-pins it to v2 (and drops its calculation); re-submit + Recompute compute v2;
 *   - a project created while v2 is active pins v2 directly;
 *   - the assignment is reverted inside withRecordedGlobalState (verified read-back) — the org is back on the
 *     seeded set; the sets stay locked while the org's projects pin them, and are deleted once the org is gone.
 *
 * Expected numbers: the transom-door wall and both formula variants are tests/unit/materials-evaluate.test.ts's
 * "formula set v2: transom door removes L/I" case, copied verbatim (V2_QUANTITY and its v1 / v2 requirements).
 * Assignment only ever touches this run's own throwaway org (rgr- slug, ledgered); the Test Org's active set is
 * only READ.
 */
import { test, expect, SA, createThrowawayOrg, hardDeleteOrg, json, ledgerFormulaSet, listOrgs, postFormulaSet, type FormulaSetDetail } from "../api/sa-helpers";
import { Guarded, createAllowance } from "../fixtures/clients";
import { globalStateFailuresFile, withRecordedGlobalState } from "../fixtures/global-state";
import { orgApi } from "../api/project-helpers";
import { runPassword, signIn } from "../api/sign-in";
import { doorCfg, expectLines, glassCfg, makeItemSet, orgItems, readCalc, refused, type Calculation } from "../engine/materials";
import { PLAIN, addSelection, buildRoom, designOf, typeIdIn, wallOf } from "./journey-helpers";
import cloisonsV6Body from "../../unit/fixtures/cloisons_formula_set.v6.json";

// materials-evaluate.test.ts, "cloisons formula set v2: no L/I profile or white seal above a transom door":
const V2_QUANTITY = "(partition.widthMm + partition.heightMm*(partition.leftWallLike + partition.rightWallLike) - partition.doorWidthMm) / 1000";
const V1_EXPECT = { profileL: 10, whiteSeal: 14 }; // "v1 baseline: transom door leaves L/I untouched"
const V2_EXPECT = { profileL: 9.1, profileI: 9.1, profileU: 4, whiteSeal: 13.1, acousticGasket: 26.2 };

type Body = { formulas: Array<{ id: string; quantity: string; aggregation?: string }> } & Record<string, unknown>;

test("J6: formula set author → assign → new version → assign → what pinned / re-pinned / new projects compute → revert", async ({ sa, run, ledger, playwright, baseURL }) => {
  test.setTimeout(420_000);

  // ── author v1: a copy of the Test Org's active (cloisons) body — READ only ────
  const testOrgRow = (await listOrgs(sa)).find((o) => o.slug === run.testOrg.slug)!;
  const source = (await json<{ formulaSet: FormulaSetDetail }>(await sa.get(`${SA}/formula-sets/${testOrgRow.activeFormulaSetId}`))).formulaSet;
  expect(`${source.name} v${source.version}`, "the copied tuples belong to cloisons v1").toBe("cloisons_formula_set v1");
  const name = `${run.prefix}fs-j6-${Date.now().toString(36)}`;
  const r1 = await postFormulaSet(sa, ledger, { name, body: source.body });
  const v1 = (await json<{ formulaSet: FormulaSetDetail }>(r1, 201)).formulaSet;
  expect(v1).toMatchObject({ name, version: 1, locked: false });

  const org = await createThrowawayOrg(sa, { run, ledger }, "k");
  const B = (p: string) => orgApi(org.slug, p);
  const ctx = await playwright.request.newContext({ baseURL, extraHTTPHeaders: process.env.VERCEL_AUTOMATION_BYPASS_SECRET ? { "x-vercel-protection-bypass": process.env.VERCEL_AUTOMATION_BYPASS_SECRET } : {} });
  let v2: FormulaSetDetail | undefined;
  let v3: FormulaSetDetail | undefined;
  let v4: FormulaSetDetail | undefined;
  let v5: FormulaSetDetail | undefined;
  try {
    expect((await signIn(ctx, org.slug, "admin", runPassword())).status()).toBe(200);
    const admin = new Guarded(ctx, createAllowance([org.slug], [org.id]));
    const glass = await makeItemSet(orgItems(admin, org.slug), run.prefix, "GLASS", "j6g");
    const door = await makeItemSet(orgItems(admin, org.slug), run.prefix, "DOOR", "j6d");
    // Make the items real dropdown choices of the org's (own, throwaway) configuration: "Update configuration"
    // re-validates every saved component against the org's option lists and refuses values outside them.
    const allowCodes = async (code: "GLASS" | "DOOR", parent: string, codes: Record<string, string>) => {
      const id = await typeIdIn(admin, org.slug, code);
      const path = B(`/component-types/${id}/field-values`);
      type Cfg = Record<string, { options?: string[]; valueMap?: Record<string, string[]> }>;
      const cfg = structuredClone((await json<{ componentType: { fieldOptionsConfig: Cfg | null } }>(await admin.get(path))).componentType.fieldOptionsConfig ?? {});
      for (const [field, value] of Object.entries(codes)) {
        const vm = (cfg[field] ??= {}).valueMap ??= {};
        vm[parent] = [...new Set([...(vm[parent] ?? []), value])];
      }
      await json(await admin.put(path, { data: { fieldOptionsConfig: cfg } }));
    };
    await allowCodes("GLASS", "ID1", glass.codes); // the code fields depend on glassType
    await allowCodes("DOOR", "Simple Glass", door.codes); // … and on doorType
    /** A 4000 × 3000 wall/wall wall with the unit test's transom-door design; returns the project id. */
    const transomProject = async (label: string) => {
      const p = await json<{ project: { id: string; formulaSetId: string } }>(await admin.post(B("/projects"), { data: { name: `${run.prefix}j6-${label}`, currency: "AED", projectLocation: "Dubai UAE" } }), 201);
      const { partitionIds: [w] } = await buildRoom(admin, org.slug, run.prefix, p.project.id, [wallOf(4000, 3000), PLAIN, PLAIN, PLAIN]);
      const gs = await addSelection(admin, org.slug, p.project.id, "GLASS", `${run.prefix}J6 Glass`, glassCfg(glass));
      const ds = await addSelection(admin, org.slug, p.project.id, "DOOR", `${run.prefix}J6 Door`, doorCfg(door));
      const design = designOf([[1033, [[3000, gs]]], [900, [[1000, gs], [2000, ds]]], [1033, [[3000, gs]]], [1034, [[3000, gs]]]]);
      await json(await admin.patch(B(`/partitions/${w}`), { data: { heightMm: 3000, design } }));
      return p.project;
    };
    const submit = async (projectId: string): Promise<Calculation> => {
      await json(await admin.post(B(`/projects/${projectId}/submit-design`)));
      return readCalc(admin, org.slug, projectId);
    };
    const recompute = async (projectId: string): Promise<Calculation> => {
      await json(await admin.post(B(`/projects/${projectId}/recompute`)));
      return readCalc(admin, org.slug, projectId);
    };
    const assign = async (id: string) => {
      const r = await json<{ org: { activeFormulaSetId: string; formulaSetLabel: string }; warnings: unknown[] }>(await sa.patch(`${SA}/orgs/${org.id}`, { data: { formulaSetId: id } }));
      expect(r.warnings, "the authored set is structurally compatible with the org's starter catalog").toEqual([]);
      return r.org;
    };

    const spec = {
      key: `org ${org.slug}.activeFormulaSetId`,
      read: async () => (await listOrgs(sa)).find((o) => o.id === org.id)?.activeFormulaSetId ?? null,
      write: async (v: unknown) => {
        await json(await sa.patch(`${SA}/orgs/${org.id}`, { data: { formulaSetId: v } }));
      },
    };
    let pinned = "";
    await withRecordedGlobalState(
      spec,
      async () => {
        expect(await assign(v1.id)).toMatchObject({ activeFormulaSetId: v1.id, formulaSetLabel: `${name} v1` });
      },
      async () => {
        // a project created now pins v1 and computes the v1 tuple
        const p1 = await transomProject("p1");
        pinned = p1.id;
        expect(p1.formulaSetId).toBe(v1.id);
        const k1 = await submit(p1.id);
        expect(k1.formulaSet).toEqual({ name, version: 1 });
        expectLines(k1.materialList, glass, V1_EXPECT, "v1");

        // new version (draft, body copied) → change profileL / profileI exactly as the unit test's v2
        const rv = await sa.post(`${SA}/formula-sets/${v1.id}/version`, { data: {} });
        v2 = (await json<{ formulaSet: FormulaSetDetail }>(rv, 201)).formulaSet;
        ledgerFormulaSet(sa, ledger, v2);
        expect(v2).toMatchObject({ name, version: 2, locked: false });
        expect(v2.body).toEqual(v1.body);
        const body = structuredClone(v2.body) as Body;
        for (const f of body.formulas) if (f.id === "profileL" || f.id === "profileI") f.quantity = V2_QUANTITY;
        await json(await sa.patch(`${SA}/formula-sets/${v2.id}`, { data: { body } }));
        expect(await assign(v2.id)).toMatchObject({ activeFormulaSetId: v2.id, formulaSetLabel: `${name} v2` });

        // the pinned project does not move: Recompute still computes v1
        const k1r = await recompute(p1.id);
        expect(k1r.formulaSet, "Recompute uses the project's pinned set").toEqual({ name, version: 1 });
        expect(k1r.materialList).toEqual(k1.materialList);

        // Update configuration offers — and applies — the formula change; it drops the calculation
        const prev = await json<{ needsUpdate: boolean; formula: { changed: boolean; from: string; to: string; problem: string | null } }>(await admin.get(B(`/projects/${p1.id}/config-update`)));
        expect(prev.needsUpdate).toBe(true);
        expect(prev.formula).toEqual({ changed: true, from: `${name} v1`, to: `${name} v2`, problem: null });
        expect(await json(await admin.post(B(`/projects/${p1.id}/config-update`), { data: {} }))).toEqual({ ok: true, updatedSelections: 0 });
        expect((await admin.get(B(`/projects/${p1.id}/calculation`))).status(), "re-pinning drops the old calculation").toBe(404);
        expect((await json<{ project: { formulaSetId: string; designSubmittedAt: string | null } }>(await admin.get(B(`/projects/${p1.id}`)))).project).toMatchObject({ formulaSetId: v2!.id, designSubmittedAt: null });

        // re-submit → v2; Recompute → the same v2 list, later computedAt
        const k2 = await submit(p1.id);
        expect(k2.formulaSet).toEqual({ name, version: 2 });
        expectLines(k2.materialList, glass, V2_EXPECT, "v2");
        const k2r = await recompute(p1.id);
        expect(k2r.materialList).toEqual(k2.materialList);
        expect(Date.parse(k2r.computedAt)).toBeGreaterThan(Date.parse(k2.computedAt));

        // a project created while v2 is active pins v2 directly
        const p2 = await transomProject("p2");
        expect(p2.formulaSetId).toBe(v2!.id);
        expectLines((await submit(p2.id)).materialList, glass, V2_EXPECT, "new project on v2");

        // lock state follows the pins: v1 lost its org (→ v2) and its only project (re-pinned) → unlocked;
        // v2 is held by the org and both projects + their calculations
        const detail = async (id: string) => (await json<{ formulaSet: FormulaSetDetail }>(await sa.get(`${SA}/formula-sets/${id}`))).formulaSet;
        expect(await detail(v1.id)).toMatchObject({ locked: false, inUseBy: { orgCount: 0, projectCount: 0, calculationCount: 0 } });
        expect(await detail(v2!.id)).toMatchObject({ locked: true, inUseBy: { orgCount: 1, projectCount: 2, calculationCount: 2 } });

        // Stage 39 (Q-D37) perRun: v3 = v2 with aggregation "perRun" on profileL only. Two identical 4000 x 3000 glass
        // walls (wall/wall each, no door) need 10 m of L each: pooled 20 m / 3 = 7 sticks, perRun 4 + 4 = 8 sticks.
        // profileI (still pooled) shows the difference inside one project; the requirement is the plain total either way.
        const rv3 = await sa.post(`${SA}/formula-sets/${v2!.id}/version`, { data: {} });
        v3 = (await json<{ formulaSet: FormulaSetDetail }>(rv3, 201)).formulaSet;
        ledgerFormulaSet(sa, ledger, v3);
        expect(v3).toMatchObject({ name, version: 3, locked: false });
        const body3 = structuredClone(v3.body) as Body;
        for (const f of body3.formulas) if (f.id === "profileL") (f as Record<string, unknown>).aggregation = "perRun";
        const patched = (await json<{ formulaSet: FormulaSetDetail }>(await sa.patch(`${SA}/formula-sets/${v3.id}`, { data: { body: body3 } }))).formulaSet;
        expect((patched.body as Body).formulas.find((f) => f.id === "profileL"), "the aggregation key is stored verbatim").toMatchObject({ aggregation: "perRun" });
        expect(await assign(v3.id)).toMatchObject({ activeFormulaSetId: v3.id, formulaSetLabel: `${name} v3` });
        const p3 = await json<{ project: { id: string; formulaSetId: string } }>(await admin.post(B("/projects"), { data: { name: `${run.prefix}j6-p3`, currency: "AED", projectLocation: "Dubai UAE" } }), 201);
        expect(p3.project.formulaSetId).toBe(v3.id);
        const { partitionIds } = await buildRoom(admin, org.slug, run.prefix, p3.project.id, [wallOf(4000, 3000), PLAIN, wallOf(4000, 3000), PLAIN]);
        expect(partitionIds).toHaveLength(2);
        const gs3 = await addSelection(admin, org.slug, p3.project.id, "GLASS", `${run.prefix}J6 Glass 3`, glassCfg(glass));
        for (const pid of partitionIds) {
          await json(await admin.patch(B(`/partitions/${pid}`), { data: { heightMm: 3000, design: designOf([[4000, [[3000, gs3]]]]) } }));
        }
        const k3 = await submit(p3.project.id);
        expect(k3.formulaSet).toEqual({ name, version: 3 });
        expectLines(k3.materialList, glass, { profileL: { requirement: 20, quantity: 8 }, profileI: { requirement: 20, quantity: 7 }, profileU: { requirement: 8, quantity: 3 } }, "v3 perRun");
        expect((await recompute(p3.project.id)).materialList, "Recompute keeps the perRun quantity").toEqual(k3.materialList);

        // Hotfix AC8: v4 = v3 body with profileL/I replaced by the eight v5 bottom+edge formulas and
        // acousticGasket/whiteSeal set to the v5 (numerically unchanged) inline expressions.
        // The reported room: closed, [PLAIN, PLAIN, Bottom 4000x4000 (glass1200 door1300 glass1500), Left 3000x4000].
        // Expected: L req 17.7 qty 8, I req 17.7 qty 8, gasket req 46.8, white seal req 23.4.
        const rv4 = await sa.post(`${SA}/formula-sets/${v3!.id}/version`, { data: {} });
        v4 = (await json<{ formulaSet: FormulaSetDetail }>(rv4, 201)).formulaSet;
        ledgerFormulaSet(sa, ledger, v4);
        expect(v4).toMatchObject({ name, version: 4, locked: false });
        const body4 = structuredClone(v4.body) as Body;
        // Replace profileL and profileI with their four sub-formulas each; update gasket and seal.
        // Spread the original formula to preserve slot/grain/unit/materialCode; override id/quantity, and
        // explicitly clear aggregation on the bottom entries (pool) while setting perRun on the three edge entries.
        const v4Formulas: Body["formulas"] = [];
        for (const f of body4.formulas) {
          if (f.id === "profileL") {
            v4Formulas.push(
              { ...f, id: "profileLBottom", quantity: "(partition.widthMm - partition.doorWidthMm) / 1000", aggregation: undefined },
              { ...f, id: "profileLLeftWallEdge", quantity: "partition.heightMm * partition.leftWallLike / 1000", aggregation: "perRun" },
              { ...f, id: "profileLRightWallEdge", quantity: "partition.heightMm * partition.rightWallLike / 1000", aggregation: "perRun" },
              { ...f, id: "profileLRightGlassCorner", quantity: "partition.heightMm * partition.rightDegree / 1000", aggregation: "perRun" },
            );
          } else if (f.id === "profileI") {
            v4Formulas.push(
              { ...f, id: "profileIBottom", quantity: "(partition.widthMm - partition.doorWidthMm) / 1000", aggregation: undefined },
              { ...f, id: "profileILeftWallEdge", quantity: "partition.heightMm * partition.leftWallLike / 1000", aggregation: "perRun" },
              { ...f, id: "profileIRightWallEdge", quantity: "partition.heightMm * partition.rightWallLike / 1000", aggregation: "perRun" },
              { ...f, id: "profileIRightGlassCorner", quantity: "partition.heightMm * partition.rightDegree / 1000", aggregation: "perRun" },
            );
          } else if (f.id === "acousticGasket") {
            v4Formulas.push({ ...f, quantity: "2*calc.profileU + 2*(partition.widthMm + partition.heightMm*(partition.leftWallLike + partition.rightWallLike + partition.rightDegree) - partition.doorWidthMm) / 1000" });
          } else if (f.id === "whiteSeal") {
            v4Formulas.push({ ...f, quantity: "calc.profileU + (partition.widthMm + partition.heightMm*(partition.leftWallLike + partition.rightWallLike + partition.rightDegree) - partition.doorWidthMm) / 1000" });
          } else {
            v4Formulas.push(f);
          }
        }
        body4.formulas = v4Formulas;
        const patched4 = (await json<{ formulaSet: FormulaSetDetail }>(await sa.patch(`${SA}/formula-sets/${v4.id}`, { data: { body: body4 } }))).formulaSet;
        // Verify the stored body matches the v5 shape: bottom entries must have no aggregation (pool),
        // edge entries must carry aggregation "perRun". This distinguishes pool from perRun for the
        // bottom: pool = ceil(total/perUnit), perRun = sum of ceil(each_partition/perUnit).
        const pf4 = (patched4.body as Body).formulas;
        expect(pf4.find((f) => f.id === "profileLBottom")?.aggregation, "profileLBottom must be pool (no aggregation key)").toBeUndefined();
        expect(pf4.find((f) => f.id === "profileIBottom")?.aggregation, "profileIBottom must be pool (no aggregation key)").toBeUndefined();
        expect(pf4.find((f) => f.id === "profileLLeftWallEdge")?.aggregation, "profileLLeftWallEdge must be perRun").toBe("perRun");
        expect(pf4.find((f) => f.id === "profileILeftWallEdge")?.aggregation, "profileILeftWallEdge must be perRun").toBe("perRun");
        expect(await assign(v4.id)).toMatchObject({ activeFormulaSetId: v4.id, formulaSetLabel: `${name} v4` });

        // Build the reported room: closed, [PLAIN, PLAIN, Bottom(4000x4000), Left(3000x4000)].
        const p4 = await json<{ project: { id: string; formulaSetId: string } }>(await admin.post(B("/projects"), { data: { name: `${run.prefix}j6-p4`, currency: "AED", projectLocation: "Dubai UAE" } }), 201);
        expect(p4.project.formulaSetId).toBe(v4.id);
        const { partitionIds: p4Ids } = await buildRoom(admin, org.slug, run.prefix, p4.project.id, [PLAIN, PLAIN, wallOf(4000, 4000), wallOf(3000, 4000)]);
        expect(p4Ids).toHaveLength(2);
        const [bottomId, leftId] = p4Ids;
        const gs4 = await addSelection(admin, org.slug, p4.project.id, "GLASS", `${run.prefix}J6 Glass 4`, glassCfg(glass));
        const ds4 = await addSelection(admin, org.slug, p4.project.id, "DOOR", `${run.prefix}J6 Door 4`, doorCfg(door));
        // Bottom Wall: glass 1200 mm, full-height door 1300 mm, glass 1500 mm (all 4000 mm high).
        await json(await admin.patch(B(`/partitions/${bottomId}`), { data: { heightMm: 4000, design: designOf([[1200, [[4000, gs4]]], [1300, [[4000, ds4]]], [1500, [[4000, gs4]]]]) } }));
        // Left Wall: all glass 3000 mm wide, 4000 mm high.
        await json(await admin.patch(B(`/partitions/${leftId}`), { data: { heightMm: 4000, design: designOf([[3000, [[4000, gs4]]]]) } }));
        // Submit Design: expect L req 17.7 qty 8, I req 17.7 qty 8, gasket 46.8, white seal 23.4.
        const k4 = await submit(p4.project.id);
        expect(k4.formulaSet).toEqual({ name, version: 4 });
        expectLines(k4.materialList, glass, {
          profileL: { requirement: 17.7, quantity: 8 },
          profileI: { requirement: 17.7, quantity: 8 },
          profileU: { requirement: 5.7, quantity: 2 },
          acousticGasket: 46.8,
          whiteSeal: 23.4,
        }, "v4 v5-shape reported room");
        expect((await recompute(p4.project.id)).materialList, "Recompute keeps the v4 quantities").toEqual(k4.materialList);

        // Batch 2 AC3: v5 = Stage 40 v6 body (36 formulas: doorCloser, framedDoorSeal, doorGlass, glassPane).
        // Q-D70: doorCloser / framedDoorSeal read the catalog params doorCloserCode / framedDoorSealCode; their items do not exist yet.
        // Submit Design with a door cell is refused with UNRESOLVED_CODE for each.
        const rv5 = await sa.post(`${SA}/formula-sets/${v4!.id}/version`, { data: {} });
        v5 = (await json<{ formulaSet: FormulaSetDetail }>(rv5, 201)).formulaSet;
        ledgerFormulaSet(sa, ledger, v5);
        expect(v5).toMatchObject({ name, version: 5, locked: false });
        await json(await sa.patch(`${SA}/formula-sets/${v5.id}`, { data: { body: cloisonsV6Body } }));
        // Stage 40 T0/T1: the Stage 40 v6 body reads nine DOOR params the starter catalog does not have (the compatibility
        // check only warns: the org PATCH route saves and returns 200 with missing_param warnings). Add them to THIS throwaway org's own DOOR type (SuperAdmin
        // route, org id from createThrowawayOrg); free-text fields, because the schema has no number type (runbook step 2 says
        // "number": a plain `field` whose decimal values are matched canonically, lib/inventory-matches.ts).
        const doorTypeId = await typeIdIn(admin, org.slug, "DOOR");
        const doorType = (await json<{ componentType: { fieldsSchema: Array<Record<string, unknown>> } }>(await sa.get(`${SA}/component-types/${doorTypeId}?orgId=${org.id}`))).componentType;
        const addField = (key: string, label: string, required: boolean) => ({ key, label, type: "field", required, basic: false });
        const newFields = [
          addField("isDoubleLeaf", "Double Leaf", false),
          addField("cornerConnBigLeafCode", "Corner Connector Big (Leaf)", false),
          addField("handleCode", "Handle Code", false),
          addField("floorMachineCode", "Floor Machine Code", false),
          addField("patchFittingCode", "Patch Fitting Code", false),
          addField("dropSealCode", "Drop Seal Code", false),
          addField("doorCloserCode", "Door Closer Code", false),
          addField("framedDoorSealCode", "Framed Door Seal Code", false),
          { key: "doorThickness", label: "Door Thickness", type: "field", required: true, basic: true },
        ];
        // Q-D70: the compatibility check only WARNS (S25-13, 200 with warnings): before the two new code fields exist,
        // assigning the v6 body names both as missing params; after the fields are added (next line) it is clean.
        const early = await json<{ warnings: Array<{ kind: string; code: string; key?: string }> }>(await sa.patch(`${SA}/orgs/${org.id}`, { data: { formulaSetId: v5.id } }));
        for (const key of ["doorCloserCode", "framedDoorSealCode"]) {
          expect(early.warnings.some((w) => w.kind === "missing_param" && w.code === "DOOR" && w.key === key), `${key} warned as missing`).toBe(true);
        }
        await json(await sa.patch(`${SA}/component-types/${doorTypeId}`, { data: { orgId: org.id, fieldsSchema: [...doorType.fieldsSchema, ...newFields] } }));
        expect(await assign(v5.id)).toMatchObject({ activeFormulaSetId: v5.id, formulaSetLabel: `${name} v5` });

        // Build a project with a door cell using the existing door items.
        // Note: v6 uses cornerConnBigLeafCode (not cornerConnBigCode) so a MISSING_PARAM will appear for
        // cornerConnBig; that is acceptable — the test only asserts the UNRESOLVED_CODE for the closer code.
        const p5 = await json<{ project: { id: string; formulaSetId: string } }>(await admin.post(B("/projects"), { data: { name: `${run.prefix}j6-p5`, currency: "AED", projectLocation: "Dubai UAE" } }), 201);
        expect(p5.project.formulaSetId).toBe(v5.id);
        const { partitionIds: p5Ids } = await buildRoom(admin, org.slug, run.prefix, p5.project.id, [PLAIN, wallOf(2000, 3000), PLAIN]);
        expect(p5Ids).toHaveLength(1);
        const [p5WallId] = p5Ids;
        // Use plain doorCfg (hasLeaf:"Yes") — doorCloser/framedDoorSeal fire when hasLeaf=='Yes',
        // quantity defaults to 1 (isDoubleLeaf is absent/falsy). The closer and seal codes come from the catalog params set in door5Cfg (Q-D70).
        const handleCode = `${run.prefix}j6-handle`.toUpperCase();
        const bigLeafCode = `${run.prefix}j6-biglf`.toUpperCase();
        for (const c of [handleCode, bigLeafCode]) await json(await admin.post(B("/inventory"), { data: { code: c, name: `${c} name`, measurementUnit: "pieces", perUnitQuantity: 1, active: true } }), 201);
        const closerCode = `${run.prefix}j6-closer`.toUpperCase();
        const sealCode = `${run.prefix}j6-fdseal`.toUpperCase();
        const door5Cfg = (thickness: string) => doorCfg(door, { isDoubleLeaf: "No", handleCode, cornerConnBigLeafCode: bigLeafCode, doorCloserCode: closerCode, framedDoorSealCode: sealCode, doorThickness: thickness });
        const ds5 = await addSelection(admin, org.slug, p5.project.id, "DOOR", `${run.prefix}J6 Door 5`, door5Cfg("10"));
        await json(await admin.patch(B(`/partitions/${p5WallId}`), { data: { heightMm: 3000, design: designOf([[2000, [[3000, ds5]]]]) } }));
        // Stage 41 B0 (Stage 40 bugs-3 MINOR): a DOOR m2 item carrying ONLY doorThickness (no doorType) has a different Matches
        // field set than the exact pair the formula needs (exactKeys, Q-D69), so it is skipped and named in the refusal message.
        const thicknessOnlyCode = `${run.prefix}j6-dtonly`.toUpperCase();
        const thicknessOnly = await admin.post(B("/inventory"), { data: { code: thicknessOnlyCode, name: `${thicknessOnlyCode} name`, measurementUnit: "m²", perUnitQuantity: 1, soldInWholePacks: false, componentTypeId: doorTypeId, attributes: { doorThickness: "10" }, active: true } });
        expect(thicknessOnly.status(), await thicknessOnly.text()).toBe(201);
        // Submit Design: expect 422 — the closer and framed door seal codes are not in this org's inventory.
        const submitResp5 = await admin.post(B(`/projects/${p5.project.id}/submit-design`), { data: {} });
        const { problems: p5Problems } = await refused(submitResp5);
        expect(p5Problems.some((p) => p.kind === "UNRESOLVED_CODE" && p.code === closerCode), "the closer code must give UNRESOLVED_CODE").toBe(true);
        expect(p5Problems.some((p) => p.kind === "UNRESOLVED_CODE" && p.code === sealCode), "the framed door seal code must give UNRESOLVED_CODE").toBe(true);
        // Batch 3 AC1 (j6): doorGlass formula fires for the door cell; no DOOR-typed m² item with exactly the Matches
        // rows doorType + doorThickness exists in this throwaway org yet (the DOOR type has both fields, schema step
        // above), so it gives UNRESOLVED_MATCH.
        expect(p5Problems.some((p) => p.kind === "UNRESOLVED_MATCH" && p.locus?.formulaId === "doorGlass"), "doorGlass must give UNRESOLVED_MATCH").toBe(true);
        const doorGlassMiss = p5Problems.find((p) => p.kind === "UNRESOLVED_MATCH" && p.locus?.formulaId === "doorGlass");
        expect(doorGlassMiss!.message, "the doorThickness-only item is named as skipped").toContain(`Matches fields must be exactly doorType, doorThickness; skipped (different fields): ${thicknessOnlyCode}`);

        // Stage 40 T1 (Batch 3 API AC2 + UI-AC3 data): a DOOR-typed m2 item with exactly the Matches rows doorType + doorThickness
        // (exactKeys, Q-D69; doorType "Simple Glass" is what doorCfg uses) bills the door glass.
        for (const code of [closerCode, sealCode]) await json(await admin.post(B("/inventory"), { data: { code, name: `${code} name`, measurementUnit: "pieces", perUnitQuantity: 1, active: true } }), 201);
        const glassItem = async (thickness: string) => {
          const code = `${run.prefix}j6-dg${thickness}`.toUpperCase();
          const r = await admin.post(B("/inventory"), { data: { code, name: `${code} name`, measurementUnit: "m²", perUnitQuantity: 1, soldInWholePacks: false, componentTypeId: doorTypeId, attributes: { doorType: "Simple Glass", doorThickness: thickness }, active: true } });
          expect(r.status(), await r.text()).toBe(201);
          return code;
        };
        const dg10 = await glassItem("10");
        const submitted10 = await admin.post(B(`/projects/${p5.project.id}/submit-design`), { data: {} });
        expect(submitted10.status(), await submitted10.text()).toBe(200);
        const calc10 = await readCalc(admin, org.slug, p5.project.id);
        const line10 = calc10.materialList.find((l) => l.code === dg10);
        expect(line10, "door glass for thickness 10 bills as its own line").toBeTruthy();
        expect(line10).toMatchObject({ unit: "m²" });
        // Q-D68: the 2000 x 3000 door cell bills (2000 - 220) x (3000 - 175) / 1e6 = 5.0285 m2 (requirement exact; quantity rounded to 2 decimal places, not whole packs)
        expect(line10!.requirement).toBeCloseTo(5.0285, 6);
        expect(line10!.quantity).toBe(5.03);
        expect(calc10.materialList.find((l) => l.code === closerCode)).toMatchObject({ quantity: 1 });
        expect(calc10.materialList.find((l) => l.code === sealCode)).toMatchObject({ quantity: 1 });
        // thickness 12 with no 12 item: UNRESOLVED_MATCH again; adding the 12 item resolves it and bills only that item
        await json(await admin.patch(B(`/selections/${ds5}`), { data: { config: door5Cfg("12") } }));
        const refused12 = await refused(await admin.post(B(`/projects/${p5.project.id}/submit-design`), { data: {} }));
        expect(refused12.problems.some((p) => p.kind === "UNRESOLVED_MATCH" && p.locus?.formulaId === "doorGlass"), "thickness 12 has no item").toBe(true);
        const dg12 = await glassItem("12");
        const submitted12 = await admin.post(B(`/projects/${p5.project.id}/submit-design`), { data: {} });
        expect(submitted12.status(), await submitted12.text()).toBe(200);
        const calc12 = await readCalc(admin, org.slug, p5.project.id);
        const line12 = calc12.materialList.find((l) => l.code === dg12);
        expect(line12).toMatchObject({ unit: "m²" });
        expect(line12!.requirement).toBeCloseTo(5.0285, 6);
        expect(calc12.materialList.find((l) => l.code === dg10), "the 10 item is not billed for a 12 door").toBeUndefined();

        // Stage 40 Batch 7 (Q-D68): glassPane bills the whole partition (width x height) on a GLASS item matched by
        // Glass type + Thickness (exactKeys, Q-D69: no other rows). A glass-only 2000 x 3000 wall: no GLASS item gives UNRESOLVED_MATCH, then the item bills 6 m2.
        const p6 = await json<{ project: { id: string; formulaSetId: string } }>(await admin.post(B("/projects"), { data: { name: `${run.prefix}j6-p6`, currency: "AED", projectLocation: "Dubai UAE" } }), 201);
        expect(p6.project.formulaSetId).toBe(v5.id);
        const { partitionIds: [p6WallId] } = await buildRoom(admin, org.slug, run.prefix, p6.project.id, [PLAIN, wallOf(2000, 3000), PLAIN]);
        const gs6 = await addSelection(admin, org.slug, p6.project.id, "GLASS", `${run.prefix}J6 Glass 6`, glassCfg(glass));
        await json(await admin.patch(B(`/partitions/${p6WallId}`), { data: { heightMm: 3000, design: designOf([[2000, [[3000, gs6]]]]) } }));
        const refused6 = await refused(await admin.post(B(`/projects/${p6.project.id}/submit-design`), { data: {} }));
        expect(refused6.problems.some((p) => p.kind === "UNRESOLVED_MATCH" && p.locus?.formulaId === "glassPane"), "no GLASS item for ID1 / 12").toBe(true);
        const glassTypeId = await typeIdIn(admin, org.slug, "GLASS");
        const paneCode = `${run.prefix}j6-pane`.toUpperCase();
        const paneRes = await admin.post(B("/inventory"), { data: { code: paneCode, name: `${paneCode} name`, measurementUnit: "m²", perUnitQuantity: 1, soldInWholePacks: false, componentTypeId: glassTypeId, attributes: { glassType: "ID1", thickness: "12" }, active: true } });
        expect(paneRes.status(), await paneRes.text()).toBe(201);
        const submitted6 = await admin.post(B(`/projects/${p6.project.id}/submit-design`), { data: {} });
        expect(submitted6.status(), await submitted6.text()).toBe(200);
        const pane = (await readCalc(admin, org.slug, p6.project.id)).materialList.find((l) => l.code === paneCode);
        expect(pane, "the matched GLASS item bills the whole partition").toBeTruthy();
        expect(pane).toMatchObject({ unit: "m²", requirement: 6, quantity: 6 });
      },
      globalStateFailuresFile(run.storageDir),
    );
    expect(await spec.read(), "assignment reverted to the seeded set").toBe(run.formulaSetId);
    // a revert never rewrites pins: the org's projects keep v2 → v2 stays undeletable; the unused v1 deletes
    expect(await json(await sa.delete(`${SA}/formula-sets/${v2!.id}`), 409)).toEqual({
      error: "Formula set is in use and cannot be deleted",
      inUseBy: { orgCount: 0, projectCount: 2, calculationCount: 2 },
    });
    expect((await json<{ project: { formulaSetId: string } }>(await admin.get(B(`/projects/${pinned}`)))).project.formulaSetId).toBe(v2!.id);
    expect(await json(await sa.delete(`${SA}/formula-sets/${v1.id}`))).toEqual({ id: v1.id });
    ledger.remove(v1.id);
  } finally {
    await ctx.dispose();
  }

  // the org (and with it every pin) goes; then v2 can go too
  await hardDeleteOrg(sa, org.id);
  ledger.remove(org.id);
  expect(await json(await sa.delete(`${SA}/formula-sets/${v2!.id}`))).toEqual({ id: v2!.id });
  ledger.remove(v2!.id);
  expect(await json(await sa.delete(`${SA}/formula-sets/${v3!.id}`))).toEqual({ id: v3!.id });
  ledger.remove(v3!.id);
  // v5 is a child of v4; delete it first so v4 can be deleted.
  expect(await json(await sa.delete(`${SA}/formula-sets/${v5!.id}`))).toEqual({ id: v5!.id });
  ledger.remove(v5!.id);
  expect(await json(await sa.delete(`${SA}/formula-sets/${v4!.id}`))).toEqual({ id: v4!.id });
  ledger.remove(v4!.id);
  expect((await sa.get(`${SA}/formula-sets/${v2!.id}`)).status()).toBe(404);
});
