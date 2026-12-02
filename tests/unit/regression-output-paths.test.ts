import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactOutput, stripAnsi } from "../regression/report/redact";
import { formatTestLine, formatErrors } from "../regression/report/line-reporter";
import { redactAttachmentDumps, redactErrorDumps, redactFileInPlace } from "../regression/report/redact-files";
import { redactedCleanupReport, cleanupFailureMessage } from "../regression/report/cleanup-output";

/** A real APIRequestContext failure: dim ANSI codes sit in front of every call-log header line. */
const SECRET = "bypass-secret-value-123";
const COOKIE = "__Secure-qs.session_token=sess-abc-999";
const playwrightError = [
  "\u001b[31mapiRequestContext.post: getaddrinfo ENOTFOUND x.example\u001b[39m",
  "Call log:",
  "\u001b[2m  - → POST https://x.example/api/auth/sign-in/email\u001b[22m",
  `\u001b[2m  -   x-vercel-protection-bypass: ${SECRET}\u001b[22m`,
  `\u001b[2m  -   cookie: ${COOKIE}\u001b[22m`,
  `\u001b[2m  -   set-cookie: qs-sa-token=sat-777; Path=/\u001b[22m`,
].join("\n");
const gone = (out: string) => {
  for (const s of [SECRET, "sess-abc-999", "sat-777"]) assert.ok(!out.includes(s), `still contains ${s}: ${out}`);
};

test("redactOutput strips colour codes first, then masks the call-log header lines", () => {
  const out = redactOutput(playwrightError);
  gone(out);
  assert.ok(!out.includes("\u001b"), "colour codes removed");
  assert.match(out, /x-vercel-protection-bypass: \[REDACTED\]/);
  assert.equal(stripAnsi("\u001b[2mhi\u001b[22m"), "hi");
});

test("path 1, the stdout line reporter: a failed test's error and title are redacted", () => {
  gone(formatErrors("J1 title", [{ message: playwrightError }], 1));
  gone(formatErrors("J1 title", [{ stack: playwrightError }], 1));
  gone(formatTestLine(1, `title with ${COOKIE}`, "failed", 12));
  assert.match(formatTestLine(3, "t", "passed", 2500), /^ {2}ok {4}3 t \(2\.5s\)$/);
});

test("paths 2 and 3, teardown: cleanup.json content and the thrown message are redacted", () => {
  const report = {
    runId: "r1", cleanupFailed: true, created: 2, deleted: ["a"], orgsCompared: 1,
    cleanupErrors: [`delete org failed:\n${playwrightError}`],
    strays: [{ kind: "org", id: "i", label: "rgr-r1-b" }],
    straysRemoved: [], straysRemoveErrors: [playwrightError], straysLeftForOtherRuns: [],
    delta: [], revertFailures: [playwrightError],
  };
  const safe = redactedCleanupReport(report);
  gone(JSON.stringify(safe)); // what is written to cleanup.json
  gone(cleanupFailureMessage(safe)); // what is thrown (and printed)
  assert.equal(safe.created, 2, "non-string fields untouched");
  assert.deepEqual(safe.strays, report.strays);
  assert.match(cleanupFailureMessage(safe), /^regression cleanup FAILED\n/);
});

test("path 4, Playwright's own error-context.md: redacted in place (attachment path and directory sweep)", () => {
  const dumpOf = (title: string) => [
    "# Instructions", "", "- Following Playwright test failed.", "", "# Test info", "", `- Name: ${title}`, "",
    "# Error details", "", "```", playwrightError, "```", "", "# Test source", "", "```ts", "  82 |     await ctx.post(url);", "```", "",
  ].join("\n");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rgr-errctx-"));
  try {
    const a = path.join(dir, "test-a");
    const b = path.join(dir, "nested", "test-b");
    fs.mkdirSync(a, { recursive: true });
    fs.mkdirSync(b, { recursive: true });
    const fa = path.join(a, "error-context.md");
    const fb = path.join(b, "error-context.md");
    const other = path.join(a, "notes.md");
    fs.writeFileSync(fa, dumpOf("A"));
    fs.writeFileSync(fb, dumpOf("B"));
    fs.writeFileSync(other, playwrightError); // not a dump: left alone
    // per-test attachment path
    assert.equal(redactAttachmentDumps([{ path: fa }, { path: undefined }, { path: other }]), 1);
    gone(fs.readFileSync(fa, "utf-8"));
    assert.match(fs.readFileSync(fa, "utf-8"), /x-vercel-protection-bypass: \[REDACTED\]/);
    assert.match(fs.readFileSync(fa, "utf-8"), /# Error details/); // structure kept
    // sweep finds the one not seen as an attachment
    assert.equal(redactErrorDumps(dir), 1);
    gone(fs.readFileSync(fb, "utf-8"));
    assert.ok(fs.readFileSync(other, "utf-8").includes(SECRET));
    assert.equal(redactErrorDumps(dir), 0, "idempotent");
    assert.equal(redactFileInPlace(path.join(dir, "missing.md")), false, "a missing file never throws");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
