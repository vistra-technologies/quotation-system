import { redactDeep } from "./redact";

/** The cleanup report as teardown assembles it (only the fields that can carry Playwright error text matter here). */
export type CleanupReport = {
  cleanupErrors: string[];
  strays: unknown[];
  straysRemoved: unknown[];
  straysRemoveErrors: string[];
  delta: unknown[];
  revertFailures: string[];
} & Record<string, unknown>;

/** What goes to cleanup.json: colour codes stripped, every secret header / cookie / env secret masked. */
export const redactedCleanupReport = <T extends Record<string, unknown>>(report: T): T => redactDeep(report);

/** The message of the error teardown throws on a failed cleanup (printed to stdout by Playwright); built from an already redacted report. */
export function cleanupFailureMessage(safe: CleanupReport): string {
  const { cleanupErrors, strays, straysRemoved, straysRemoveErrors, delta, revertFailures } = safe;
  return `regression cleanup FAILED\n${JSON.stringify({ cleanupErrors, strays, straysRemoved, straysRemoveErrors, delta, revertFailures }, null, 2)}`;
}
