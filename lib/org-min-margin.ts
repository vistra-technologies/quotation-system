/**
 * Organization minimum margin (Stage 39, S39-D1, Q-D39): a nullable percent, 0 to 99.99, at most 2 decimals, dot only.
 * One pure validator shared by the settings route and the settings form. Decimal text only, no float math: the
 * accepted value is returned as a normalised 2-dp string ("20" -> "20.00") that Prisma stores as DECIMAL(5,2).
 */

export type MinMarginError = "format" | "range" | "decimals";

export type ParsedMinMargin = { ok: true; value: string | null } | { ok: false; error: MinMarginError };

/** API / UI wording per error code (the form maps the codes to its own translated copy of the same text). */
export const MIN_MARGIN_ERROR_MESSAGES: Record<MinMarginError, string> = {
  format: "Enter a number from 0 to 99.99.",
  range: "Enter a number from 0 to 99.99.",
  decimals: "Use at most 2 decimal places.",
};

/**
 * `null` clears the margin. A JSON number or a numeric string is accepted when it is plain decimal text with a dot
 * (no sign, no exponent, no comma) of at most 2 decimals and below 100. Whitespace around a string is trimmed; an
 * empty string is NOT a clear here (the form maps an empty input to null itself, the API requires an explicit null).
 */
export function parseMinMarginPct(raw: unknown): ParsedMinMargin {
  if (raw === null) return { ok: true, value: null };

  let text: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false, error: "format" };
    text = String(raw); // exponent forms (1e-7) fall out below as "format"
  } else if (typeof raw === "string") {
    text = raw.trim();
  } else {
    return { ok: false, error: "format" };
  }

  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return { ok: false, error: "format" };
  const intPart = m[1].replace(/^0+(?=\d)/, "");
  const frac = m[2] ?? "";
  if (frac.length > 2) return { ok: false, error: "decimals" };
  if (intPart.length > 2) return { ok: false, error: "range" };
  return { ok: true, value: `${intPart}.${frac.padEnd(2, "0")}` };
}
