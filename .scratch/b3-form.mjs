import fs from "node:fs";
process.chdir("d:/projects/vistra/quotation-system/.worktrees/stage-39-batch-3");
const p = "app/[orgSlug]/admin/settings/_settings-form.tsx";
let s = fs.readFileSync(p, "utf8");
const crlf = s.includes("\r\n");
s = s.replace(/\r\n/g, "\n");
const rep = (a, b) => { if (!s.includes(a)) throw new Error("missing: " + a.slice(0, 60)); s = s.replace(a, () => b); };

rep('import { SUPPORTED_CURRENCIES } from "@/lib/currency";', 'import { SUPPORTED_CURRENCIES } from "@/lib/currency";\nimport { parseMinMarginPct } from "@/lib/org-min-margin";');
rep(` * Edit and Cancel / Save beside its fields. One "General" section with Default Currency for now. Save is disabled
 * until the value differs from the saved one; no confirm dialog; a saved toast; a 5xx shows the Reference code.
 */`, ` * Edit and Cancel / Save beside its fields. One "General" section with Default Currency and (Stage 39, mockup M1,
 * layout A) Minimum Margin: one Edit opens both rows, one Save writes what changed. Save is disabled until a value
 * differs from the saved one and while the margin is invalid (validated as typed, inline error); an empty margin saves
 * NULL ("Not set"); no confirm dialog; a saved toast; a 5xx shows the Reference code.
 */`);
rep('export function SettingsForm({ orgSlug, defaultCurrency }: { orgSlug: string; defaultCurrency: string }) {',
 'export function SettingsForm({\n  orgSlug,\n  defaultCurrency,\n  minMarginPct,\n}: {\n  orgSlug: string;\n  defaultCurrency: string;\n  minMarginPct: string | null;\n}) {');
rep(`  const [draft, setDraft] = useState(defaultCurrency);
`, `  const [draft, setDraft] = useState(defaultCurrency);
  const [savedMargin, setSavedMargin] = useState<string | null>(minMarginPct);
  const [draftMargin, setDraftMargin] = useState(minMarginPct ?? "");
`);
rep(`  const dirty = draft !== saved;
`, `  // Empty input means "Not set" (NULL); anything else goes through the shared validator, as typed.
  const parsedMargin = parseMinMarginPct(draftMargin.trim() === "" ? null : draftMargin);
  const marginError = parsedMargin.ok
    ? null
    : parsedMargin.error === "decimals"
      ? t("minMarginDecimalsError")
      : t("minMarginRangeError");
  const marginChanged = parsedMargin.ok && parsedMargin.value !== savedMargin;
  const dirty = draft !== saved || marginChanged;
`);
rep(`    setDraft(saved);
    setError(null);
    setEditing(true);`, `    setDraft(saved);
    setDraftMargin(savedMargin ?? "");
    setError(null);
    setEditing(true);`);
rep(`    setDraft(saved);
    setError(null);
    setEditing(false);`, `    setDraft(saved);
    setDraftMargin(savedMargin ?? "");
    setError(null);
    setEditing(false);`);
rep("    if (!dirty || saving) return;", "    if (!dirty || saving || !parsedMargin.ok) return;");
rep("        body: JSON.stringify({ defaultCurrency: draft }),", `        body: JSON.stringify({
          ...(draft !== saved ? { defaultCurrency: draft } : {}),
          ...(marginChanged ? { minMarginPct: parsedMargin.value } : {}),
        }),`);
rep(`      const next = (body as { defaultCurrency?: string } | null)?.defaultCurrency ?? draft;
      setSaved(next);
      setDraft(next);`, `      const result = body as { defaultCurrency?: string; minMarginPct?: string | null } | null;
      const next = result?.defaultCurrency ?? draft;
      const nextMargin = result && "minMarginPct" in result ? (result.minMarginPct ?? null) : parsedMargin.value;
      setSaved(next);
      setDraft(next);
      setSavedMargin(nextMargin);
      setDraftMargin(nextMargin ?? "");`);
rep("disabled={saving || !dirty} onClick={save}", "disabled={saving || !dirty || !parsedMargin.ok} onClick={save}");

const marker = `              </div>
            </div>
          </div>
        </section>`;
rep(marker, `              </div>
            </div>
            <div className="grid grid-cols-[260px_minmax(0,1fr)]">
              <div className="flex items-center gap-1.5 rounded-bl-[13px] border-r border-border bg-bg-card px-5 py-4">
                <label id="lbl-min-margin" htmlFor="min-margin" className="text-sm font-bold text-text-heading">
                  {t("fieldMinMargin")}
                </label>
                <Info label={t("minMarginInfoLabel")} text={t("minMarginTip")} />
              </div>
              <div className={\`flex min-w-0 items-center gap-3 px-5 \${editing ? "py-3" : "py-4"}\`}>
                <div className="min-w-0 flex-1">
                  {editing ? (
                    <div className="w-[170px]">
                      <div className="flex">
                        <input
                          id="min-margin"
                          value={draftMargin}
                          onChange={(e) => setDraftMargin(e.target.value)}
                          inputMode="decimal"
                          autoComplete="off"
                          aria-labelledby="lbl-min-margin"
                          aria-invalid={marginError ? true : undefined}
                          aria-describedby={marginError ? "min-margin-err" : undefined}
                          disabled={saving}
                          className={\`h-[34px] w-full rounded-l-sm border px-2 text-right text-sm tabular-nums text-text-heading outline-none focus:border-primary focus:shadow-[0_0_0_2px_rgba(78,127,88,.15)] disabled:cursor-not-allowed disabled:opacity-50 \${marginError ? "border-danger-border bg-[#FFF5F5]" : "border-border bg-bg-white"}\`}
                        />
                        <span className="flex h-[34px] w-11 shrink-0 items-center justify-center rounded-r-sm border border-l-0 border-border bg-bg-subtle text-[11.5px] font-bold text-text-muted">
                          %
                        </span>
                      </div>
                      {marginError ? (
                        <p id="min-margin-err" role="alert" className="mt-1 w-max text-xs font-bold text-status-failed-text">
                          {marginError}
                        </p>
                      ) : null}
                    </div>
                  ) : savedMargin !== null ? (
                    <span data-testid="min-margin-value" className="text-sm font-semibold tabular-nums text-text-heading">
                      {savedMargin}%
                    </span>
                  ) : (
                    <span data-testid="min-margin-value" className="text-sm italic text-text-muted">
                      {t("notSet")}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>`);
rep(`<div className="flex items-center gap-1.5 rounded-bl-[13px] border-r border-border bg-bg-card px-5 py-4">
                <label id="lbl-currency"`, `<div className="flex items-center gap-1.5 border-r border-border bg-bg-card px-5 py-4">
                <label id="lbl-currency"`);
if (crlf) s = s.replace(/\n/g, "\r\n");
fs.writeFileSync(p, s);

const q = "app/[orgSlug]/admin/settings/page.tsx";
let g = fs.readFileSync(q, "utf8"); const c2 = g.includes("\r\n"); g = g.replace(/\r\n/g, "\n");
const r2 = (a, b) => { if (!g.includes(a)) throw new Error("missing: " + a.slice(0, 60)); g = g.replace(a, () => b); };
r2("as { defaultCurrency?: unknown } | null) : null;\n  if (!body || !isSupportedCurrency(body.defaultCurrency)) {",
   "as { defaultCurrency?: unknown; minMarginPct?: unknown } | null) : null;\n  const minMarginPct = body?.minMarginPct ?? null;\n  if (!body || !isSupportedCurrency(body.defaultCurrency) || (minMarginPct !== null && typeof minMarginPct !== \"string\")) {");
r2("<SettingsForm orgSlug={orgSlug} defaultCurrency={body.defaultCurrency} />", "<SettingsForm orgSlug={orgSlug} defaultCurrency={body.defaultCurrency} minMarginPct={minMarginPct} />");
if (c2) g = g.replace(/\n/g, "\r\n");
fs.writeFileSync(q, g);
console.log("ok");
