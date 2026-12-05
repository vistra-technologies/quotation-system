// Pure helpers for the automatic serial re-run (Stage 41 Batch 0; backlog 2026-10-22). No Playwright imports.
// `--last-failed` re-runs a failed test from a serial describe WITHOUT its predecessors, so tests with describe-level
// state then fail deterministically and a first-pass transient becomes a hard FAIL. The orchestrator widens the
// failed set to every test of any serial file that has a failure.
import { stripComments } from "../coverage-map";

/** True when the source declares a serial describe (`mode: "serial"` or `describe.serial`), comments ignored. */
export function isSerialSource(source: string): boolean {
  const code = stripComments(source);
  return /mode\s*:\s*["']serial["']/.test(code) || /\bdescribe\.serial\s*\(/.test(code);
}

interface ListSuite {
  file?: string;
  specs?: { id: string; file?: string }[];
  suites?: ListSuite[];
}

/** file (as Playwright reports it) -> test ids, from `playwright test --list --reporter=json` output. */
export function idsByFile(list: { suites?: ListSuite[] }): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const visit = (s: ListSuite, inherited: string | undefined) => {
    const file = s.file ?? inherited;
    for (const spec of s.specs ?? []) {
      const f = spec.file ?? file;
      if (!f) continue;
      out.set(f, [...(out.get(f) ?? []), spec.id]);
    }
    for (const child of s.suites ?? []) visit(child, file);
  };
  for (const s of list.suites ?? []) visit(s, undefined);
  return out;
}

/**
 * The failed ids plus, for every serial file holding at least one failed id, all of that file's ids.
 * `serialFiles` uses the same file keys as `byFile`. Order: original failures first, then the added ids.
 */
export function widenFailed(
  failedIds: readonly string[],
  byFile: ReadonlyMap<string, readonly string[]>,
  serialFiles: ReadonlySet<string>,
): { ids: string[]; widenedFiles: string[] } {
  const failed = new Set(failedIds);
  const ids = [...failedIds];
  const widenedFiles: string[] = [];
  for (const [file, fileIds] of byFile) {
    if (!serialFiles.has(file) || !fileIds.some((id) => failed.has(id))) continue;
    const added = fileIds.filter((id) => !failed.has(id));
    if (added.length === 0) continue;
    widenedFiles.push(file);
    for (const id of added) {
      failed.add(id);
      ids.push(id);
    }
  }
  return { ids, widenedFiles };
}
