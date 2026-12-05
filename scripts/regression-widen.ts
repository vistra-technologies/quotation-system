// Stage 41 Batch 0 (backlog 2026-10-22): run by scripts/regression.mjs between the passes. Widens the shared
// last-run file so the `--last-failed` re-run includes every test of the serial describe (or file) that had a failure.
// Usage: tsx scripts/regression-widen.ts <path to last-run.json>. Never fails the run: on any problem it leaves the file as is.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { groupsByFile, serialLines, widenFailed } from "../tests/regression/fixtures/widen-serial";

const lastRunFile = process.argv[2];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function main(): void {
  if (!lastRunFile || !fs.existsSync(lastRunFile)) return;
  const lastRun = JSON.parse(fs.readFileSync(lastRunFile, "utf-8")) as { status?: string; failedTests?: string[] };
  const failed = lastRun.failedTests ?? [];
  if (failed.length === 0) return;

  const r = spawnSync("npx", ["playwright", "test", "-c", "playwright.regression.config.ts", "--list", "--reporter=json"], {
    cwd: ROOT,
    shell: true,
    encoding: "utf-8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const out = r.stdout ?? "";
  const list = JSON.parse(out.slice(out.indexOf("{")));
  const byFile = groupsByFile(list);

  const base = path.join(ROOT, "tests", "regression");
  const serial = new Map<string, number[]>();
  for (const file of byFile.keys()) {
    const abs = path.isAbsolute(file) ? file : path.join(base, file);
    if (fs.existsSync(abs)) serial.set(file, serialLines(fs.readFileSync(abs, "utf-8")));
  }

  const { ids, widened } = widenFailed(failed, byFile, serial);
  if (widened.length === 0) {
    console.log("regression-widen: no failed test sits in a serial file; the re-run set is unchanged");
    return;
  }
  for (const w of widened) console.log(`regression-widen: re-running the whole serial block ${w}`);
  fs.writeFileSync(lastRunFile, JSON.stringify({ ...lastRun, failedTests: ids }, null, 2));
}

try {
  main();
} catch (err) {
  console.log(`regression-widen: skipped (${err instanceof Error ? err.message : String(err)}); the re-run set is unchanged`);
}
