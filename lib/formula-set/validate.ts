/**
 * Publish-time validator for FormulaSetBody documents (Stage 24 Batch 2).
 *
 * PURE: no Prisma, no lib/data/* imports — plain data in, plain result out, unit-testable.
 * Implements formula-engine.md §6 exactly.
 */
import { Parser } from "expr-eval";
import { keysReferencedBySet } from "@/lib/formula-compat";
import { isMeasurementUnit, MEASUREMENT_UNIT_LIST } from "@/lib/units";

const parser = new Parser();

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Implemented grains — ROOM_SIDE and ROOM_JUNCTION are defined but not built (formula-engine.md §3). */
const IMPLEMENTED_GRAINS = new Set(["CELL", "PARTITION"]);
const ALL_GRAINS = new Set(["CELL", "PARTITION", "ROOM_SIDE", "ROOM_JUNCTION"]);

/** /^[a-z][A-Za-z0-9]*$/ — camelCase starting with lowercase. */
const CAMEL_CASE_RE = /^[a-z][A-Za-z0-9]*$/;

/** Extract all `param.<key>` tokens from an expression string. */
function extractParamRefs(expr: string): string[] {
  const refs: string[] = [];
  const re = /\bparam\.([A-Za-z_][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) refs.push(m[1]);
  return refs;
}

/** Extract all `calc.<id>` tokens from an expression string. */
function extractCalcRefs(expr: string): string[] {
  const refs: string[] = [];
  const re = /\bcalc\.([A-Za-z_][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) refs.push(m[1]);
  return refs;
}

/** Try to parse an expression with expr-eval; return an error string on failure, null on success. */
function tryParse(expr: string): string | null {
  try {
    parser.parse(expr);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * Reject JavaScript logical operators that are silently wrong (or a parse error) in expr-eval.
 *
 * - `||` — expr-eval's string-concatenation operator; binds tighter than `==`, re-associates
 *   boolean expressions in unexpected ways and always evaluates to false for typical flag comparisons.
 *   Use `or` instead.
 * - `&&` — not in expr-eval's grammar (parse error); use `and`.
 * - `!` (when not part of `!=`) — expr-eval's postfix factorial operator, not logical NOT.
 *   Use `not` instead.
 *
 * This is a static token check, not parse-based — these tokens pass `tryParse` (or already
 * produce a parse error), so the check must be separate.
 */
function checkForbiddenLogicOperators(
  expr: string,
  formulaId: string,
  fieldName: string,
): string | null {
  if (/\|\|/.test(expr)) {
    return `formula "${formulaId}": ${fieldName} contains "||" — expr-eval uses "or" for logical OR ("||" is string concatenation in this library and produces incorrect boolean results)`;
  }
  if (/&&/.test(expr)) {
    return `formula "${formulaId}": ${fieldName} contains "&&" — expr-eval uses "and" for logical AND`;
  }
  if (/!(?!=)/.test(expr)) {
    return `formula "${formulaId}": ${fieldName} contains "!" — expr-eval uses "not" for logical NOT ("!" is the postfix factorial operator in this library)`;
  }
  return null;
}

/**
 * Validate a FormulaSetBody document.
 *
 * v1 (schemaVersion absent or 1): validates that formulas is absent or [], and that any
 * requiredParams entries are objects with a `key` string or bare strings. The Stage 23 seeded
 * document must always pass this path.
 *
 * v2 (schemaVersion: 2): runs full hygiene checks + Validator 1 (declared params) +
 * Validator 2 (backward/same-grain calc references). Every error names the formula id and
 * offending token.
 */
export function validateFormulaSetBody(body: unknown): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];

  if (!isRecord(body)) {
    return { ok: false, errors: ["body must be a non-null object"] };
  }

  // ── schemaVersion ─────────────────────────────────────────────────────────────────────────────
  const rawVersion = (body as Record<string, unknown>).schemaVersion;
  if (rawVersion !== undefined && rawVersion !== 1 && rawVersion !== 2) {
    errors.push(`schemaVersion must be 1, 2, or absent; got ${JSON.stringify(rawVersion)}`);
    return { ok: false, errors };
  }
  const schemaVersion: 1 | 2 = rawVersion === 2 ? 2 : 1;

  // ── slots (required in both versions) ─────────────────────────────────────────────────────────
  if (!isRecord(body.slots)) {
    errors.push("slots must be a non-null object");
    return { ok: false, errors };
  }
  const slots = body.slots as Record<string, unknown>;

  // ── v1 path ───────────────────────────────────────────────────────────────────────────────────
  if (schemaVersion === 1) {
    // formulas must be absent or []
    if (body.formulas !== undefined) {
      if (!Array.isArray(body.formulas) || body.formulas.length > 0) {
        errors.push("v1 document must have formulas: [] or no formulas key");
      }
    }

    // validate slots: each must have a role string; requiredParams entries must be { key: string } or string
    for (const [code, slot] of Object.entries(slots)) {
      if (!isRecord(slot)) {
        errors.push(`slot "${code}" must be an object`);
        continue;
      }
      if (typeof (slot as Record<string, unknown>).role !== "string") {
        errors.push(`slot "${code}" must have a string role`);
      }
      const rp = (slot as Record<string, unknown>).requiredParams;
      if (rp !== undefined) {
        if (!Array.isArray(rp)) {
          errors.push(`slot "${code}".requiredParams must be an array`);
        } else {
          for (const entry of rp as unknown[]) {
            if (typeof entry !== "string" && !(isRecord(entry) && typeof (entry as Record<string, unknown>).key === "string")) {
              errors.push(`slot "${code}".requiredParams entries must be strings or { key: string }`);
            }
          }
        }
      }
    }

    return errors.length === 0 ? { ok: true } : { ok: false, errors };
  }

  // ── v2 path ───────────────────────────────────────────────────────────────────────────────────

  // slots: same basic checks as v1
  for (const [code, slot] of Object.entries(slots)) {
    if (!isRecord(slot)) {
      errors.push(`slot "${code}" must be an object`);
      continue;
    }
    if (typeof (slot as Record<string, unknown>).role !== "string") {
      errors.push(`slot "${code}" must have a string role`);
    }
  }

  // formulas array
  if (body.formulas !== undefined && !Array.isArray(body.formulas)) {
    errors.push("formulas must be an array");
    return { ok: false, errors };
  }
  const formulas: unknown[] = Array.isArray(body.formulas) ? (body.formulas as unknown[]) : [];

  // Build maps for Validator 2 — track id → index, grain, and slot for backward/same-grain/same-slot check
  const idToIndex = new Map<string, number>();
  const idToGrain = new Map<string, string>();
  const idToSlot = new Map<string, string>();
  const seenIds = new Set<string>();

  // Build requiredParams lookup per slot
  const slotRequiredParams = new Map<string, Set<string>>();
  for (const [code, slotVal] of Object.entries(slots)) {
    if (!isRecord(slotVal)) continue;
    const rp = (slotVal as Record<string, unknown>).requiredParams;
    const keys = new Set<string>();
    if (Array.isArray(rp)) {
      for (const entry of rp as unknown[]) {
        if (typeof entry === "string") keys.add(entry);
        else if (isRecord(entry) && typeof (entry as Record<string, unknown>).key === "string") {
          keys.add((entry as Record<string, unknown>).key as string);
        }
      }
    }
    slotRequiredParams.set(code, keys);
  }

  for (let i = 0; i < formulas.length; i++) {
    const f = formulas[i];
    if (!isRecord(f)) {
      errors.push(`formula[${i}] must be an object`);
      continue;
    }
    const fRec = f as Record<string, unknown>;
    const id = typeof fRec.id === "string" ? fRec.id : `[${i}]`;

    // id: unique and camelCase
    if (typeof fRec.id !== "string") {
      errors.push(`formula[${i}].id must be a string`);
    } else {
      if (!CAMEL_CASE_RE.test(fRec.id)) {
        errors.push(`formula "${id}": id must be camelCase (got "${fRec.id}")`);
      }
      if (seenIds.has(fRec.id)) {
        errors.push(`formula "${id}": duplicate id`);
      }
      seenIds.add(fRec.id);
    }

    // slot must exist in slots
    if (typeof fRec.slot !== "string" || !Object.prototype.hasOwnProperty.call(slots, fRec.slot)) {
      errors.push(`formula "${id}": slot "${fRec.slot}" does not exist in slots`);
    }

    // grain
    if (typeof fRec.grain !== "string" || !ALL_GRAINS.has(fRec.grain)) {
      errors.push(`formula "${id}": grain must be one of CELL, PARTITION, ROOM_SIDE, ROOM_JUNCTION`);
    } else if (!IMPLEMENTED_GRAINS.has(fRec.grain)) {
      errors.push(`formula "${id}": grain "${fRec.grain}" is not yet implemented`);
    }

    // unit
    if (!isMeasurementUnit(fRec.unit)) {
      errors.push(`formula "${id}": unit must be ${MEASUREMENT_UNIT_LIST} (got "${fRec.unit}")`);
    }

    // condition (optional) — check for forbidden JS operators, then parse
    if (fRec.condition !== undefined) {
      if (typeof fRec.condition !== "string") {
        errors.push(`formula "${id}": condition must be a string`);
      } else {
        const opErr = checkForbiddenLogicOperators(fRec.condition, id, "condition");
        if (opErr) errors.push(opErr);
        const parseErr = tryParse(fRec.condition);
        if (parseErr) errors.push(`formula "${id}": condition is not a valid expression: ${parseErr}`);
      }
    }

    // quantity — required; check for forbidden JS operators, then parse
    if (typeof fRec.quantity !== "string") {
      errors.push(`formula "${id}": quantity must be a string expression`);
    } else {
      const opErr = checkForbiddenLogicOperators(fRec.quantity, id, "quantity");
      if (opErr) errors.push(opErr);
      const parseErr = tryParse(fRec.quantity);
      if (parseErr) errors.push(`formula "${id}": quantity is not a valid expression: ${parseErr}`);
    }

    // Billing target: exactly one of materialCode (plain substitution, not parsed) or materialMatch
    // (Stage 37: bill every active item whose Matches rows equal the Selection). `where` was dropped in favour
    // of Matches rows on the inventory item, so it is rejected explicitly.
    if (Object.prototype.hasOwnProperty.call(fRec, "where")) {
      errors.push(`formula "${id}": "where" is not supported; item selection is done by Matches rows on inventory items`);
    }
    const hasCode = fRec.materialCode !== undefined;
    const hasMatch = fRec.materialMatch !== undefined;
    if (hasCode && hasMatch) {
      errors.push(`formula "${id}": exactly one of materialCode or materialMatch is allowed, not both`);
    } else if (!hasCode && !hasMatch) {
      errors.push(`formula "${id}": exactly one of materialCode or materialMatch is required`);
    }
    // Stage 39 (Q-D37): aggregation, when the key is present at all (null and "" included), must be "pool" or "perRun".
    if (Object.prototype.hasOwnProperty.call(fRec, "aggregation")) {
      if (fRec.aggregation !== "pool" && fRec.aggregation !== "perRun") {
        errors.push(`formula "${id}": aggregation must be "pool" or "perRun" (got ${JSON.stringify(fRec.aggregation) ?? "undefined"})`);
      }
    }
    if (hasCode && typeof fRec.materialCode !== "string") {
      errors.push(`formula "${id}": materialCode must be a string`);
    }
    if (hasMatch) {
      const mm = fRec.materialMatch;
      if (!isRecord(mm)) {
        errors.push(`formula "${id}": materialMatch must be an object { itemType, exactKeys? }`);
      } else {
        const extra = Object.keys(mm).filter((k) => k !== "itemType" && k !== "exactKeys");
        if (extra.length > 0) {
          errors.push(`formula "${id}": materialMatch only accepts itemType and exactKeys (got ${extra.join(", ")})`);
        }
        if (Object.prototype.hasOwnProperty.call(mm, "exactKeys")) {
          const ek = mm.exactKeys;
          if (!Array.isArray(ek) || ek.length === 0) {
            errors.push(`formula "${id}": materialMatch.exactKeys must be a non-empty array of field keys`);
          } else {
            const declared = new Set(keysReferencedBySet(body as never, String(fRec.slot)));
            const seenKeys = new Set<string>();
            for (const k of ek as unknown[]) {
              if (typeof k !== "string" || k.trim() === "") {
                errors.push(`formula "${id}": materialMatch.exactKeys entries must be non-empty strings`);
              } else if (seenKeys.has(k)) {
                errors.push(`formula "${id}": materialMatch.exactKeys has a duplicate key "${k}"`);
              } else {
                seenKeys.add(k);
                if (!declared.has(k)) {
                  errors.push(`formula "${id}": materialMatch.exactKeys key "${k}" is not declared by slot "${String(fRec.slot)}" (requiredParams or summaryParams)`);
                }
              }
            }
          }
        }
        if (typeof mm.itemType !== "string") {
          errors.push(`formula "${id}": materialMatch.itemType must be a string`);
        } else if (mm.itemType !== fRec.slot) {
          errors.push(`formula "${id}": materialMatch.itemType "${mm.itemType}" must equal the formula slot "${String(fRec.slot)}"`);
        }
      }
    }

    // ── grain namespace checks ────────────────────────────────────────────────────────────────
    // cell.* must not appear in PARTITION-grain formulas; partition.* must not appear in CELL-grain.
    // materialCode is plain string substitution (not expr-eval), so a stale namespace token there
    // produces a literal code that surfaces as UNRESOLVED_CODE at runtime — intentionally out of
    // scope for this namespace check per formula-engine.md §6 ("expression references").
    const grain = typeof fRec.grain === "string" ? fRec.grain : "";
    const exprsToScan: string[] = [];
    if (typeof fRec.condition === "string") exprsToScan.push(fRec.condition);
    if (typeof fRec.quantity === "string") exprsToScan.push(fRec.quantity);

    if (grain === "PARTITION") {
      for (const expr of exprsToScan) {
        if (/\bcell\./.test(expr)) {
          errors.push(`formula "${id}": PARTITION-grain formula must not reference cell.* (in expression)`);
        }
      }
    }
    if (grain === "CELL") {
      for (const expr of exprsToScan) {
        if (/\bpartition\./.test(expr)) {
          errors.push(`formula "${id}": CELL-grain formula must not reference partition.* (in expression)`);
        }
      }
    }

    // ── Validator 1 — every param.* is declared in slot.requiredParams ────────────────────────
    const slotCode = typeof fRec.slot === "string" ? fRec.slot : "";
    const declaredParams = slotRequiredParams.get(slotCode) ?? new Set<string>();

    const allParamExprs: string[] = [];
    if (typeof fRec.condition === "string") allParamExprs.push(fRec.condition);
    if (typeof fRec.quantity === "string") allParamExprs.push(fRec.quantity);
    if (typeof fRec.materialCode === "string") allParamExprs.push(fRec.materialCode);

    for (const expr of allParamExprs) {
      for (const key of extractParamRefs(expr)) {
        if (!declaredParams.has(key)) {
          errors.push(`formula "${id}": param.${key} is not declared in slots.${slotCode}.requiredParams`);
        }
      }
    }

    // ── Validator 2 — calc.* references resolve backwards at same grain ───────────────────────
    // NOTE: idToIndex/idToGrain registration for this formula happens *after* this scan so that
    // a formula whose own condition/quantity references calc.<its own id> is correctly rejected as
    // "forward reference or unknown formula id" (a self-reference is not a prior formula).
    const calcExprs: string[] = [];
    if (typeof fRec.condition === "string") calcExprs.push(fRec.condition);
    if (typeof fRec.quantity === "string") calcExprs.push(fRec.quantity);

    for (const expr of calcExprs) {
      for (const refId of extractCalcRefs(expr)) {
        if (!idToIndex.has(refId)) {
          // forward reference, self-reference, or unknown id — all rejected
          errors.push(`formula "${id}": calc.${refId} is a forward reference or unknown formula id`);
        } else {
          const refGrain = idToGrain.get(refId);
          if (refGrain !== grain) {
            errors.push(`formula "${id}": calc.${refId} is a cross-grain reference (this grain: ${grain}, ref grain: ${refGrain})`);
          }
          // Same-slot check: at CELL grain, calcScope is built per-cell from formulas filtered to
          // the current cell's slot, so a cross-slot calc.* reference is structurally impossible —
          // the referenced formula simply never runs for that cell. At PARTITION grain, calcScope is
          // shared across all slots for the partition, so a cross-slot ref *can* resolve — but only
          // when the partition happens to contain a cell of the referenced slot; when it doesn't, the
          // value is absent from the scope and arithmetic produces NaN → NON_FINITE_QUANTITY. That
          // conditional satisfiability is exactly the kind of fragile dependency a formula author
          // should not rely on, so we reject cross-slot refs at both grains at publish time.
          const refSlot = idToSlot.get(refId);
          if (refSlot !== undefined && refSlot !== slotCode) {
            errors.push(`formula "${id}": calc.${refId} is a cross-slot reference (this slot: ${slotCode}, ref slot: ${refSlot}) — cross-slot refs are impossible at CELL grain and only conditionally satisfiable at PARTITION grain`);
          }
        }
      }
    }

    // Register this formula's id/grain/slot only after its own calc.* references have been
    // validated, ensuring backward-only references are enforced and self-references are caught above.
    if (typeof fRec.id === "string" && typeof fRec.grain === "string" && IMPLEMENTED_GRAINS.has(fRec.grain)) {
      idToIndex.set(fRec.id, i);
      idToGrain.set(fRec.id, fRec.grain);
      idToSlot.set(fRec.id, slotCode);
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
