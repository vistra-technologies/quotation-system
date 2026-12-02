import fs from "node:fs";
import path from "node:path";
import { redactOutput } from "./redact";

/** Playwright's own text dumps of a failed test (written outside any reporter): the error text incl. the call log. */
const isErrorDump = (file: string): boolean => path.basename(file) === "error-context.md";

/** Rewrites a text file in place with every secret masked. Returns true when the content changed. Never throws. */
export function redactFileInPlace(file: string, env: Record<string, string | undefined> = process.env): boolean {
  try {
    const before = fs.readFileSync(file, "utf-8");
    const after = redactOutput(before, env);
    if (after === before) return false;
    fs.writeFileSync(file, after);
    return true;
  } catch {
    return false;
  }
}

/** Redacts every `error-context.md` under `dir` (a sweep for dumps that were not seen as an attachment). */
export function redactErrorDumps(dir: string, env: Record<string, string | undefined> = process.env): number {
  let n = 0;
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (isErrorDump(p) && redactFileInPlace(p, env)) n += 1;
    }
  };
  walk(dir);
  return n;
}

/** Redacts the text-dump attachments of one finished test (by attachment path). */
export function redactAttachmentDumps(attachments: { path?: string }[], env: Record<string, string | undefined> = process.env): number {
  let n = 0;
  for (const a of attachments) if (a.path && isErrorDump(a.path) && redactFileInPlace(a.path, env)) n += 1;
  return n;
}
