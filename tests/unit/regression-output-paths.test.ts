import { test } from "node:test";
import assert from "node:assert/strict";
import { redactOutput, stripAnsi } from "../regression/report/redact";
import { formatTestLine, formatErrors } from "../regression/report/line-reporter";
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
