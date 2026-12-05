# Worklog: hotfix/profile-vertical-only (H1 — tests only)

## Status: APPROVE-WITH-NITS

---

## Entry 1 — developer · 2026-12-03

**Role:** developer (H1 tests-only batch)

**What changed:**
- `tests/unit/fixtures/cloisons_formula_set.v6.json` — NEW: byte-identical copy of `design-docs/formulas/cloisons/cloisons_formula_set.v6.json`; named v6 per production version numbering (Cloisons is on v5 in prod; next version is v6)
- `tests/unit/formula-set-validate.test.ts` — added one test: "v6 Cloisons fixture validates (hotfix: bottom pool plus perRun corner edges)" — passes with 0 errors
- `tests/unit/materials-evaluate.test.ts` — new `describe` block "v6 fixture: vertical only L and I per corner edge (hotfix-2026-12-03)" covering AC1–AC7:
  - AC1: 32 formulas, no profileL/I ids, 8 replacement ids present, bottom formula has no aggregation key
  - AC2: (covered by AC1 — perRun key on 3 of the 4 edge formulas)
  - AC3: reported room (Bottom 4000x4000 door1300, Left 3000x4000) — L/I req 17.7m qty 8, U req 5.7m, gasket 46.8m, whiteSeal 23.4m
  - AC4: four-sided room (all glass corners, H2700) — L/I req 24.8m qty 9, gasket 77.6m
  - AC5: single wall (4000x4000, leftWallLike=1 rightWallLike=1) — L req 12.0m qty 6 (pool 2 + 2 edges)
  - AC6: door-end wall variant (glass 2700 + door 1300, door-end gives 0 vertical edge) — L req 6.7m qty 3 (NOTE: spec example used all-door partition, but engine skips GLASS formulas for all-door cells; variant preserves the core behavior)
  - AC7: blank `l_profile` → exactly 1 `MISSING_PARAM` per wall (dedup across 4 formulas reading the same field)
- `tests/regression/journeys/j6-formula-set.spec.ts` — added v4 step (AC8): draft formula set v4 from v3 body, inject 8 v6 formulas (bottom pool + 3 corner perRun edges for L and I) + updated gasket/seal quantities, build a reported room (PLAIN PLAIN Bottom4000 Left3000), assert L/I req 17.7m qty 8, gasket 46.8m, whiteSeal 23.4m, Recompute stable

**Reused:**
- `lib/materials/geometry.ts` `endFlags` for AC6 door-end-gives-0 logic
- Existing `resolveAndAggregate`, `buildMaterials`, `validateFormulaSetBody` from unit test helpers
- J6 v3 step pattern for the v4 step in the regression spec
- `buildRoom`, `designOf`, `wallOf`, `PLAIN`, `addSelection`, `expectLines` from `tests/regression/engine/`

**Decisions:**
- AC6 test uses glass(2700)+door(1300) instead of spec's all-door example because `lib/materials/evaluate.ts:578` skips GLASS-slot formulas when no GLASS selection is in the partition. Core behavior (door-end gives 0 vertical edge, only leftWallEdge runs) is verified; a NOTE in the test explains the discrepancy.

**Verify commands:**
- `npm run lint` — PASS (pre-commit)
- `npm run test:unit` — PASS (1343/1343 in worktree)
- Branch preview: `quotation-system-git-hotfix-profi-443cc1-vistra-indias-projects.vercel.app` — READY
- J6 spec on branch alias `quotation-system-git-hotfix-profi-443cc1-vistra-indias-projects.vercel.app`: **PASS** — `1 passed (1.9m)`, teardown clean (created 6, deleted 6, errors 0, strays 0, orgs compared 3, delta 0, revert failures 0)

**Commits:**
- `bc3e6b1` — v6 fixture + unit tests AC1–AC7 + J6 v4 step (initial, named v7 at time of commit)
- `d899657` — fix J6 v4 step: spread original formula to preserve slot/grain/unit/materialCode

---

## Entry 2 — reviewer · 2026-12-03

**Role:** reviewer  
**Verdict:** CHANGES-NEEDED  
**Findings:** 1 IMPORTANT, 2 MINOR  
**Report:** `review-1.md`

IMPORTANT: J6 body4 construction — `profileLBottom` and `profileIBottom` inherit `aggregation: "perRun"` from spreading the v3 `profileL`/`profileI` formula without overriding it. Test passes by numerical coincidence (pool and perRun both yield 2 sticks for the reported room). Fix: add `aggregation: undefined` to both bottom entries.

---

## Entry 3 — developer · 2026-12-03

**Fix commit:** fa24429 — added `aggregation: undefined` to both bottom entries; added read-back assertion on `patched4.body` checking bottom formulas are `toBeUndefined()` and edge formulas are `"perRun"`; J6 passed on branch preview.

---

## Entry 4 — reviewer · 2026-12-03

**Role:** reviewer  
**Verdict:** APPROVE  
**Findings:** 0  
**Report:** `review-2.md`

Fix verified: `aggregation: undefined` omits the key from the PATCH body via JSON.stringify; read-back assertion on `patched4.body` catches the wrong case independently of room geometry. Scope limited to `j6-formula-set.spec.ts` only.

---

---

## Entry 5 — tester · 2026-12-03

**Role:** tester  
**Verdict:** PASS  
**Findings:** 0 CRITICAL, 0 MAJOR, 0 MINOR  
**Report:** `bugs-1.md`

Localized test only (human-scoped). J6 spec: 1/1 passed (1.9m) on test.easeetool.com at commit fa24429. Cleanup: created 6, deleted 6, errors 0, strays 0, delta 0, revert failures 0. Unit suite: 1343/1343 passed.

---

## Entry 6 — developer · 2026-12-03

**Human naming correction:** PROD Cloisons runs v5; next version is v6 (not v7). Renamed fixture from `cloisons_formula_set.v7.json` to `cloisons_formula_set.v6.json` (body unchanged). Updated all v7 references added by this hotfix to v6 (fixture name, imports, test titles, comments, J6 step comment). Existing v5 fixture and J6 v3 step untouched.

**Commits:** `a932295` on `hotfix/profile-vertical-only` (rename v7→v6 across all added files).

**J6 spec after rename:** PASS — 1 passed (2.2m), teardown clean (created 6, deleted 6, errors 0, strays 0, orgs compared 3, delta 0, revert failures 0) on branch alias `quotation-system-git-hotfix-profi-443cc1-vistra-indias-projects.vercel.app`.

---

## Entry 7 — developer · 2026-12-03

**Human naming correction (final):** PROD Cloisons runs v5; the new body IS v5 (overwrites the old never-published v5). New commit `172882b` on `hotfix/profile-vertical-only`.

**Reconciled tests (old v5 describe block removed — superseded by new AC tests):**

| Old test | Action | Reason |
|---|---|---|
| `"the v6 Cloisons fixture validates (hotfix: bottom pool plus perRun corner edges)"` (formula-set-validate.test.ts) | REMOVED — merged into v5-validates test | Duplicate: both tested same body; now a single "v5 validates" test covers it |
| `"profileL and profileI are 24.8 m over 4 corner pairs (6.7 + 5.7 + 6.7 + 5.7)"` (materials-evaluate.test.ts) | REMOVED | Old v5 (never published) profileL/I ids no longer in fixture; new v5 four-sided room covered by AC4 (9 sticks, not 10) |
| `"lines carry the formula aggregation (profileL/I perRun, profileU pool)"` (materials-evaluate.test.ts) | REMOVED | Old v5 aggregation shape; new v5 aggregation covered by AC1 |
| `"through resolveAndAggregate: L sticks 10, gasket 77.6 m, white seal 38.8 m"` (materials-evaluate.test.ts) | REMOVED | Old v5 numbers (10 sticks); new v5 same room gives 9 sticks (pool 5 + perRun 4), covered by AC4 |
| `"3 glass partitions + one wall side give 4 height pairs"` (materials-evaluate.test.ts) | REMOVED | Used `profileL` formulaId directly — not in new v5; behavior covered by AC3/AC5 |

**Other renaming:** describe title, section header, test titles, fById lambda, and J6 inline comments changed from "v6" to "v5"; `cloisonsV6` → `cloisonsV5`.

**Unit tests:** 1338/1338 pass (5 fewer: 4 old-v5 tests removed + 1 duplicate validate test merged).

**Lint:** PASS (exit 0, 11 pre-existing warnings).

**Vercel preview:** deployment `quotation-system-4w22mwz2g` READY on alias `quotation-system-git-hotfix-profi-443cc1-vistra-indias-projects.vercel.app`.

**J6 spec after final rename:** PASS — 1 passed (1.9m), teardown clean (created 6, deleted 6, errors 0, strays 0, orgs compared 3, delta 0, revert failures 0) on `quotation-system-git-hotfix-profi-443cc1-vistra-indias-projects.vercel.app`.

---

## Entry 6 — tester · 2026-12-03

**Role:** tester  
**Verdict:** PASS  
**Findings:** 0 CRITICAL, 0 MAJOR, 0 MINOR  
**Report:** `bugs-2.md`

Round 2 at a932295 (rename v7→v6, no behaviour change). J6 spec: 1/1 passed (1.9m) on test.easeetool.com. Cleanup: created 6, deleted 6, errors 0, strays 0, delta 0, revert failures 0. Unit suite: 1343/1343 passed.

---

## Entry 8 — reviewer · 2026-12-03

**Role:** reviewer  
**Verdict:** APPROVE-WITH-NITS  
**Findings:** 0 IMPORTANT, 1 MINOR (4 occurrences)  
**Report:** `review-3.md`

MINOR: 4 leftover "v6" strings in `materials-evaluate.test.ts` at lines 1122, 1140, 1141, 1144 — in comment and assertion-failure messages only; no behavioral impact. All removed tests have live coverage from AC1-AC7; J6 v3 step intact; fixture body correct.

---

---

## Entry 7 — tester · 2026-12-03

**Role:** tester  
**Verdict:** PASS  
**Findings:** 0 CRITICAL, 0 MAJOR, 0 MINOR  
**Report:** `bugs-3.md`

Round 3 at 172882b (v5 rename + 5 old tests removed). J6 spec: 1/1 passed (1.9m) on test.easeetool.com. Cleanup: created 6, deleted 6, errors 0, strays 0, delta 0, revert failures 0. Unit suite: 1338/1338 passed (5 fewer than round 2, expected).
