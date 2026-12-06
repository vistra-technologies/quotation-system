/**
 * Stage 42a B2: pure helpers behind the Inventory import dialog (no React, no I/O, client-safe).
 * Maps the B1 API answers (status plus `code`) to a dialog state, and checks a picked file before any request.
 */

// Mirrors lib/inventory-io.ts (MAX_IMPORT_BYTES, MAX_IMPORT_ITEMS); that module imports node:crypto, so it cannot be
// pulled into client code. tests/unit/inventory-exact-note.test.ts pins the two copies together.
export const CLIENT_MAX_BYTES = 2 * 1024 * 1024;
export const CLIENT_MAX_ITEMS = 2000;

export type FileCheck =
  | { kind: "ok"; file: unknown; itemCount: number }
  | { kind: "tooLarge" }
  | { kind: "notExport" }
  | { kind: "tooMany"; count: number };

/** The client side refusals, in the order the server would apply them. `size` is the picked File's size. */
export function checkImportFile(text: string, size: number): FileCheck {
  if (size > CLIENT_MAX_BYTES) return { kind: "tooLarge" };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "notExport" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { kind: "notExport" };
  const items = (raw as Record<string, unknown>).items;
  if (Array.isArray(items) && items.length > CLIENT_MAX_ITEMS) return { kind: "tooMany", count: items.length };
  return { kind: "ok", file: raw, itemCount: Array.isArray(items) ? items.length : 0 };
}

export type ImportErrorState = "tooLarge" | "badFile" | "stale" | "rowErrors" | "failed";

/**
 * The dialog state for a failed preview or apply. IMPORT_BAD_FILE is never the 2 MB text (it also covers the
 * more than 2000 items refusal), and only the code decides, never the status alone.
 */
export function importErrorState(status: number, body: unknown): ImportErrorState {
  const code = typeof body === "object" && body !== null ? (body as Record<string, unknown>).code : undefined;
  if (status === 400 && code === "IMPORT_TOO_LARGE") return "tooLarge";
  if (status === 400 && code === "IMPORT_BAD_FILE") return "badFile";
  if (status === 409 && code === "IMPORT_STALE") return "stale";
  if (status === 422) return "rowErrors";
  return "failed";
}

/** `inventory-<slug>-<date>.json` from a Content-Disposition header, else the same name computed here. */
export function exportFileName(contentDisposition: string | null, orgSlug: string, now: Date): string {
  const m = contentDisposition?.match(/filename="([^"]+)"/);
  if (m) return m[1];
  return `inventory-${orgSlug}-${now.toISOString().slice(0, 10)}.json`;
}
