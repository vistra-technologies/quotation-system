import { apiBadRequest } from "@/lib/api-error";
import { IMPORT_BAD_FILE, IMPORT_TOO_LARGE, MAX_IMPORT_BYTES, parseImportFile, type ParsedImportFile } from "@/lib/inventory-io";
import type { NextResponse } from "next/server";

/**
 * The request body shared by the import preview and apply routes (Stage 42a B1):
 * `{ file, deactivateMissing?, hash? }` where `file` is the parsed export file. The 2 MB cap is on the body text
 * (read capped, as `app/api/v1/client-errors/route.ts` does), the 2000 item cap on `file.items`; both are 400.
 */
export type ImportRequest =
  | { ok: true; file: ParsedImportFile; deactivateMissing: boolean; hash: string | null }
  | { ok: false; response: NextResponse };

async function readCapped(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_IMPORT_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readImportRequest(request: Request): Promise<ImportRequest> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  const tooLarge = () => ({ ok: false as const, response: apiBadRequest("The file is larger than 2 MB", IMPORT_TOO_LARGE) });
  if (Number.isFinite(declared) && declared > MAX_IMPORT_BYTES) return tooLarge();

  const text = await readCapped(request);
  if (text === null) return tooLarge();

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, response: apiBadRequest("The file is not valid JSON", IMPORT_BAD_FILE) };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, response: apiBadRequest("Request body must be a JSON object", IMPORT_BAD_FILE) };
  }
  const b = raw as Record<string, unknown>;
  const parsed = parseImportFile(b.file);
  if (!parsed.ok) return { ok: false, response: apiBadRequest(parsed.error, parsed.code) };
  if (b.deactivateMissing !== undefined && typeof b.deactivateMissing !== "boolean") {
    return { ok: false, response: apiBadRequest("deactivateMissing must be a boolean") };
  }
  if (b.hash !== undefined && typeof b.hash !== "string") {
    return { ok: false, response: apiBadRequest("hash must be a string") };
  }
  return {
    ok: true,
    file: parsed.file,
    deactivateMissing: b.deactivateMissing === true,
    hash: typeof b.hash === "string" ? b.hash : null,
  };
}
