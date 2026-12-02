import path from "node:path";
import type { FullConfig, Reporter, Suite, TestCase, TestError, TestResult } from "@playwright/test/reporter";
import { redactOutput } from "./redact";
import { redactAttachmentDumps, redactErrorDumps } from "./redact-files";

/**
 * Replaces Playwright's built-in `list` reporter, which prints each failed test's full error (an
 * APIRequestContext call log carries the bypass header, cookies and set-cookie) to stdout unredacted.
 * Same shape as `list` (one line per test, then the failures and the totals), but every error text passes
 * through `redactOutput` (colour codes stripped first). Pure formatters are exported for the unit test.
 */
const SYMBOL: Record<string, string> = { passed: "ok", failed: "x", timedOut: "x", interrupted: "x", skipped: "-" };

export function formatTestLine(n: number, title: string, status: string, durationMs: number): string {
  const dur = durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : `${durationMs}ms`;
  return `  ${SYMBOL[status] ?? "?"} ${String(n).padStart(4)} ${redactOutput(title)} (${dur})`;
}

export function formatErrors(title: string, errors: { message?: string; stack?: string; value?: string }[], index: number): string {
  const body = errors.map((e) => redactOutput(e.message ?? e.stack ?? e.value ?? "")).join("\n\n");
  return `  ${index}) ${redactOutput(title)}\n\n${body.split("\n").map((l) => `    ${l}`).join("\n")}\n`;
}

export default class RedactingLineReporter implements Reporter {
  private n = 0;
  private counts = { passed: 0, failed: 0, skipped: 0, flaky: 0 };
  private failures: { test: TestCase; errors: TestError[] }[] = [];
  private startedAt = Date.now();
  printsToStdio() {
    return true;
  }
  private outputDir = "";
  onBegin(config: FullConfig, suite: Suite) {
    this.outputDir = config.projects[0]?.outputDir ?? "";
    console.log(`Running ${suite.allTests().length} tests`);
    console.log("");
  }
  private fullTitle(t: TestCase): string {
    const file = path.relative(process.cwd(), t.location.file);
    return `[${t.parent.project()?.name ?? ""}] › ${file}:${t.location.line}:${t.location.column} › ${t.titlePath().slice(3).join(" › ")}`;
  }
  onTestEnd(t: TestCase, r: TestResult) {
    // Playwright writes error-context.md (the full error incl. the call log) itself, outside any reporter: mask it in place
    redactAttachmentDumps(r.attachments);
    this.n += 1;
    console.log(formatTestLine(this.n, this.fullTitle(t), r.status, r.duration));
    const o = t.outcome();
    if (o === "unexpected") {
      this.counts.failed += 1;
      this.failures.push({ test: t, errors: r.errors });
    } else if (o === "skipped") this.counts.skipped += 1;
    else if (o === "flaky") this.counts.flaky += 1;
    else this.counts.passed += 1;
  }
  onStdOut(chunk: string | Buffer) {
    process.stdout.write(redactOutput(String(chunk)));
  }
  onStdErr(chunk: string | Buffer) {
    process.stderr.write(redactOutput(String(chunk)));
  }
  onError(error: TestError) {
    console.log(redactOutput(error.message ?? error.stack ?? error.value ?? "error"));
  }
  onEnd() {
    if (this.outputDir) redactErrorDumps(this.outputDir); // sweep: any dump that was not seen as an attachment
    console.log("");
    this.failures.forEach((f, i) => console.log(formatErrors(this.fullTitle(f.test), f.errors, i + 1)));
    const mins = ((Date.now() - this.startedAt) / 60000).toFixed(1);
    if (this.counts.flaky) console.log(`  ${this.counts.flaky} flaky`);
    if (this.counts.failed) console.log(`  ${this.counts.failed} failed`);
    if (this.counts.skipped) console.log(`  ${this.counts.skipped} skipped`);
    console.log(`  ${this.counts.passed} passed (${mins}m)`);
  }
}
