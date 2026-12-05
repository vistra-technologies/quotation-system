# Worklog: hotfix 2026-12-02 session-cookie collision

## Status
- Phase: implement, Step 2 (developer writes plan.md). Tier: substantial (serial).
- Branch: hotfix/session-cookie-collision (off master), worktree quotation-system/.worktrees/hotfix-session-cookie-collision
- Spec: quotation-system-docs/development-cycles/stage-38/hotfix-2026-12-02-session-cookie-collision.md (docs commit efa8b6a)
- Latest artifacts: none yet (plan.md expected at .engineering/hotfix-2026-12-02-cookie/plan.md)
- Open gates:
  - H1 human-run: set COOKIE_PREFIX=qs-stg for Preview scoped to git branch staging in Vercel dashboard (unverified, confirm on screen), needed before the staging deploy is verified. open, human.
  - H2 human-run: after staging deploy, sign in on test.easeetool.com then check production stays signed in in the same browser. open, human.
  - H3 regression suite green on test.easeetool.com before closing (rule 11). open, tester.
  - H4 staging to master merge: human approval required at merge time. open, human.

## Activity log
- 2026-12-02 orchestrator: scaffolded worklog and retro. Human chose hotfix before Stage 39.
- 2026-12-02 developer: plan only, no product code. Worktree .worktrees/hotfix-session-cookie-collision created off origin/master b9b2b46; npm ci + prisma generate OK; env files copied. Wrote profile.md and plan.md. Awaiting Gate A on 9 listed decisions (plan.md top): no "revoked" reason possible (rows are deleted), dialog same-device semantics ambiguous, dialog flag unverified per target, root CLAUDE.md is not in a git repo. Status: DONE_WITH_CONCERNS (plan).
- 2026-12-02 developer: implement. 3 code commits on hotfix/session-cookie-collision (e7ac1be prefix, 8e4de28 sessionRejected, 72d3d81 device recognition), NOT pushed; 3 docs commits on docs main (94fe6b2 runbook, c86348c by-page.sql, d61e7b7 retro). Flags (vercel env ls --project quotation-system, names/targets only): NEXT_PUBLIC_SINGLE_SESSION_CONFIRM=true on Production, Preview(staging), Preview(feature/single-session-confirm); unset on other Previews (dialog invisible on this hotfix preview). Verify: npm run lint 0 errors; tsc --noEmit clean; npm run test:unit 1294/1294 pass (before the last data-layer move; logic unchanged); test:regression:coverage OK. Regression API specs not run yet (need push + preview). Design: plan.md addendum. Root CLAUDE.md cookie line not edited (not a git repo; flag for orchestrator). Status: DONE_WITH_CONCERNS.
- 2026-12-02 reviewer: review-1 CHANGES-NEEDED (docs only; code approved). 0 CRITICAL, 1 IMPORTANT (spec not reconciled with the approved device-cookie deviation), 3 MINOR. lint/tsc/unit 1294/coverage verified locally. See review-1.md.
- 2026-12-02 developer: fix round 1 (review-1). Docs spec reconciled on docs main (a24f89f): device-cookie rule, reasons not_found|expired, H1 guard, flag state, execution log. Code fix commit on branch (health-auth cookie regex only __Secure-qs / qs-stg; hostile-cookie values sent verbatim: garbage'value, a.b, 300 x). Root CLAUDE.md cookie gotcha edited in place (not a git repo). lint 0 errors, tsc clean, unit 1294/1294, coverage OK. Branch pushed; live regression NOT run. Status: DONE.
- 2026-12-02 tester: API regression on branch alias (commit 9a700b6, tip 6b3cc64 after test-script fixes). Full run: 1115 PASS / 4 FAIL (all environment artefacts — Vercel toolbar ERR_ABORTED on quotations.spec.ts UI tests, pre-existing, alias-only). health-auth 7/7, orgs-me-stats 36/36. Coverage clean. 3 test-script commits (2372cc1, 17de3d5, 6b3cc64). No product bugs. See bugs-1.md. Verdict: PASS.

- developer · 2026-12-02 · merged origin/hotfix/session-cookie-collision (6b3cc64) into staging via a merge worktree (merge commit, not fast-forward; staging was 1 ahead of master with force-added e65ec5e .engineering worklogs). Pushed staging head 9ee964d. Merge worktree and temp branch removed; hotfix branch/worktree untouched. Status DONE.
- retro: master and staging were not exactly reconciled after Stage 38; staging carried a force-added .engineering commit (gitignored path), forcing a stop-and-ask round trip.
- tester · 2026-12-02 · formal test of commit 9ee964d on test.easeetool.com. A1-A4 live checks: ALL PASS (session cookie __Secure-qs-stg.session_token; isolation confirmed; device recognition works; sessionRejected logged). Unit 1294/1294 PASS. Regression first pass: 1363 passed / 6 failed (all parallel-run artifacts: 5x strict-mode "2 elements", 1x transient 500 in factory setup). Cleanup FAILED (regressionSnapshot child exit 143/SIGTERM, infrastructure fragility). Second pass NOT run (blocked by cleanup failure). No product bugs. See bugs-2.md. Verdict: PASS on behavior, regression needs fresh rerun before merge to master.

- tester · 2026-12-02 · fresh regression rerun (run mx64u15o/mx660wo8, RGR_WORKERS=2). Unit 1294/1294 PASS. Teardown CLEAN (78/78, 0 errors). mx63hmtr debris confirmed clean (ledger balanced, 0 orphans). Second pass completed serially: 4 of 7 failures cleared (parallel noise). 3 REAL failures persist serially — B1 J1 Export PDF strict-mode violation (suspected product render bug or QE popup overlap), B2 J4 user display name not run-prefixed causing accumulated "(removed)" collision (test script bug), B3 Pages partition-open-overlay strict-mode violation (suspected product concurrent render bug). All 3 unrelated to the cookie fix. Verdict: FAIL (3 MAJOR regression failures block merge to master). See bugs-2.md final section.

## developer · 2026-12-02 · regression B1 to B3 (bugs-2.md) diagnosis + script fix
- Verdict: all three are test-script defects (b), not product bugs, not Test Org data. Evidence: MutationObserver on test.easeetool.com showed the 2nd match is `div#S:n[hidden]` (checkVisibility false), React's streamed Suspense copy before the $RC swap; Playwright strict mode counts it, role locators do not. Test Org had 1 project, 0 removed-creator rows (B2 accumulation disproved). Product files untouched since Stage 38.
- Repro serially: J1+J4 together failed (also a 4th: `No floors added yet.`), J4 alone failed once then passed; B8 passed alone. Racy.
- Fix `b6ec6cf` on hotfix/session-cookie-collision (pushed): j1:138 `.filter({visible:true})`, j1:231 `getByRole('button',{name:'Export PDF'})`, j4:225 row (by run project name) + `getByRole('cell')`, pages:854 `.filter({visible:true})`. Assertion meaning unchanged.
- Verify (serial, test.easeetool.com, Test Org only): j1+j4 PASS 2/2; pages -g B8 PASS 2/2; each run cleanup clean (31/31, 17/17, 0 strays). Probes reverted before commit.
- Docs: backlog Medium (sweep other bare getByText after goto, incl. open 2026-11-17 j4:114) `36babf1`; stage-38 retro `cf0fb67`. No shared state changed.
- Status: DONE_WITH_CONCERNS (racy, so only a full serial suite run proves it).

- developer · 2026-12-02 · Merged origin/hotfix/session-cookie-collision (b6ec6cf, tests/regression only: j1, j4, pages specs) into staging as a true merge commit ce5233a (was 9ee964d); pushed to origin/staging. Temp worktree merge-staging-testfix removed. master untouched. DONE

- tester · 2026-12-02 · final regression (round 3, staging ce5233a / worktree b6ec6cf with developer locator fixes). RGR_WORKERS=2, run mx686jdn. REGRESSION PASS 1369/0/0. Cleanup clean: 493/493, 0 errors, 0 strays, all reverts, 3 orgs compared, delta 0. B1/B2/B3 from round 2 all fixed by strict-mode locator corrections (React hidden Suspense copy pattern). No product bugs. Hotfix ready for H4 (human merge approval). See bugs-2.md round 3 section.

- developer (promote) 2026-12-02: human-approved ff of master b9b2b46 -> ce5233a (staging head) via temp worktree promote-master (removed). Pushed, ls-remote master = ce5233ae82d3a6cada1549b9194fe691480a49cd. Fast-forward, no merge commit. Production deploy auto-triggered. DONE.
