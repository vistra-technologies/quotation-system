/**
 * Stage 37 Batch 2 (API AC4): `materialMatch` on the live engine.
 *
 * Runs entirely in the run's throwaway org B, with a formula set and a component type THIS test creates (rgr-
 * names, the set ledgered; the type and the items go with org B at teardown). The set carries the provisional
 * `glassPane` rule (a test fixture only, Q-D4: never seeded or published as product data). It is assigned to org B
 * through withRecordedGlobalState (org B's activeFormulaSetId is reverted and re-read), and the projects pinned to
 * it are deleted before the test ends, so the Cleaner can delete the set (a set in use is locked).
 *
 * The type has two free-text fields (`grade`, `size`), so its Matches rows need no org option wiring.
 */
import { globalStateFailuresFile, withRecordedGlobalState } from "../fixtures/global-state";
import { test, expect, SA, tag, json, expectStatus, listOrgs, postFormulaSet } from "../api/sa-helpers";
import { orgApi } from "../api/project-helpers";
import { readCalc, refused } from "./materials";
import { openAs } from "../pages/page-helpers";
import { orgUrl } from "../../e2e/helpers";


test.setTimeout(240_000);

test.describe("materialMatch on the live engine (throwaway org B)", () => {
  test("two matching items bill two lines at the same area; zero match -> UNRESOLVED_MATCH; inactive only -> INACTIVE_ITEM", async ({ sa, orgB, run, ledger }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const code = `RGRMT${tag()}`.toUpperCase();
    const projectIds: string[] = [];

    // the component type (SuperAdmin route, org B only)
    const cats = await json<{ categories: { id: string }[] }>(await sa.get(`${SA}/component-categories?orgId=${run.orgB.id}`));
    const field = (key: string) => ({ key, label: key, type: "field", required: false, basic: true });
    const ct = await json<{ componentType: { id: string } }>(
      await sa.post(`${SA}/component-types`, {
        data: { orgId: run.orgB.id, code, name: `${run.prefix}match-type`, categoryId: cats.categories[0].id, fieldsSchema: [field("grade"), field("size")] },
      }),
      201,
    );
    const typeId = ct.componentType.id;

    // the formula set with the provisional glassPane rule
    const setName = `${run.prefix}fs-match-${tag()}`;
    const body = {
      schemaVersion: 2,
      slots: { [code]: { role: "glass", summaryParams: { glassType: "grade", thickness: "size" } } },
      formulas: [{
        id: "glassPane", slot: code, grain: "CELL", materialMatch: { itemType: code }, unit: "m²",
        quantity: "cell.widthMm * cell.heightMm / 1000000",
      }],
    };
    const created = await postFormulaSet(sa, ledger, { name: setName, body });
    const setId = (await json<{ formulaSet: { id: string } }>(created, 201)).formulaSet.id;

    const spec = {
      key: `org ${run.orgB.slug}.activeFormulaSetId`,
      read: async () => (await listOrgs(sa)).find((o) => o.id === run.orgB.id)?.activeFormulaSetId ?? null,
      write: async (v: unknown) => {
        await expectStatus(await sa.patch(`${SA}/orgs/${run.orgB.id}`, { data: { formulaSetId: v } }), 200, "revert org B assignment");
      },
    };

    const makeItem = async (suffix: string, rows: Record<string, string>, over: Record<string, unknown> = {}) => {
      const r = await orgB.post(B("/inventory"), {
        data: { code: `${run.prefix}mt-${suffix}-${tag()}`, name: `${run.prefix}mt ${suffix}`, measurementUnit: "m²", componentTypeId: typeId, attributes: rows, ...over },
      });
      expect(r.status(), await r.text()).toBe(201);
      return ((await r.json()) as { item: { id: string; code: string } }).item;
    };

    const submitOnNewProject = async (config: Record<string, string>) => {
      const pr = await orgB.post(B("/projects"), { data: { name: `${run.prefix}mt-${tag()}`, currency: "AED" } });
      expect(pr.status(), await pr.text()).toBe(201);
      const projectId = ((await pr.json()) as { project: { id: string } }).project.id;
      projectIds.push(projectId);
      const fl = await orgB.post(B("/floors"), { data: { projectId, label: `${run.prefix}F` } });
      expect(fl.status(), await fl.text()).toBe(201);
      const floorId = ((await fl.json()) as { floor: { id: string } }).floor.id;
      const rm = await orgB.post(B("/rooms"), { data: { floorId, label: `${run.prefix}R` } });
      expect(rm.status(), await rm.text()).toBe(201);
      const roomId = ((await rm.json()) as { room: { id: string } }).room.id;
      const sd = await orgB.patch(B(`/rooms/${roomId}/sides`), {
        data: {
          sides: [
            { kind: "PARTITION", widthMm: 1000, heightMm: 2000, turnDegrees: 90, label: `${run.prefix}W` },
            { kind: "PLAIN", turnDegrees: 90 }, { kind: "PLAIN", turnDegrees: 90 }, { kind: "PLAIN", turnDegrees: 90 },
          ],
        },
      });
      const sdText = await sd.text();
      expect(sd.status(), sdText).toBe(200);
      const partitionId = (JSON.parse(sdText) as { room: { sides: { kind: string; partitionId: string | null }[] } }).room.sides.find((s) => s.kind === "PARTITION")!.partitionId!;
      const sl = await orgB.post(B("/selections"), { data: { projectId, componentTypeId: typeId, label: `${run.prefix}mt-sel`, config, orderIndex: 0 } });
      expect(sl.status(), await sl.text()).toBe(201);
      const selectionId = ((await sl.json()) as { selection: { id: string } }).selection.id;
      const ds = await orgB.patch(B(`/partitions/${partitionId}`), {
        data: { heightMm: 2000, design: { schemaVersion: 2, sections: [{ id: "s0", widthMm: 1000, cells: [{ id: "s0-c0", heightMm: 2000, selectionId }] }] } },
      });
      expect(ds.status(), await ds.text()).toBe(200);
      return { projectId, submit: () => orgB.post(B(`/projects/${projectId}/submit-design`)) };
    };

    try {
      await withRecordedGlobalState(
        spec,
        async () => {
          await expectStatus(await sa.patch(`${SA}/orgs/${run.orgB.id}`, { data: { formulaSetId: setId } }), 200, "assign the match set to org B");
        },
        async () => {
          const a = await makeItem("a", { grade: "ID1", size: "12.76" });
          const b = await makeItem("b", { grade: "ID1", size: "12.76" }); // identical Matches: both bill (Q-D26)

          // 1) two matching items -> two lines, each at the full area (1 m x 2 m = 2 m2)
          const ok = await submitOnNewProject({ grade: "ID1", size: "12.76" });
          const okRes = await ok.submit();
          expect(okRes.status(), await okRes.text()).toBe(200);
          const calc = await readCalc(orgB, run.orgB.slug, ok.projectId);
          const lines = calc.materialList.filter((l) => l.code === a.code || l.code === b.code);
          expect(lines.map((l) => [l.code, l.unit, l.requirement]).sort()).toEqual([[a.code, "m²", 2], [b.code, "m²", 2]].sort());

          // 2) no item matches the Selection -> 422 UNRESOLVED_MATCH naming the choices, nothing written
          const none = await submitOnNewProject({ grade: "ID9", size: "12.76" });
          const noneBody = await refused(await none.submit());
          expect(noneBody.problems.map((p) => p.kind)).toEqual(["UNRESOLVED_MATCH"]);
          expect(noneBody.problems[0].scope).toBe("INVENTORY");
          expect(noneBody.problems[0].message).toBe("No active " + code + " inventory item matches ID9 · 12.76");

          // 3) both matches inactive -> INACTIVE_ITEM per item, no UNRESOLVED_MATCH
          for (const it of [a, b]) {
            await expectStatus(await orgB.patch(B(`/inventory/${it.id}`), { data: { active: false } }), 200, "deactivate");
          }
          const off = await submitOnNewProject({ grade: "ID1", size: "12.76" });
          const offBody = await refused(await off.submit());
          expect(offBody.problems.map((p) => p.kind).sort()).toEqual(["INACTIVE_ITEM", "INACTIVE_ITEM"]);
          expect(offBody.problems.map((p) => p.code).sort()).toEqual([a.code, b.code].sort());

          // 4) S37-4: a materialCode line would not resolve an item that has rows (covered by the unit suite);
          //    here: the item is still listed with its rows on GET
          const got = await json<{ item: { attributes: Record<string, string> } }>(await orgB.get(B(`/inventory/${a.id}`)));
          expect(got.item.attributes).toEqual({ grade: "ID1", size: "12.76" });
        },
        globalStateFailuresFile(run.storageDir),
      );
      expect(await spec.read()).toBe(run.formulaSetId); // back on the seeded set
    } finally {
      // the projects pin the set: delete them so the Cleaner can delete the (otherwise locked) set
      for (const id of projectIds) {
        const d = await orgB.delete(B(`/projects/${id}`));
        expect([200, 404], `delete project ${id}`).toContain(d.status());
      }
    }
  });
  // Stage 42a B0 (AC3): with the org's active formula set declaring materialMatch.exactKeys for the type, an item
  // with a SUBSET of the keys no longer covers a combination (list and by-id); without exactKeys the result is
  // today's. Lives here, not in catalog.spec, so the swap of org B's active set is ordered with the one above
  // (two files swapping the same setting in parallel can race). Org B only: its own type and set (rgr- names,
  // ledgered), assigned through withRecordedGlobalState and reverted; no project pins the set.
  test("inventoryCombinationIssues honours the active set's exactKeys: a subset item stops covering; no exactKeys keeps today's result", async ({ sa, orgB, run, ledger }) => {
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const sfx = tag();
    const code = `RGREK${sfx}`.toUpperCase();
    const cats = await json<{ categories: { id: string }[] }>(await sa.get(`${SA}/component-categories?orgId=${run.orgB.id}`));
    const fieldsSchema = [
      { key: "grade", label: "Grade", type: "dropdown", required: true, basic: true, inventoryLinked: true },
      { key: "size", label: "Size", type: "dropdown", required: true, basic: true, dependsOn: "grade", inventoryLinked: true },
    ];
    const ct = await json<{ componentType: { id: string } }>(
      await sa.post(`${SA}/component-types`, { data: { orgId: run.orgB.id, code, name: `${run.prefix}ek-type`, categoryId: cats.categories[0].id, fieldsSchema } }),
      201,
    );
    const typeId = ct.componentType.id;
    await expectStatus(
      await orgB.put(B(`/component-types/${typeId}/field-values`), {
        data: { fieldOptionsConfig: { grade: { options: ["G1", "G2"] }, size: { valueMap: { G1: ["S1"], G2: ["S2"] } } } },
      }),
      200,
      "org B field values",
    );
    const mkItem = async (suffix: string, attributes: Record<string, string>) => {
      const r = await orgB.post(B("/inventory"), { data: { code: `${run.prefix}ek-${suffix}-${sfx}`, name: "n", measurementUnit: "m²", componentTypeId: typeId, attributes } });
      return (await json<{ item: { id: string } }>(r, 201)).item.id;
    };
    await mkItem("full", { grade: "G1", size: "S1" });
    await mkItem("sub", { grade: "G2" }); // grade only: covers G2/S2 under the Stage 37 rule

    type Row = { id: string; inventoryCombinationIssues: Array<Record<string, string>>; inventoryExactKeys?: string[][] | null };
    const fromList = async () => {
      const r = await orgB.get(`${B("/component-types")}?include=inventoryLinkIssues`);
      return (await json<{ componentTypes: Row[] }>(r)).componentTypes.find((x) => x.id === typeId)!;
    };
    const fromId = async () => (await json<{ componentType: Row }>(await orgB.get(B(`/component-types/${typeId}`)))).componentType;
    // baseline: org B's active set has no exactKeys for this type's code
    expect((await fromList()).inventoryCombinationIssues).toEqual([]);
    expect((await fromId()).inventoryCombinationIssues).toEqual([]);
    expect((await fromList()).inventoryExactKeys).toBeNull(); // Stage 42a B3 (G2): no exactKeys for this code in the active set

    const body = {
      schemaVersion: 2,
      slots: { [code]: { role: "glass", summaryParams: { glassType: "grade", thickness: "size" } } },
      formulas: [{ id: "pane", slot: code, grain: "CELL", materialMatch: { itemType: code, exactKeys: ["grade", "size"] }, unit: "m²", quantity: "cell.widthMm * cell.heightMm / 1000000" }],
    };
    const setId = (await json<{ formulaSet: { id: string } }>(await postFormulaSet(sa, ledger, { name: `${run.prefix}fs-ek-${tag()}`, body }), 201)).formulaSet.id;
    const spec = {
      key: `org ${run.orgB.slug}.activeFormulaSetId`,
      read: async () => (await listOrgs(sa)).find((o) => o.id === run.orgB.id)?.activeFormulaSetId ?? null,
      write: async (v: unknown) => {
        await expectStatus(await sa.patch(`${SA}/orgs/${run.orgB.id}`, { data: { formulaSetId: v } }), 200, "revert org B assignment");
      },
    };
    await withRecordedGlobalState(
      spec,
      async () => {
        await expectStatus(await sa.patch(`${SA}/orgs/${run.orgB.id}`, { data: { formulaSetId: setId } }), 200, "assign the exactKeys set to org B");
      },
      async () => {
        expect((await fromList()).inventoryCombinationIssues).toEqual([{ grade: "G2", size: "S2" }]);
        expect((await fromId()).inventoryCombinationIssues).toEqual([{ grade: "G2", size: "S2" }]);
        expect((await fromList()).inventoryExactKeys).toEqual([["grade", "size"]]); // Stage 42a B3 (G2): the Catalog editor recomputes with these
        const exact = await mkItem("exact", { size: "S2", grade: "G2" }); // exactly both keys: covers
        expect((await fromList()).inventoryCombinationIssues).toEqual([]);
        expect((await fromId()).inventoryCombinationIssues).toEqual([]);
        await expectStatus(await orgB.patch(B(`/inventory/${exact}`), { data: { active: false } }), 200, "deactivate"); // inactive covers nothing
        expect((await fromList()).inventoryCombinationIssues).toEqual([{ grade: "G2", size: "S2" }]);
      },
      globalStateFailuresFile(run.storageDir),
    );
    expect(await spec.read()).toBe(run.formulaSetId);
    // back on the seeded set (no exactKeys for this type): the subset item covers again, same as the baseline
    expect((await fromList()).inventoryCombinationIssues).toEqual([]);
  });
  // Stage 42a B2 (AC4, D1): GET inventory carries the active set's name, version and exactKeys, and the Inventory
  // drawer shows the "Not billed" note from them. Lives here because it swaps org B's active set (see above).
  // Org B only: its own type, set (rgr- names, ledgered) and items; the set swap is reverted by withRecordedGlobalState.
  test("Inventory: GET formulaSet, and the drawer note shows for a Matches key set the active set does not accept (drawer and edit mode only, never the list)", async ({ browser, sa, orgB, run, ledger }) => {
    test.setTimeout(240_000);
    const B = (p: string) => orgApi(run.orgB.slug, p);
    const sfx = tag();
    const code = `RGRNB${sfx}`.toUpperCase();
    const cats = await json<{ categories: { id: string }[] }>(await sa.get(`${SA}/component-categories?orgId=${run.orgB.id}`));
    const fieldsSchema = [
      { key: "grade", label: "Grade", type: "dropdown", required: true, basic: true },
      { key: "size", label: "Size", type: "dropdown", required: true, basic: true },
    ];
    const ct = await json<{ componentType: { id: string } }>(
      await sa.post(`${SA}/component-types`, { data: { orgId: run.orgB.id, code, name: `${run.prefix}nb-type`, categoryId: cats.categories[0].id, fieldsSchema } }),
      201,
    );
    const typeId = ct.componentType.id;
    await expectStatus(
      await orgB.put(B(`/component-types/${typeId}/field-values`), { data: { fieldOptionsConfig: { grade: { options: ["G1", "G2"] }, size: { options: ["S1", "S2"] } } } }),
      200,
      "org B field values",
    );
    const mkItem = async (suffix: string, attributes: Record<string, string>) => {
      const r = await orgB.post(B("/inventory"), { data: { code: `${run.prefix}nb-${suffix}-${sfx}`, name: `${run.prefix}nb ${suffix}`, measurementUnit: "m²", componentTypeId: typeId, attributes } });
      return (await json<{ item: { id: string; code: string } }>(r, 201)).item;
    };
    const full = await mkItem("full", { grade: "G1", size: "S1" });
    const sub = await mkItem("sub", { grade: "G2" });

    type Info = { name: string; version: number; exactKeys: Record<string, string[][]> } | null;
    const formulaSet = async (): Promise<Info> => (await json<{ formulaSet: Info }>(await orgB.get(B("/inventory")))).formulaSet;

    // baseline: org B is on the seeded set, so the field is present with the set's name and version
    const base = await formulaSet();
    expect(base, "org B starts on the seeded set").not.toBeNull();
    expect(typeof base!.name).toBe("string");
    expect(Number.isInteger(base!.version)).toBe(true);
    expect(base!.exactKeys[code]).toBeUndefined();

    const body = {
      schemaVersion: 2,
      slots: { [code]: { role: "glass", summaryParams: { glassType: "grade", thickness: "size" } } },
      formulas: [{ id: "pane", slot: code, grain: "CELL", materialMatch: { itemType: code, exactKeys: ["grade", "size"] }, unit: "m²", quantity: "cell.widthMm * cell.heightMm / 1000000" }],
    };
    const setName = `${run.prefix}fs-nb-${tag()}`;
    const setId = (await json<{ formulaSet: { id: string } }>(await postFormulaSet(sa, ledger, { name: setName, body }), 201)).formulaSet.id;
    const spec = {
      key: `org ${run.orgB.slug}.activeFormulaSetId`,
      read: async () => (await listOrgs(sa)).find((o) => o.id === run.orgB.id)?.activeFormulaSetId ?? null,
      write: async (v: unknown) => {
        await expectStatus(await sa.patch(`${SA}/orgs/${run.orgB.id}`, { data: { formulaSetId: v } }), 200, "revert org B assignment");
      },
    };
    await withRecordedGlobalState(
      spec,
      async () => {
        await expectStatus(await sa.patch(`${SA}/orgs/${run.orgB.id}`, { data: { formulaSetId: setId } }), 200, "assign the note set to org B");
      },
      async () => {
        const info = await formulaSet();
        expect(info).toEqual({ name: setName, version: info!.version, exactKeys: { [code]: [["grade", "size"]] } });
        const label = `${setName} v${info!.version}`;

        const o = await openAs(browser, run, "orgB-admin");
        try {
          const page = o.page;
          await page.goto(orgUrl(run.orgB.slug, "/admin/inventory"));
          const rowOf = (c: string) => page.locator("tr[data-row-id]").filter({ hasText: c });
          await expect(rowOf(sub.code)).toBeVisible();
          // the list never carries the note (S42a-12)
          await expect(page.getByRole("note")).toHaveCount(0);

          // an item whose rows equal exactKeys: no note
          await rowOf(full.code).click();
          const drawer = page.getByRole("dialog");
          await expect(drawer.getByRole("heading", { name: /Matches/ })).toBeVisible();
          await expect(drawer.getByRole("note")).toHaveCount(0);
          await page.keyboard.press("Escape");
          await expect(drawer).toHaveCount(0);

          // a subset item: the note names the set and what is missing
          await rowOf(sub.code).click();
          const note = drawer.getByRole("note");
          await expect(note).toBeVisible();
          await expect(note).toContainText("Not billed");
          await expect(note).toContainText(`${label} needs exactly Grade and Size. Missing: Size.`);
          await expect(note).not.toContainText("Not used");

          // edit mode shows it live: removing the only row leaves nothing to compare, so the note goes
          await drawer.getByRole("button", { name: "Edit", exact: true }).first().click();
          await expect(drawer.getByRole("note")).toContainText("Missing: Size.");
          await drawer.getByRole("button", { name: "Remove match Grade" }).click();
          await expect(drawer.getByRole("note")).toHaveCount(0);
        } finally {
          await o.ctx.close();
        }
      },
      globalStateFailuresFile(run.storageDir),
    );
    expect(await spec.read()).toBe(run.formulaSetId);
  });

});
