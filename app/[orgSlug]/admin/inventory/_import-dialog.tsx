"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { apiErrorMessage } from "@/lib/api-error-message";
import { checkImportFile, importErrorState } from "@/lib/inventory-import-ui";
import type { ImportError } from "@/lib/inventory-io";
import type { ListType } from "@/lib/inventory-list";
import { ImportPanel, tabRowCount } from "./_import-panels";
import type { ImportTab, PreviewData } from "./_import-panels";
import { InfoTip } from "./_parts";
import { C } from "./_styles";

/**
 * The Inventory import dialog (M1 option A, Q-D88): a 1040 px dialog with tabs. One file in, one preview call, the
 * deactivate switch flips locally (the preview hash is valid for both positions, B1 contract item 1), one apply call.
 * States: checking, refused (client or server refusal), preview, previewFailed, applying, stale, applyFailed.
 * No prices are read or sent: the parsed file goes to the API unmodified.
 */

type Phase = "checking" | "refused" | "preview" | "previewFailed" | "applying" | "stale" | "applyFailed";
type Refusal = { kind: "tooLarge" } | { kind: "notExport" } | { kind: "tooMany"; count: number };

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

const X = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-3.5 w-3.5" aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);
const ALERT = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true">
    <circle cx="12" cy="12" r="10" />
    <path d="M12 8v4M12 16h.01" />
  </svg>
);
const FILE = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
    <path d="M14 2.5H6.8a1.8 1.8 0 0 0-1.8 1.8v15.4a1.8 1.8 0 0 0 1.8 1.8h10.4a1.8 1.8 0 0 0 1.8-1.8V8.3z" />
    <path d="M14 2.5v5.8h5.2" />
  </svg>
);
const UPLOAD = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
    <path d="M12 15V3M7 8l5-5 5 5M5 21h14" />
  </svg>
);
const SEARCH = (
  <svg viewBox="0 0 24 24" fill="none" stroke="var(--color-text-placeholder)" strokeWidth="1.75" strokeLinecap="round" className="absolute left-[9px] top-1/2 h-3.5 w-3.5 -translate-y-1/2" aria-hidden="true">
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.35-4.35" />
  </svg>
);
const SPIN_DARK = "h-6 w-6 animate-spin rounded-full border-2 border-primary-soft border-t-primary";
const LINK = "inline-flex h-7 items-center rounded-sm px-2.5 text-xs font-bold text-primary-dark hover:bg-primary-softer focus-visible:outline-2 focus-visible:outline-primary";
const BANNER_ERR = "flex items-start gap-2 rounded-sm border border-danger-border bg-danger-bg px-3 py-2.5 text-xs font-semibold text-[var(--color-status-failed-text)]";
const BANNER_WARN = "flex items-start gap-2 rounded-sm border border-status-pending-border bg-status-pending-bg px-3 py-2.5 text-xs font-semibold text-status-pending-text";

export interface ImportApplied {
  created: number;
  updated: number;
  deactivated: number;
}

export function ImportDialog({
  file,
  orgSlug,
  types,
  onClose,
  onApplied,
  getRestoreTarget,
}: {
  file: File;
  orgSlug: string;
  types: ListType[];
  onClose: () => void;
  onApplied: (result: ImportApplied) => void;
  getRestoreTarget: () => HTMLElement | null;
}) {
  const t = useTranslations("inventory");
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  // The picked file (swapped by "Choose another file") and the parsed object posted unmodified.
  const [current, setCurrent] = useState<File>(file);
  const parsedRef = useRef<unknown>(null);
  const [phase, setPhase] = useState<Phase>("checking");
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [refusalServer, setRefusalServer] = useState<"tooLarge" | "badFile" | null>(null);
  const [data, setData] = useState<PreviewData | null>(null);
  const [tab, setTab] = useState<ImportTab>("added");
  const [deact, setDeact] = useState(false);
  const [query, setQuery] = useState("");
  const [failMessage, setFailMessage] = useState<string | null>(null);
  const closeRef = useRef(onClose);
  const phaseRef = useRef<Phase>("checking");
  useEffect(() => {
    closeRef.current = onClose;
    phaseRef.current = phase;
  });

  const base = `/api/v1/orgs/${orgSlug}/inventory/import`;

  function showPreview(body: PreviewData) {
    setData(body);
    setTab(body.errors.length > 0 ? "errors" : body.added.length > 0 ? "added" : body.changed.length > 0 ? "changed" : body.notInFile.length > 0 ? "missing" : "added");
    setQuery("");
    setPhase("preview");
  }

  async function runPreview(parsed: unknown, deactivateMissing: boolean) {
    setPhase("checking");
    setFailMessage(null);
    try {
      const res = await fetch(`${base}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: parsed, deactivateMissing }),
      });
      const body: unknown = await res.json().catch(() => null);
      if (res.ok) {
        showPreview(body as PreviewData);
        return;
      }
      const state = importErrorState(res.status, body);
      if (state === "tooLarge" || state === "badFile") {
        setRefusal(null);
        setRefusalServer(state);
        setPhase("refused");
        return;
      }
      setFailMessage(apiErrorMessage(body, t("importPreviewFailed")));
      setPhase("previewFailed");
    } catch {
      setFailMessage(t("importPreviewFailed"));
      setPhase("previewFailed");
    }
  }

  /** A newly picked file replaces the current one: reset, then check it. */
  function load(f: File) {
    setPhase("checking");
    setData(null);
    setRefusal(null);
    setRefusalServer(null);
    setDeact(false);
    parsedRef.current = null;
    void check(f);
  }

  /** Reads and checks the file, then asks for the preview. Starts with an await so the mount effect sets no state itself. */
  async function check(f: File) {
    let text = "";
    try {
      text = await f.text();
    } catch {
      setRefusal({ kind: "notExport" });
      setPhase("refused");
      return;
    }
    const check = checkImportFile(text, f.size);
    if (check.kind !== "ok") {
      setRefusal(check);
      setPhase("refused");
      return;
    }
    parsedRef.current = check.file;
    await runPreview(check.file, false);
  }

  // Checks the file once on mount; the dialog is remounted (keyed) for each new pick from the page.
  useEffect(() => {
    void check(file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function apply() {
    if (!data || !parsedRef.current) return;
    setPhase("applying");
    setFailMessage(null);
    try {
      const res = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: parsedRef.current, deactivateMissing: deact, hash: data.hash }),
      });
      const body: unknown = await res.json().catch(() => null);
      if (res.ok) {
        const r = body as Partial<ImportApplied> | null;
        onApplied({ created: r?.created ?? 0, updated: r?.updated ?? 0, deactivated: r?.deactivated ?? 0 });
        return;
      }
      const state = importErrorState(res.status, body);
      if (state === "stale") {
        setPhase("stale");
      } else if (state === "rowErrors") {
        const errors = (body as { errors?: ImportError[] } | null)?.errors ?? [];
        setData({ ...data, canApply: false, errors });
        setTab("errors");
        setPhase("preview");
      } else if (state === "tooLarge" || state === "badFile") {
        setRefusal(null);
        setRefusalServer(state);
        setPhase("refused");
      } else {
        setFailMessage(apiErrorMessage(body, t("importApplyFailed")));
        setPhase("applyFailed");
      }
    } catch {
      setFailMessage(t("importApplyFailed"));
      setPhase("applyFailed");
    }
  }

  // Escape closes unless an apply is running; focus moves in on open and returns to the opener on close.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || phaseRef.current === "applying") return;
      e.preventDefault();
      closeRef.current();
    }
    document.addEventListener("keydown", onKeyDown);
    panelRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      getRestoreTarget()?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onPanelKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (e.key !== "Tab") return;
    const nodes = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((n) => n.offsetParent !== null || n === document.activeElement);
    if (nodes.length === 0) {
      e.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === panelRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  const busy = phase === "applying";
  const itemCount = data?.file.itemCount ?? 0;
  const showTables = data !== null && (phase === "preview" || phase === "applying" || phase === "stale" || phase === "applyFailed") && itemCount > 0;
  const noChange = data !== null && data.errors.length === 0 && data.added.length === 0 && data.changed.length === 0 && data.notInFile.length === 0;
  const emptyFile = data !== null && itemCount === 0;
  const hasErrors = (data?.errors.length ?? 0) > 0;
  const pickedFile = phase !== "refused" && !(phase === "checking" && data === null);
  const canApply = data !== null && !hasErrors && !noChange && !emptyFile && (phase === "preview" || phase === "applyFailed") && data.canApply;
  const riskyCount = data?.changed.filter((c) => c.risky).length ?? 0;
  const missingLabel = deact ? t("importTabDeactivated") : t("importTabNotInFile");

  const tabs: Array<[ImportTab, string, number]> = data
    ? [
        ["added", t("importTabAdded"), data.added.length],
        ["changed", t("importTabChanged"), data.changed.length],
        ["missing", missingLabel, data.notInFile.length],
        ["errors", t("importTabErrors"), data.errors.length],
      ]
    : [];
  const rowsInTab = data ? tabRowCount(data, tab) : 0;

  function refusalText(): string {
    if (refusalServer === "tooLarge") return t("importTooLarge");
    if (refusalServer === "badFile") return t("importNotExport");
    if (refusal?.kind === "tooLarge") return t("importTooLarge");
    if (refusal?.kind === "tooMany") return t("importTooMany", { count: refusal.count });
    return t("importNotExport");
  }

  function center(inner: React.ReactNode) {
    return <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-3 px-6 py-12 text-center">{inner}</div>;
  }

  let stateBody: React.ReactNode = null;
  if (phase === "checking") {
    stateBody = center(
      <>
        <span className={SPIN_DARK} aria-hidden="true" />
        <p role="status" className="text-[13px] font-bold text-text-heading">
          {t("importChecking")}
        </p>
      </>,
    );
  } else if (phase === "refused") {
    stateBody = center(
      <>
        <div role="alert" className="w-full max-w-[460px] rounded-sm border border-danger-border bg-danger-bg px-4 py-3.5 text-left">
          <p className="flex items-center gap-2 text-[13px] font-extrabold text-[var(--color-status-failed-text)]">
            {ALERT}
            {t("importCantImport")}
          </p>
          <p className="mt-1 pl-[22px] text-[13px] text-text-body">{refusalText()}</p>
        </div>
        <button type="button" onClick={() => againRef.current?.click()} className={`${C.btnS} mt-1`}>
          {UPLOAD}
          {t("importChooseAnother")}
        </button>
      </>,
    );
  } else if (phase === "previewFailed") {
    stateBody = center(
      <div role="alert" className={`${BANNER_ERR} w-full max-w-[460px] text-left`}>
        {ALERT}
        <span>{failMessage ?? t("importPreviewFailed")}</span>
      </div>,
    );
  } else if (emptyFile) {
    stateBody = center(<p className="text-[13px] font-bold text-text-heading">{t("importEmptyFile")}</p>);
  } else if (noChange) {
    stateBody = center(
      <>
        <p className="text-[13px] font-bold text-text-heading">{t("importNoChanges")}</p>
        <p className="text-[13px] text-text-muted">{t("importNoChangesBody")}</p>
      </>,
    );
  }

  const bannerNode =
    phase === "stale" ? (
      <div role="alert" className={BANNER_WARN}>
        {ALERT}
        <span>{t("importStale")}</span>
      </div>
    ) : phase === "applyFailed" ? (
      <div role="alert" className={BANNER_ERR}>
        {ALERT}
        <span>{failMessage ?? t("importApplyFailed")}</span>
      </div>
    ) : null;

  const showToggle = pickedFile && data !== null && !emptyFile && !hasErrors && phase !== "previewFailed";

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onPanelKeyDown}
        className="flex h-[min(760px,calc(100%-48px))] w-[min(1040px,calc(100%-48px))] flex-col overflow-hidden rounded-md border border-border bg-bg-white text-left font-normal shadow-[0_24px_48px_-16px_rgba(27,40,30,.4)] outline-none"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-6 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-extrabold text-text-heading">
              {t("importTitle")}
            </h2>
            <div className="mt-1 flex items-center gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] text-text-muted">
                {FILE}
                <span className="truncate font-mono text-xs text-text-body" data-testid="import-file-name">
                  {current.name}
                </span>
                {data ? (
                  <>
                    <span aria-hidden="true">{"·"}</span>
                    <span className="whitespace-nowrap">{t("importFileItems", { count: itemCount })}</span>
                  </>
                ) : null}
              </span>
              {pickedFile ? (
                <button type="button" disabled={busy} onClick={() => againRef.current?.click()} className={LINK}>
                  {t("importChooseAnother")}
                </button>
              ) : null}
            </div>
          </div>
          <button type="button" aria-label={t("close")} disabled={busy} onClick={onClose} className={C.icon}>
            {X}
          </button>
        </div>

        {stateBody ? (
          <div className="min-h-0 flex-1 overflow-auto">{stateBody}</div>
        ) : showTables && data ? (
          <>
            <div className="flex shrink-0 flex-wrap items-end justify-between gap-x-4 gap-y-2 px-6 pt-3">
              <div role="tablist" aria-label={t("importTabsLabel")} className="flex overflow-x-auto border-b border-border">
                {tabs.map(([id, label, n]) => {
                  const on = tab === id;
                  const bad = id === "errors" && n > 0;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      onClick={() => {
                        setTab(id);
                        setQuery("");
                      }}
                      className={`-mb-px whitespace-nowrap border-b-[3px] px-[18px] py-[9px] text-[13px] font-bold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${on ? "border-primary text-primary-dark" : "border-transparent text-text-muted hover:text-text-body"}`}
                    >
                      {label}
                      {bad ? (
                        <span className="ml-1.5 inline-flex min-w-[20px] items-center justify-center rounded-full bg-status-failed-bg px-1.5 text-[11px] font-extrabold leading-[16px] text-status-failed-text">{n}</span>
                      ) : (
                        <span className="ml-1.5 text-[11.5px] font-normal tabular-nums text-text-muted">{n.toLocaleString("en-US")}</span>
                      )}
                      {id === "changed" && riskyCount > 0 ? (
                        <span className={`${C.count} ml-1.5`} aria-label={t("importRiskyCountAria", { count: riskyCount })}>
                          {riskyCount}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-3 pb-2 text-xs text-text-muted">
                {rowsInTab > 50 && tab !== "errors" ? (
                  <div className="relative w-[240px]">
                    {SEARCH}
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      aria-label={t("importSearchLabel")}
                      placeholder={t("importSearchPlaceholder")}
                      className="h-8 w-full rounded-full border border-border bg-bg-white pl-[30px] pr-3 text-[13px] placeholder:text-text-muted focus:border-primary focus:outline-none"
                    />
                  </div>
                ) : null}
                <span className="whitespace-nowrap">{t("importUnchanged", { count: data.counts.unchanged.toLocaleString("en-US") })}</span>
                {data.counts.ignoredPriceFields > 0 ? (
                  <>
                    <span aria-hidden="true">{"·"}</span>
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      {t("importPriceIgnored", { count: data.counts.ignoredPriceFields })}
                      <InfoTip text={t("importPriceIgnoredTip")} />
                    </span>
                  </>
                ) : null}
              </div>
            </div>
            <div className="mx-6 mb-3 mt-3 min-h-0 flex-1 overflow-auto rounded-sm border border-border bg-bg-white">
              <ImportPanel data={data} tab={tab} deact={deact} query={query} types={types} />
            </div>
          </>
        ) : (
          <div className="min-h-0 flex-1" />
        )}

        {bannerNode ? <div className="shrink-0 px-6 pb-3">{bannerNode}</div> : null}

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-bg-card px-6 py-3.5">
          <div>
            {showToggle ? (
              <label className={`flex items-center gap-2.5 ${busy ? "opacity-50" : ""}`}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={deact}
                  aria-label={t("importSwitch")}
                  disabled={busy}
                  onClick={() => setDeact((d) => !d)}
                  className={`relative h-[22px] w-[38px] flex-shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50 ${deact ? "bg-primary" : "bg-border"}`}
                >
                  <span className={`absolute left-[2px] top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow transition-transform ${deact ? "translate-x-4" : ""}`} />
                </button>
                <span className="text-[13px] font-bold text-text-heading">{t("importSwitch")}</span>
                <InfoTip text={t("importSwitchTip")} />
              </label>
            ) : null}
          </div>
          <div className="flex items-center gap-2.5">
            {hasErrors && data ? (
              <span className="text-xs font-bold text-[var(--color-status-failed-text)]">{t("importFixErrors", { count: data.errors.length })}</span>
            ) : null}
            <button type="button" disabled={busy} onClick={onClose} className={C.btnS}>
              {pickedFile ? t("cancel") : t("close")}
            </button>
            {phase === "stale" ? (
              <button type="button" onClick={() => void runPreview(parsedRef.current, deact)} className={C.btnP}>
                {t("importPreviewAgain")}
              </button>
            ) : pickedFile && phase !== "previewFailed" ? (
              <button type="button" disabled={!canApply} onClick={() => void apply()} className={C.btnP} aria-busy={busy || undefined}>
                {busy ? (
                  <>
                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
                    {t("importApplying")}
                  </>
                ) : (
                  t("importApply")
                )}
              </button>
            ) : null}
          </div>
        </div>
        <input
          ref={againRef}
          type="file"
          accept=".json,application/json"
          data-testid="inventory-import-file-again"
          className="hidden"
          tabIndex={-1}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) {
              setCurrent(f);
              load(f);
            }
          }}
        />
      </div>
    </div>,
    document.body,
  );
}

