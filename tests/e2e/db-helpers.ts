/**
 * Direct-DB test helper for Stage 22 E2E coverage (stage22-*.spec.ts).
 *
 * Why this exists: two of Stage 22's behavioral invariants cannot be set up or observed through
 * any API route by design —
 *   - a v1 `Partition.design` row (E1/E2) — the PATCH route rejects `panels` bodies outright since
 *     Batch 1 (D-8); there is no way to WRITE a v1 doc except directly in Postgres.
 *   - a project with `configSnapshot IS NULL` (E7, the null-guard) — every project-create path
 *     (createProject, convertInquiryToProject) now writes a non-null snapshot in the same
 *     transaction (Batch 4); the only way to get a null one post-Batch-4 is a row created before
 *     the backfill ran, which the suite cannot rely on existing, or a direct DB write.
 * plus one test-only teardown (E6's leftover ComponentType — see `deleteComponentType`).
 *
 * This mirrors the B7 seeding decision recorded in the worklog (GATE A, 2026-09-19): "B7 seeding =
 * direct Prisma DB inserts in a test helper against the dev DB." Safety is deliberately the SAME
 * shape as prisma/migrate-design-v1-to-v2.ts / prisma/backfill-config-snapshots.ts's guards (this
 * suite only ever runs against the shared dev Neon branch — every preview and test.easeetool.com
 * share it — never against production, which no test target in this repo points at):
 *   - fail-closed destination allowlist (dev Neon endpoint only; unset/unparseable/other host
 *     throws before a client is ever constructed).
 *   - env precedence matches Next (.env.local > .env).
 *
 * How the DB is actually reached (revised after review-9 #1 — see that report for the failure this
 * replaces): the generated Prisma client (`app/generated/prisma/client`) is ESM-only; Playwright's
 * own TS loader transpiles specs and helpers to CJS, and even a *dynamic* `await import(...)` of
 * that module gets rewritten to a `require()` there, which throws "Cannot use import statement
 * outside a module" — measured, not theoretical (see review-9). `prisma/migrate-design-v1-to-v2.ts`
 * and `prisma/backfill-config-snapshots.ts` don't hit this because they run under `tsx` directly,
 * never through Playwright's transform. So this helper shells out to a tiny CLI
 * (`prisma/e2e-db-helper-cli.ts`) run via `tsx`'s own CLI entry point (invoked as
 * `node node_modules/tsx/dist/cli.mjs prisma/e2e-db-helper-cli.ts <op>`, never the `tsx`/`npx`
 * shell shims, so this works identically on Windows and POSIX CI runners with no shell/PATHEXT
 * resolution involved) — the same shape as devops's B4 DB-level check
 * (`.engineering/stage-22/verify-b4.md` T6, execSync to a tsx script). Each call is one child
 * process: JSON args on stdin, one JSON line (`{ok, data|error}`) on stdout.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { Snapshot } from "../regression/fixtures/snapshot";

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const TSX_CLI = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const HELPER_SCRIPT = path.join(REPO_ROOT, "prisma", "e2e-db-helper-cli.ts");

/** Runs one guarded DB operation in a `tsx` child process and returns its result. */
function runDbOp<T>(op: string, args: Record<string, unknown> = {}): T {
  const result = spawnSync(process.execPath, [TSX_CLI, HELPER_SCRIPT, op], {
    input: JSON.stringify(args),
    encoding: "utf-8",
    cwd: REPO_ROOT,
  });
  if (result.error) {
    throw new Error(`regression/e2e DB test helper (${op}): failed to spawn tsx child process: ${result.error.message}`);
  }
  const stdout = (result.stdout ?? "").trim();
  if (!stdout) {
    throw new Error(
      `regression/e2e DB test helper (${op}): child process produced no output (exit ${result.status}). ` +
        `stderr: ${(result.stderr ?? "").trim()}`,
    );
  }
  let parsed: { ok: boolean; data?: T; error?: string };
  try {
    parsed = JSON.parse(stdout) as { ok: boolean; data?: T; error?: string };
  } catch {
    throw new Error(`regression/e2e DB test helper (${op}): could not parse child output as JSON: ${stdout}`);
  }
  if (!parsed.ok) {
    throw new Error(`regression/e2e DB test helper (${op}): ${parsed.error}`);
  }
  return parsed.data as T;
}

/**
 * Overwrite a Partition's `design` with a raw v1 document, bypassing the (v2-only) PATCH API
 * entirely — the only way to produce a v1 row for E1/E2 since Batch 1.
 */
export async function seedV1Design(partitionId: string, design: Record<string, unknown>): Promise<void> {
  runDbOp("seedV1Design", { partitionId, design });
}

/** Read a Partition's raw stored `design`/`widthMm`/`heightMm`, unparsed. */
export async function readPartitionRow(
  partitionId: string,
): Promise<{ design: unknown; widthMm: number; heightMm: number }> {
  return runDbOp("readPartitionRow", { partitionId });
}

/**
 * Force a project's `configSnapshot` to NULL — simulates a pre-Batch-4 / pre-backfill row for the
 * E7 null-guard test. No API route can ever produce this state post-Batch-4 (every create writes
 * a snapshot); this is intentionally the one write this helper performs that a live app action
 * could never cause.
 */
export async function nullOutConfigSnapshot(projectId: string): Promise<void> {
  runDbOp("nullOutConfigSnapshot", { projectId });
}

/** Read a project's raw `configSnapshot` column (never exposed by the list API — Stage 22 D-10). */
export async function readConfigSnapshot(projectId: string) {
  return runDbOp<{
    takenAt: string;
    componentTypes: Array<{ id: string; code: string; name: string; active: boolean }>;
  } | null>("readConfigSnapshot", { projectId });
}

/**
 * Delete a ComponentType directly — test-only teardown (review-9 #2). There is no DELETE route for
 * ComponentType, so the E6 freeze test's `E2E_<timestamp>`-coded type has no other way to be
 * cleaned up. Safe: the suite never creates a Selection against a type it creates itself (E6 only
 * reads component-types lists / snapshots after creating it), so this can never violate an FK.
 */
export async function deleteComponentType(componentTypeId: string): Promise<void> {
  runDbOp("deleteComponentType", { componentTypeId });
}

// ── Stage 23 Batch 3 ────────────────────────────────────────────────────────

/** Insert a ProjectCalculation for the project (pinned to the project's own formulaSetId). */
export async function insertCalculation(projectId: string): Promise<void> {
  runDbOp("insertCalculation", { projectId });
}

/** Stamp designSubmittedAt = now (simulates a submitted design without Batch 5's route). */
export async function setDesignSubmittedAt(projectId: string): Promise<void> {
  runDbOp("setDesignSubmittedAt", { projectId });
}

export async function readProjectState(projectId: string) {
  return runDbOp<{ formulaSetId: string | null; designSubmittedAt: string | null; calcCount: number }>(
    "readProjectState",
    { projectId },
  );
}

export async function readOrgActiveFormulaSet(orgSlug: string) {
  return runDbOp<string | null>("readOrgActiveFormulaSet", { orgSlug });
}

export async function setOrgActiveFormulaSet(orgSlug: string, formulaSetId: string | null): Promise<void> {
  runDbOp("setOrgActiveFormulaSet", { orgSlug, formulaSetId });
}

/** Create a throwaway "e2e-"-named FormulaSet v1 (body as given); returns its id. */
export async function createTempFormulaSet(name: string, body: Record<string, unknown>): Promise<string> {
  return runDbOp<string>("createTempFormulaSet", { name, body });
}

export async function deleteTempFormulaSet(formulaSetId: string): Promise<void> {
  runDbOp("deleteTempFormulaSet", { formulaSetId });
}

// ── Stage 23 Batch 7 ────────────────────────────────────────────────────────

/**
 * Force a project's status directly — no API route can change it this stage. Used only to exercise
 * recompute's DRAFT-only gate (D-23); callers must revert to "DRAFT" in a `finally`/`afterAll`.
 */
export async function setProjectStatus(projectId: string, status: string): Promise<void> {
  runDbOp("setProjectStatus", { projectId, status });
}

/** Count of ProjectCalculation rows for an org — used as an explicit before/after cascade-delete proof. */
export async function countProjectCalculations(organizationId: string): Promise<number> {
  return runDbOp<number>("countProjectCalculations", { organizationId });
}

// ── Stage 24 Batch 6 ────────────────────────────────────────────────────────

/**
 * Activate or deactivate an InventoryItem by code + org slug.
 * No API route exists for this. Callers MUST revert (active: true) in a finally block.
 * Used by C2/I1 (INACTIVE_ITEM refuse-path tests).
 */
export async function setInventoryItemActive(code: string, orgSlug: string, active: boolean): Promise<void> {
  runDbOp("setInventoryItemActive", { code, orgSlug, active });
}

/**
 * Read the full ProjectCalculation row for a project — returns status, computedAt,
 * materialList and materialByRoom directly from the DB.
 * `materialByRoom` is globally omitted from all API responses (lib/prisma.ts omit defaults)
 * and can only be verified this way.
 * Returns null if no calculation row exists for the project.
 */
export async function readCalculation(projectId: string) {
  return runDbOp<{
    status: string;
    computedAt: string;
    materialList: unknown;
    materialByRoom: unknown;
  } | null>("readCalculation", { projectId });
}

// ── Hotfix 2026-10-02 ───────────────────────────────────────────────────────

/** Audit rows authored by the given actor username (snapshot column), oldest first. */
export async function readSuperAdminAuditRows(actorUsername: string) {
  return runDbOp<
    Array<{ action: string; superAdminId: string | null; superAdminUsername: string | null; targetType: string }>
  >("readSuperAdminAuditRows", { actorUsername });
}

/** Test-only: delete audit rows authored by / about `e2e-sa-*` throwaway SuperAdmins. Returns the count. */
export async function purgeE2eSuperAdminAudit(): Promise<number> {
  return runDbOp<number>("purgeE2eSuperAdminAudit");
}

/**
 * Kept as a no-op for API compatibility with callers' `afterAll` hooks — each `runDbOp` call now
 * owns a short-lived child process (and its own Prisma client) rather than a shared long-lived
 * connection, so there is nothing left open here to close.
 */
// ── Regression suite: the same writes, refused unless the row is in the Test Org / an rgr- org ────────

export async function rgrSeedV1Design(partitionId: string, design: Record<string, unknown>): Promise<void> {
  runDbOp("rgr:seedV1Design", { partitionId, design });
}
export async function rgrInsertCalculation(projectId: string): Promise<void> {
  runDbOp("rgr:insertCalculation", { projectId });
}
/** Read-only: how many quotations a project has (Stage 38). */
export async function countQuotations(projectId: string): Promise<number> {
  return runDbOp<number>("countQuotations", { projectId });
}
/** Read-only: how many history copies a project's quotation has (Stage 41). */
export async function countQuotationSnapshots(projectId: string): Promise<number> {
  return runDbOp<number>("countQuotationSnapshots", { projectId });
}
/** Sets a quotation's first line unit price (and amount) directly; Test Org / rgr- orgs only (Stage 38). */
export async function rgrSetQuotationLineUnitPrice(projectId: string, unitPrice: string): Promise<void> {
  runDbOp("rgr:setQuotationLineUnitPrice", { projectId, unitPrice });
}
/** Sets a project's quotation status and/or validUntil (ISO) directly; Test Org / rgr- orgs only (Stage 41). */
export async function rgrSetQuotationState(projectId: string, state: { status?: "DRAFT" | "ORDERED"; validUntil?: string }): Promise<void> {
  runDbOp("rgr:setQuotationState", { projectId, ...state });
}
export async function rgrSetDesignSubmittedAt(projectId: string): Promise<void> {
  runDbOp("rgr:setDesignSubmittedAt", { projectId });
}
/** Writes a Selection's config verbatim (bypasses API validation); Test Org / rgr- orgs only. */
export async function rgrSetSelectionConfig(selectionId: string, config: Record<string, unknown>): Promise<void> {
  runDbOp("rgr:setSelectionConfig", { selectionId, config });
}
export async function rgrSetProjectStatus(projectId: string, status: string): Promise<void> {
  runDbOp("rgr:setProjectStatus", { projectId, status });
}

export async function closeTestDb(): Promise<void> {
  // no-op — see doc comment above.
}

// ── Regression suite ──────────────────────────────────────────────────────────
export async function regressionSnapshot(): Promise<Snapshot> { return runDbOp<Snapshot>("regressionSnapshot"); }
/** Adds run-prefixed inventory codes to a Test-Org type's dependent dropdown lists. Call under the Test-Org config lock. */
export async function regressionAllowCodes(orgSlug: string, typeCode: string, parent: string, codes: Record<string, string>): Promise<void> {
  runDbOp("regressionAllowCodes", { orgSlug, typeCode, parent, codes });
}
/** Removes every option/valueMap value starting with `prefix` from the org's type configs; returns how many. */
export async function regressionStripCodes(orgSlug: string, prefix: string): Promise<number> {
  return runDbOp<number>("regressionStripCodes", { orgSlug, prefix });
}
export async function regressionSweep(orgSlug: string, prefix: string) {
  return runDbOp<Array<{ kind: string; id: string; label: string; createdAt?: string }>>("regressionSweep", { orgSlug, prefix });
}
/** true = deleted, false = no such inquiry in that org. */
export async function regressionDeleteInquiry(orgSlug: string, id: string): Promise<boolean> {
  return runDbOp<boolean>("regressionDelete", { orgSlug, kind: "inquiry", id });
}
