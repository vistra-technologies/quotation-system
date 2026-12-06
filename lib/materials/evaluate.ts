/**
 * Material-list formula evaluator (Stage 24 Batch 4).
 *
 * PURE: no Prisma, no lib/data/* function calls — plain data in, plain data out, unit-testable.
 * Implements the CELL and PARTITION grain walks from formula-engine.md §3.
 *
 * Key design decisions here:
 *  0. Stage 35 (formula-engine.md rule 8): before any Proxy exists, each Selection's config is run through the
 *     field-visibility pass against its snapshot type; hidden keys are removed (a stale value is ignored). A hidden
 *     field is never MISSING_PARAM; a formula that FIRES and reads one records HIDDEN_PARAM (FORMULA_SET).
 *  1. The recording param Proxy (makeParamProxy): every param.* read goes through it so that a
 *     blank field records MISSING_PARAM and returns "" — the Proxy is the *only* path to param values.
 *  2. materialCode substitution is a plain {param.x} replace — never through expr-eval — so a blank
 *     code param gets MISSING_PARAM recorded and returns "" (line dropped), not a parse error.
 */
import { Parser } from "expr-eval";
import type { FormulaSetBody } from "../summary/types";
import type { ConfigSnapshot } from "../config-snapshot";
import type { RoomSide } from "../data/rooms";
import { applyFieldVisibility, visibilityFieldsFromRaw } from "../field-visibility";
import { derivePartitionGeometry } from "./geometry";
import type { ParsedDesign } from "./geometry";
import { ProblemCollector } from "./problems";
import { matchItems } from "./match";
import type { MatchCandidate } from "./match";
import { canonicalMatchValue } from "../inventory-matches";

const parser = new Parser();

// ─── Output types ────────────────────────────────────────────────────────────

export interface RawMaterialLine {
  /** Substituted materialCode. Never blank — blank-code formulas are dropped (MISSING_PARAM recorded). */
  code: string;
  /** FormulaDef.unit — one of lib/units.ts MEASUREMENT_UNITS */
  unit: string;
  /** Raw requirement; 3dp for metres. NaN/Infinity lines are dropped (NON_FINITE_QUANTITY recorded). */
  requirement: number;
  /** FormulaDef.slot (ComponentType.code) */
  slot: string;
  /** FormulaDef.id — for Batch 5 slot-merging */
  formulaId: string;
  roomId: string;
  partitionId: string;
  /** Stage 37: the line came from a `materialMatch` formula (one line per matched item). */
  viaMatch?: boolean;
  /** Stage 39 (Q-D37): FormulaDef.aggregation (the evaluator always sets it; absent = "pool"). The evaluator never rounds. */
  aggregation?: "pool" | "perRun";
}

// ─── Evaluator input (pre-processed by buildMaterials in index.ts) ───────────

export interface EvalPartition {
  id: string;
  label: string;
  widthMm: number;
  heightMm: number;
  parsedDesign: ParsedDesign;
}

export interface EvalRoom {
  id: string;
  label: string;
  isClosed: boolean;
  sides: RoomSide[];
  partitions: EvalPartition[];
}

export interface EvalFloor {
  id: string;
  label: string;
  rooms: EvalRoom[];
}

export interface EvalInput {
  formulaSetBody: FormulaSetBody;
  snapshot: ConfigSnapshot;
  floors: EvalFloor[];
  /** selectionId → { componentTypeId, config } */
  selectionMap: Map<string, { componentTypeId: string; config: Record<string, unknown>; label?: string }>;
  /** componentTypeId → ComponentType.code (slot code) */
  componentTypeCodeMap: Map<string, string>;
  /** partitionId → ParsedDesign (for neighborDesignResolver) */
  designMap: Map<string, ParsedDesign>;
  /** Stage 37: inventory items with Matches rows (candidates for `materialMatch` formulas). Absent = none. */
  matchCandidates?: MatchCandidate[];
}

// ─── Recording param Proxy ────────────────────────────────────────────────────

/**
 * Wraps a Selection config object in a Proxy so that every property access is intercepted.
 * A blank or null value triggers `onBlank(key)` (records MISSING_PARAM to the collector) and
 * returns "" — the neutral value that makes conditions evaluate to false and arithmetic to NaN.
 *
 * This Proxy is the ONLY path through which param.* values reach expr-eval or materialCode
 * substitution. A direct config property read anywhere in evaluate.ts would bypass this gate.
 */
function makeParamProxy(
  config: Record<string, unknown>,
  onBlank: (key: string) => void,
  hidden: ReadonlySet<string>,
  onHidden: (key: string) => void,
): Record<string, unknown> {
  return new Proxy(config, {
    get(target, prop) {
      if (typeof prop !== "string") return undefined;
      // A hidden field has no value (stripped before the Proxy) and is never "missing": the read is reported
      // through onHidden, which the caller only turns into a problem if the formula goes on to fire.
      if (hidden.has(prop)) {
        onHidden(prop);
        return "";
      }
      const val = target[prop];
      if (val == null || (typeof val === "string" && val.trim() === "")) {
        onBlank(prop);
        return "";
      }
      return val;
    },
  });
}

// ─── materialCode substitution ────────────────────────────────────────────────

/**
 * Replace all `{param.x}` tokens in a materialCode template using readParam.
 * Never run through expr-eval — plain string replace only (formula-engine.md §3, door.md convention).
 * A blank param value → readParam returns "" → code becomes "" → line dropped by the caller.
 */
function substituteCode(template: string, readParam: (k: string) => string): string {
  return template.replace(/\{param\.([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k) => readParam(k));
}

/** Build a readParam function that routes through the param proxy (recording blank accesses). */
function makeReadParam(proxy: Record<string, unknown>): (k: string) => string {
  return (k: string): string => {
    const val = proxy[k]; // triggers Proxy.get — records MISSING_PARAM if blank, returns ""
    if (val == null) return "";
    if (typeof val === "string") return val;
    return String(val);
  };
}

// ─── Condition/quantity evaluation helpers ────────────────────────────────────

/**
 * Evaluate an expr-eval expression.
 *
 * Return contract:
 * - `number` (including NaN/Infinity) — expression evaluated; NaN/Infinity are non-finite.
 * - `null` — evaluation threw an exception; `onThrow` (if provided) was called with the message.
 *
 * Non-number, non-boolean results (null, undefined, string, object) returned by expr-eval
 * are mapped to NaN so they are caught by the NON_FINITE_QUANTITY guard rather than coerced
 * through Number() which would silently produce 0 for null and NaN only for undefined.
 * Boolean results are mapped to 1/0 (true/false) so a condition expression whose quantity
 * is also used as a flag never silently disappears.
 *
 * `onThrow` is optional: pass it when the call-site needs to distinguish "threw" from
 * "evaluated to a falsy value", i.e. condition evaluation (where both → skip-formula but
 * only a throw should record a problem).
 */
function evaluateExpr(
  expr: string,
  scope: Record<string, unknown>,
  onThrow?: (msg: string) => void,
): number | null {
  try {
    // expr-eval's Value type is narrower than Record<string, unknown>; cast is safe because the
    // Proxy and nested objects expr-eval traverses at runtime behave correctly via property access.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = parser.evaluate(expr, scope as any);
    if (typeof result === "number") return result;
    if (typeof result === "boolean") return result ? 1 : 0;
    // null / undefined / string / object — non-finite, not a throw
    // (e.g. `2 * calc.missing` returns null in expr-eval when calc.missing is undefined)
    return NaN;
  } catch (e) {
    if (onThrow) {
      onThrow(e instanceof Error ? e.message : String(e));
    }
    return null; // threw; quantity callers treat null → NaN → NON_FINITE_QUANTITY
  }
}

function isConditionTrue(condResult: number | null): boolean {
  if (condResult === null) return false;
  return Boolean(condResult);
}

// ─── Hidden-field preparation (Stage 35) ──────────────────────────────────────

interface PreparedSelection {
  componentTypeId: string;
  /** The Selection's config with every hidden key removed. */
  config: Record<string, unknown>;
  label?: string;
  /** Schema keys hidden for this Selection's values. */
  hidden: ReadonlySet<string>;
  /** Schema keys visible for this Selection's values (the matcher reads only these). */
  visibleKeys: ReadonlySet<string>;
  /** fieldKey -> field type, in schema order (snapshot schema, S37-6). */
  fieldTypes: ReadonlyMap<string, string>;
}

function fieldTypesFromRaw(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(raw)) return out;
  for (const f of raw) {
    if (typeof f === "object" && f !== null && typeof (f as { key?: unknown }).key === "string") {
      const t = (f as { type?: unknown }).type;
      out.set((f as { key: string }).key, typeof t === "string" ? t : "field");
    }
  }
  return out;
}

/** Run the one visibility pass for every Selection against its snapshot type's schema. */
function prepareSelections(input: EvalInput): Map<string, PreparedSelection> {
  const fieldsByType = new Map(
    (input.snapshot.componentTypes ?? []).map((t) => [t.id, visibilityFieldsFromRaw(t.fieldsSchema)] as const),
  );
  const typesByType = new Map(
    (input.snapshot.componentTypes ?? []).map((t) => [t.id, fieldTypesFromRaw(t.fieldsSchema)] as const),
  );
  const out = new Map<string, PreparedSelection>();
  for (const [id, sel] of input.selectionMap) {
    const fields = fieldsByType.get(sel.componentTypeId) ?? [];
    const { visibleKeys, values } = applyFieldVisibility(fields, sel.config);
    out.set(id, {
      componentTypeId: sel.componentTypeId,
      config: values,
      label: sel.label,
      hidden: new Set(fields.filter((f) => !visibleKeys.has(f.key)).map((f) => f.key)),
      visibleKeys,
      fieldTypes: typesByType.get(sel.componentTypeId) ?? new Map(),
    });
  }
  return out;
}

// ─── materialMatch (Stage 37) ─────────────────────────────────────────────────

/** Where a match firing happened, for loci and occurrence text. */
interface MatchSite {
  floorId: string;
  roomId: string;
  roomLabel: string;
  partitionId: string;
  partitionLabel: string;
  selectionId: string;
}

/**
 * A `materialMatch` formula fired with finite requirement `req`: bill every ACTIVE matched item with the FULL
 * requirement (one raw line per item, like a code line, S37-3). No active match: INACTIVE_ITEM per inactive item that
 * would have matched, else UNRESOLVED_MATCH naming the Selection's choices.
 */
function emitMatchLines(
  rawLines: RawMaterialLine[],
  collector: ProblemCollector,
  candidates: ReadonlyArray<MatchCandidate>,
  formula: { id: string; unit: string; aggregation?: "pool" | "perRun"; materialMatch?: { exactKeys?: string[] } },
  slotCode: string,
  sel: PreparedSelection,
  site: MatchSite,
  req: number,
): void {
  const exactKeys = formula.materialMatch?.exactKeys;
  const { matched, inactive, keySetMisses, unitMisses } = matchItems(candidates, {
    typeId: sel.componentTypeId,
    unit: formula.unit,
    values: sel.config,
    visibleKeys: sel.visibleKeys,
    fieldTypes: sel.fieldTypes,
    exactKeys,
  });
  if (matched.length > 0) {
    for (const item of matched) {
      rawLines.push({
        code: item.code,
        unit: formula.unit,
        requirement: req,
        slot: slotCode,
        formulaId: formula.id,
        roomId: site.roomId,
        partitionId: site.partitionId,
        viaMatch: true,
        aggregation: formula.aggregation === "perRun" ? "perRun" : "pool",
      });
    }
    return;
  }
  const occurrences = [{ roomName: site.roomLabel, partitionLabel: site.partitionLabel, fieldKey: formula.id }];
  if (inactive.length > 0) {
    for (const item of inactive) {
      collector.add({
        kind: "INACTIVE_ITEM",
        scope: "INVENTORY",
        message: `Inventory item "${item.code}" is inactive`,
        code: item.code,
        occurrences,
      });
    }
    return;
  }
  // Choices: the Selection's visible values of fields some item of this type has a Matches row on (schema order),
  // else every visible dropdown/radio value.
  const rowKeys = new Set<string>();
  for (const c of candidates) {
    if (c.componentTypeId !== sel.componentTypeId) continue;
    for (const k of Object.keys(c.rows)) rowKeys.add(k);
  }
  const choose = (only: (key: string, type: string) => boolean): string[] => {
    const out: string[] = [];
    for (const [key, type] of sel.fieldTypes) {
      if (!sel.visibleKeys.has(key) || !only(key, type)) continue;
      const v = canonicalMatchValue(sel.config[key], type);
      if (v !== null) out.push(v);
    }
    return out;
  };
  // Q-D69: with exactKeys the choices are the Selection's visible values of those fields, in list order.
  let choices: string[] = [];
  if (exactKeys) {
    for (const key of exactKeys) {
      const type = sel.fieldTypes.get(key);
      if (type === undefined || !sel.visibleKeys.has(key)) continue;
      const v = canonicalMatchValue(sel.config[key], type);
      if (v !== null) choices.push(v);
    }
  } else {
    choices = choose((key) => rowKeys.has(key));
  }
  if (choices.length === 0) choices = choose((_, type) => type === "dropdown" || type === "radio");
  const text = choices.length > 0 ? choices.join(" · ") : "this selection";
  let message = `No active ${slotCode} inventory item matches ${text}`;
  if (exactKeys) {
    message += `; Matches fields must be exactly ${exactKeys.join(", ")}`;
    if (keySetMisses.length > 0) {
      const shown = keySetMisses.slice(0, 3).map((c) => c.code).join(", ");
      const more = keySetMisses.length - 3;
      message += `; skipped (different fields): ${shown}${more > 0 ? ` and ${more} more` : ""}`;
    }
  }
  if (unitMisses.length > 0) {
    // Stage 42a B0: name items skipped only because their unit differs (they are never billed).
    const shown = unitMisses.slice(0, 3).map((c) => `${c.code} (${c.measurementUnit}, needs ${formula.unit})`).join(", ");
    const more = unitMisses.length - 3;
    message += `; skipped (different unit): ${shown}${more > 0 ? ` and ${more} more` : ""}`;
  }
  collector.add({
    kind: "UNRESOLVED_MATCH",
    scope: "INVENTORY",
    message,
    matchChoices: text,
    locus: {
      floorId: site.floorId,
      roomId: site.roomId,
      partitionId: site.partitionId,
      selectionId: site.selectionId,
      componentTypeCode: slotCode,
      formulaId: formula.id,
    },
    occurrences,
  });
}

// ─── Main evaluator ───────────────────────────────────────────────────────────

/**
 * Walk every formula across every partition in every room and produce raw material lines.
 * Does NOT throw — all error conditions go to the collector.
 * CELL pass runs first; PARTITION pass follows. This order matches formula-engine.md §3.
 */
export function evaluateAll(input: EvalInput, collector: ProblemCollector): RawMaterialLine[] {
  const rawLines: RawMaterialLine[] = [];
  const { formulaSetBody, floors, componentTypeCodeMap, designMap } = input;
  const selectionMap = prepareSelections(input);
  const matchCandidates = input.matchCandidates ?? [];
  const formulas = formulaSetBody.formulas ?? [];
  const cellFormulas = formulas.filter(f => f.grain === "CELL");
  const partitionFormulas = formulas.filter(f => f.grain === "PARTITION");

  // ── CELL grain pass ──────────────────────────────────────────────────────────
  for (const floor of floors) {
    for (const room of floor.rooms) {
      for (const partition of room.partitions) {
        const { parsedDesign } = partition;
        const sections = parsedDesign.sections;
        for (let si = 0; si < sections.length; si++) {
          const section = sections[si];
          for (let ci = 0; ci < section.cells.length; ci++) {
            const cell = section.cells[ci];
            if (!cell.selectionId) continue;

            const sel = selectionMap.get(cell.selectionId);
            if (!sel) continue; // SELECTION_MISSING — phase A concern, skip here

            const slotCode = componentTypeCodeMap.get(sel.componentTypeId);
            if (!slotCode) continue; // SELECTION_TYPE_UNKNOWN — phase A concern, skip here

            const applicable = cellFormulas.filter(f => f.slot === slotCode);
            if (applicable.length === 0) continue;

            // One calcScope per cell — accumulates fired formula quantities for this cell
            const calcScope: Record<string, number> = {};

            // Per-cell blank-field dedup gate: a blank param triggers MISSING_PARAM at most once
            // per (selectionId + fieldKey) per cell evaluation, regardless of how many formulas
            // read that field. This ensures occurrenceCount reflects cells affected, not formulas.
            const cellBlankSeen = new Set<string>();

            for (const formula of applicable) {
              // Hidden fields this formula reads; reported (HIDDEN_PARAM) only if the formula fires.
              const hiddenReads = new Set<string>();
              const flushHidden = () => {
                for (const key of hiddenReads) {
                  collector.add({
                    kind: "HIDDEN_PARAM",
                    scope: "FORMULA_SET",
                    message: `Room "${room.label}", wall "${partition.label}": formula "${formula.id}" reads field "${key}", which is hidden on "${sel.label ?? slotCode}" (${slotCode}); the formula's condition and the field's Show-when rule disagree`,
                    locus: {
                      floorId: floor.id,
                      roomId: room.id,
                      partitionId: partition.id,
                      selectionId: cell.selectionId!,
                      componentTypeCode: slotCode,
                      fieldKey: key,
                      formulaId: formula.id,
                    },
                  });
                }
              };
              const paramProxy = makeParamProxy(sel.config, (key) => {
                const blankKey = `${cell.selectionId}|${key}`;
                if (cellBlankSeen.has(blankKey)) return; // already recorded for this cell
                cellBlankSeen.add(blankKey);
                collector.add({
                  kind: "MISSING_PARAM",
                  scope: "SELECTION",
                  message: `Room "${room.label}", wall "${partition.label}": formula "${formula.id}": param "${key}" is blank on "${sel.label ?? slotCode}" (${slotCode})`,
                  locus: {
                    floorId: floor.id,
                    roomId: room.id,
                    partitionId: partition.id,
                    partitionLabel: partition.label,
                    sectionIndex: si,
                    cellIndex: ci,
                    selectionId: cell.selectionId!,
                    componentTypeCode: slotCode,
                    fieldKey: key,
                    formulaId: formula.id,
                  },
                });
              }, sel.hidden, (key) => hiddenReads.add(key));
              const readParam = makeReadParam(paramProxy);

              const cellScope = { widthMm: section.widthMm, heightMm: cell.heightMm };
              const scope: Record<string, unknown> = { param: paramProxy, cell: cellScope, calc: calcScope };

              // Evaluate condition (absent = always fires).
              // A throw is distinguished from a false result: a throw records a FORMULA_SET problem
              // (it means the expression itself is broken — typo'd namespace etc.) while a false
              // result is the normal "condition not met, skip formula" path.
              if (formula.condition !== undefined) {
                let condThrew = false;
                const condResult = evaluateExpr(formula.condition, scope, (msg) => {
                  condThrew = true;
                  collector.add({
                    kind: "NON_FINITE_QUANTITY",
                    scope: "FORMULA_SET",
                    message: `Formula "${formula.id}": condition threw an error: ${msg}`,
                    locus: {
                      floorId: floor.id,
                      roomId: room.id,
                      partitionId: partition.id,
                      selectionId: cell.selectionId!,
                      formulaId: formula.id,
                    },
                  });
                });
                if (condThrew || !isConditionTrue(condResult)) continue;
              }

              // Evaluate quantity
              const qResult = evaluateExpr(formula.quantity, scope);
              const quantity = qResult !== null ? qResult : NaN;

              if (!Number.isFinite(quantity)) {
                collector.add({
                  kind: "NON_FINITE_QUANTITY",
                  scope: "FORMULA_SET",
                  message: `Room "${room.label}", wall "${partition.label}": formula "${formula.id}": quantity is not finite (${quantity}) for "${sel.label ?? slotCode}"`,
                  locus: {
                    floorId: floor.id,
                    roomId: room.id,
                    partitionId: partition.id,
                    selectionId: cell.selectionId!,
                    formulaId: formula.id,
                  },
                });
                flushHidden();
                continue;
              }

              // Round metres to 3dp
              const req = formula.unit === "metres" ? Math.round(quantity * 1000) / 1000 : quantity;

              if (formula.materialMatch) {
                emitMatchLines(rawLines, collector, matchCandidates, formula, slotCode, sel, {
                  floorId: floor.id,
                  roomId: room.id,
                  roomLabel: room.label,
                  partitionId: partition.id,
                  partitionLabel: partition.label,
                  selectionId: cell.selectionId!,
                }, req);
                calcScope[formula.id] = req; // finite quantity: downstream calc.* readers see no noise
                flushHidden();
                continue;
              }

              // Substitute materialCode (reads through the same proxy — records MISSING_PARAM if blank)
              const code = substituteCode(formula.materialCode ?? "", readParam);
              if (code === "") {
                // A hidden code param: the formula's own problem is HIDDEN_PARAM. Its quantity is finite, so keep it in
                // calcScope; downstream `calc.<id>` readers then do not add NON_FINITE_QUANTITY noise to the one real problem.
                if (hiddenReads.size > 0) calcScope[formula.id] = req;
                flushHidden();
                continue; // MISSING_PARAM already recorded; drop line
              }

              rawLines.push({
                code,
                unit: formula.unit,
                requirement: req,
                slot: slotCode,
                formulaId: formula.id,
                roomId: room.id,
                partitionId: partition.id,
                aggregation: formula.aggregation === "perRun" ? "perRun" : "pool",
              });

              // Accumulate into calcScope for downstream formulas in this cell's evaluation
              calcScope[formula.id] = req;
              flushHidden();
            }
          }
        }
      }
    }
  }

  // ── PARTITION grain pass ─────────────────────────────────────────────────────
  for (const floor of floors) {
    for (const room of floor.rooms) {
      for (const partition of room.partitions) {
        const { parsedDesign } = partition;

        // Build slot → first Selection config map (section order, then cell order) for this partition.
        // Confirmed with human (partition.md "No mixed-glass partitions"): every cell in a partition
        // resolves to the same param values, so using the first cell of each slot type is sufficient.
        const slotFirstSel = new Map<string, { selectionId: string; config: Record<string, unknown>; label?: string; hidden: ReadonlySet<string>; prep: PreparedSelection }>();
        for (const section of parsedDesign.sections) {
          for (const cell of section.cells) {
            if (!cell.selectionId) continue;
            const sel = selectionMap.get(cell.selectionId);
            if (!sel) continue;
            const slotCode = componentTypeCodeMap.get(sel.componentTypeId);
            if (!slotCode || slotFirstSel.has(slotCode)) continue;
            slotFirstSel.set(slotCode, { selectionId: cell.selectionId, config: sel.config, label: sel.label, hidden: sel.hidden, prep: sel });
          }
        }

        // Build resolvers that close over the maps — kept pure (no DB access)
        const cellSlotResolver = (selId: string): string | null => {
          const s = selectionMap.get(selId);
          if (!s) return null;
          return componentTypeCodeMap.get(s.componentTypeId) ?? null;
        };
        const neighborDesignResolver = (pid: string): ParsedDesign | null =>
          designMap.get(pid) ?? null;

        const geometry = derivePartitionGeometry({
          partitionId: partition.id,
          widthMm: partition.widthMm,
          heightMm: partition.heightMm,
          parsedDesign,
          sides: room.sides,
          isClosed: room.isClosed,
          cellSlotResolver,
          neighborDesignResolver,
        });

        // One calcScope per partition — accumulates fired PARTITION-grain formula quantities
        const calcScope: Record<string, number> = {};

        // Per-partition blank-field dedup gate: mirrors the CELL pass's cellBlankSeen so that
        // occurrenceCount reflects partitions affected, not formulas-per-partition.
        const partitionBlankSeen = new Set<string>();

        for (const formula of partitionFormulas) {
          const selInfo = slotFirstSel.get(formula.slot);
          if (!selInfo) continue; // no cell of this slot type in this partition → formula doesn't apply

          // Hidden fields this formula reads; reported (HIDDEN_PARAM) only if the formula fires.
          const hiddenReads = new Set<string>();
          const flushHidden = () => {
            for (const key of hiddenReads) {
              collector.add({
                kind: "HIDDEN_PARAM",
                scope: "FORMULA_SET",
                message: `Room "${room.label}", wall "${partition.label}": formula "${formula.id}" reads field "${key}", which is hidden on "${selInfo.label ?? formula.slot}" (${formula.slot}); the formula's condition and the field's Show-when rule disagree`,
                locus: {
                  floorId: floor.id,
                  roomId: room.id,
                  partitionId: partition.id,
                  selectionId: selInfo.selectionId,
                  componentTypeCode: formula.slot,
                  fieldKey: key,
                  formulaId: formula.id,
                },
              });
            }
          };
          const paramProxy = makeParamProxy(selInfo.config, (key) => {
            const blankKey = `${selInfo.selectionId}|${key}`;
            if (partitionBlankSeen.has(blankKey)) return; // already recorded for this partition
            partitionBlankSeen.add(blankKey);
            collector.add({
              kind: "MISSING_PARAM",
              scope: "SELECTION",
              message: `Room "${room.label}", wall "${partition.label}": formula "${formula.id}": param "${key}" is blank on "${selInfo.label ?? formula.slot}" (${formula.slot})`,
              locus: {
                floorId: floor.id,
                roomId: room.id,
                partitionId: partition.id,
                partitionLabel: partition.label,
                selectionId: selInfo.selectionId,
                componentTypeCode: formula.slot,
                fieldKey: key,
                formulaId: formula.id,
              },
            });
          }, selInfo.hidden, (key) => hiddenReads.add(key));
          const readParam = makeReadParam(paramProxy);

          const scope: Record<string, unknown> = { param: paramProxy, partition: geometry, calc: calcScope };

          // Evaluate condition (absent = always fires).
          // A throw records a FORMULA_SET problem rather than being treated silently as false.
          if (formula.condition !== undefined) {
            let condThrew = false;
            const condResult = evaluateExpr(formula.condition, scope, (msg) => {
              condThrew = true;
              collector.add({
                kind: "NON_FINITE_QUANTITY",
                scope: "FORMULA_SET",
                message: `Formula "${formula.id}": condition threw an error: ${msg}`,
                locus: {
                  floorId: floor.id,
                  roomId: room.id,
                  partitionId: partition.id,
                  formulaId: formula.id,
                },
              });
            });
            if (condThrew || !isConditionTrue(condResult)) continue;
          }

          // Evaluate quantity
          const qResult = evaluateExpr(formula.quantity, scope);
          const quantity = qResult !== null ? qResult : NaN;

          if (!Number.isFinite(quantity)) {
            collector.add({
              kind: "NON_FINITE_QUANTITY",
              scope: "FORMULA_SET",
              message: `Room "${room.label}", wall "${partition.label}": formula "${formula.id}": quantity is not finite (${quantity})`,
              locus: {
                floorId: floor.id,
                roomId: room.id,
                partitionId: partition.id,
                formulaId: formula.id,
              },
            });
            flushHidden();
            continue;
          }

          const req = formula.unit === "metres" ? Math.round(quantity * 1000) / 1000 : quantity;

          if (formula.materialMatch) {
            emitMatchLines(rawLines, collector, matchCandidates, formula, formula.slot, selInfo.prep, {
              floorId: floor.id,
              roomId: room.id,
              roomLabel: room.label,
              partitionId: partition.id,
              partitionLabel: partition.label,
              selectionId: selInfo.selectionId,
            }, req);
            calcScope[formula.id] = req;
            flushHidden();
            continue;
          }

          const code = substituteCode(formula.materialCode ?? "", readParam);
          if (code === "") {
            if (hiddenReads.size > 0) calcScope[formula.id] = req; // see the CELL pass: no cascade noise from a HIDDEN_PARAM
            flushHidden();
            continue; // MISSING_PARAM already recorded; drop line
          }

          rawLines.push({
            code,
            unit: formula.unit,
            requirement: req,
            slot: formula.slot,
            formulaId: formula.id,
            roomId: room.id,
            partitionId: partition.id,
            aggregation: formula.aggregation === "perRun" ? "perRun" : "pool",
          });

          calcScope[formula.id] = req;
          flushHidden();
        }
      }
    }
  }

  return rawLines;
}
