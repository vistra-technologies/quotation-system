"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { DETAIL_EMAIL_MAX_LENGTH, DETAIL_TEXT_MAX_LENGTH } from "@/lib/company-details";
import {
  EMPTY_MC_VALUES,
  mcValuesFrom,
  planFill,
  type McCompanyDetails,
  type McKey,
  type McValues,
} from "@/lib/main-contractor-fill";

/**
 * Stage 42b B2 (mockup M4, Q-D91): the main-contractor block inside the Contractor card, its autofill and its notice.
 *
 * Autofill fills EMPTY fields only and never clears or overwrites, also when the company changes (S42b-2).
 * The notice is a tag in the card header (option C); a failed read or a company with nothing to fill shows an
 * in-card tag as well, never a toast. An external user's own company prefills on open (silently on success).
 *
 * The `mainContractor` namespace must be a key in the clientMessages of the inquiries and projects layouts.
 */

type McStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "filled"; company: string }
  | { kind: "no-details"; company: string }
  | { kind: "nothing" }
  | { kind: "failed" };

export interface MainContractorState {
  values: McValues;
  status: McStatus;
  setValue: (key: McKey, value: string) => void;
  /** Read the company's details and fill the empty fields. `silent` suppresses the success notice (open-time prefill). */
  fill: (companyId: string, opts?: { silent?: boolean }) => void;
  /** Company set back to None: cancel a read in flight, clear nothing, no notice. */
  reset: () => void;
}

export function useMainContractor({
  orgSlug,
  initial,
  prefillCompanyId,
}: {
  orgSlug: string;
  initial?: Partial<Record<McKey, string | null>>;
  /** The session user's own company: read once when the form opens. */
  prefillCompanyId?: string | null;
}): MainContractorState {
  const [values, setValues] = useState<McValues>(() => (initial ? mcValuesFrom(initial) : EMPTY_MC_VALUES));
  // An open-time prefill is a read in flight from the first render, so the spinner shows from the start.
  const [status, setStatus] = useState<McStatus>(prefillCompanyId ? { kind: "loading" } : { kind: "idle" });
  // The values a read applies to are the latest ones (typed while it was loading), so read them from a ref.
  const valuesRef = useRef(values);
  const requestRef = useRef(0);

  const setValue = useCallback((key: McKey, value: string) => {
    valuesRef.current = { ...valuesRef.current, [key]: value };
    setValues(valuesRef.current);
  }, []);

  const reset = useCallback(() => {
    requestRef.current++;
    setStatus({ kind: "idle" });
  }, []);

  /** The read itself: state is only set after the await, so an effect may call it (no synchronous setState). */
  const load = useCallback(
    (companyId: string, opts?: { silent?: boolean }) => {
      const request = ++requestRef.current;
      void (async () => {
        try {
          const res = await fetch(`/api/v1/orgs/${orgSlug}/external-companies/${encodeURIComponent(companyId)}`, {
            headers: { accept: "application/json" },
          });
          if (request !== requestRef.current) return;
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const body = (await res.json()) as { company?: McCompanyDetails };
          if (request !== requestRef.current) return;
          const company = body.company ?? {};
          const plan = planFill(valuesRef.current, company);
          valuesRef.current = plan.values;
          setValues(plan.values);
          const name = company.name ?? "";
          if (opts?.silent) setStatus({ kind: "idle" });
          else if (plan.outcome === "filled") setStatus({ kind: "filled", company: name });
          else if (plan.outcome === "no-details") setStatus({ kind: "no-details", company: name });
          else setStatus({ kind: "nothing" });
        } catch {
          if (request === requestRef.current) setStatus({ kind: "failed" });
        }
      })();
    },
    [orgSlug],
  );

  const fill = useCallback(
    (companyId: string, opts?: { silent?: boolean }) => {
      if (!companyId) {
        reset();
        return;
      }
      setStatus({ kind: "loading" });
      load(companyId, opts);
    },
    [load, reset],
  );

  useEffect(() => {
    if (prefillCompanyId) load(prefillCompanyId, { silent: true });
  }, [prefillCompanyId, load]);

  return { values, status, setValue, fill, reset };
}

// ─── Header notice (option C) ────────────────────────────────────────────────

const TAG = "inline-flex h-[18px] max-w-full items-center truncate whitespace-nowrap rounded-[4px] px-1.5 text-[10.5px] font-extrabold";

/** Header right side: the loading spinner or the notice tag. Always mounted so the status region exists before it changes. */
export function MainContractorNotice({ mc }: { mc: MainContractorState }) {
  const t = useTranslations("mainContractor");
  const s = mc.status;
  let tag: { text: string; cls: string } | null = null;
  if (s.kind === "filled") tag = { text: t("tagFilled", { company: s.company }), cls: "bg-status-paid-bg text-status-paid-text" };
  else if (s.kind === "no-details") tag = { text: t("tagNoDetails", { company: s.company }), cls: "bg-status-pending-bg text-status-pending-text" };
  else if (s.kind === "nothing") tag = { text: t("tagNothingToFill"), cls: "bg-status-pending-bg text-status-pending-text" };
  else if (s.kind === "failed") tag = { text: t("tagFailed"), cls: "bg-status-failed-bg text-status-failed-text" };
  return (
    <span role="status" data-testid="mc-notice" className="flex min-w-0 max-w-[46%] items-center gap-2">
      {s.kind === "loading" && (
        <>
          <span
            className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary-soft border-t-primary motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span className="sr-only">{t("loadingDetails")}</span>
        </>
      )}
      {tag && (
        <span className={`${TAG} ${tag.cls}`} title={tag.text}>
          {tag.text}
        </span>
      )}
    </span>
  );
}

/** Edit forms (option B): the company is locked there, so autofill is this button. Render only when a company is set. */
export function FillFromCompanyButton({ mc, companyId }: { mc: MainContractorState; companyId: string }) {
  const t = useTranslations("mainContractor");
  return (
    <button
      type="button"
      disabled={mc.status.kind === "loading"}
      onClick={() => mc.fill(companyId)}
      className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-sm border border-border bg-bg-white px-3 text-xs font-bold text-text-body hover:bg-primary-softer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-[13px] w-[13px]" aria-hidden="true">
        <path d="M23 4v6h-6M1 20v-6h6" />
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
      </svg>
      {t("fillFromCompany")}
    </button>
  );
}

// ─── The fields ──────────────────────────────────────────────────────────────

const INPUT =
  "w-full rounded-sm border border-border bg-bg-white px-3 py-2.5 text-sm text-text-heading placeholder:text-text-placeholder focus:outline-none focus:ring-2 focus:ring-primary/40";
const LABEL = "text-[10px] font-bold uppercase tracking-wider text-text-muted";

function Tip({ label, text }: { label: string; text: string }) {
  return (
    <span
      tabIndex={0}
      aria-label={label}
      className="group/i relative -my-1 inline-flex h-6 w-6 shrink-0 cursor-help items-center justify-center rounded-full align-middle focus-visible:outline-2 focus-visible:outline-primary"
    >
      <span
        aria-hidden="true"
        className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border-[1.5px] border-text-placeholder text-[10.5px] font-extrabold normal-case tracking-normal text-text-placeholder group-hover/i:border-primary group-hover/i:text-primary"
      >
        i
      </span>
      <span
        role="tooltip"
        className="invisible absolute left-0 top-[calc(100%+8px)] z-10 w-max max-w-[240px] rounded-[6px] bg-text-heading px-2.5 py-[7px] text-[11.5px] font-semibold normal-case leading-snug tracking-normal text-white opacity-0 transition-opacity group-hover/i:visible group-hover/i:opacity-100 group-focus/i:visible group-focus/i:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

const DETAIL_ROWS: Array<{
  key: McKey;
  label: string;
  type?: string;
  tip?: boolean;
  placeholder?: string;
}> = [
  { key: "mainContractorContactName", label: "fieldContactName" },
  { key: "mainContractorPhone", label: "fieldPhone", type: "tel" },
  { key: "mainContractorEmail", label: "fieldEmail", type: "email" },
  { key: "mainContractorTaxNumber", label: "fieldTaxNumber", tip: true },
  { key: "mainContractorAddressLine1", label: "fieldAddressLine1", placeholder: "addressLine1Placeholder" },
  { key: "mainContractorAddressLine2", label: "fieldAddressLine2", placeholder: "addressLine2Placeholder" },
  { key: "mainContractorCity", label: "fieldCity" },
  { key: "mainContractorState", label: "fieldState" },
];

/** Grid children for the Contractor card body (a 2 column grid): name, the 8 detail fields, then the divider. */
export function MainContractorFields({ mc, emailInvalid }: { mc: MainContractorState; emailInvalid?: boolean }) {
  const t = useTranslations("mainContractor");
  return (
    <>
      <div className="mb-[14px] flex flex-col gap-1 sm:col-span-2">
        <label htmlFor="mainContractorName" className={`${LABEL} inline-flex h-[15px] items-center gap-1`}>
          {t("fieldName")} <span className="font-normal text-status-failed-text">*</span>
        </label>
        <input
          id="mainContractorName"
          name="mainContractorName"
          type="text"
          required
          autoComplete="off"
          maxLength={DETAIL_TEXT_MAX_LENGTH}
          value={mc.values.mainContractorName}
          onChange={(e) => mc.setValue("mainContractorName", e.target.value)}
          className={INPUT}
        />
      </div>
      {DETAIL_ROWS.map((row) => {
        const bad = row.type === "email" && emailInvalid;
        return (
          <div key={row.key} className="mb-[14px] flex flex-col gap-1">
            <label htmlFor={row.key} className={`${LABEL} inline-flex h-[15px] items-center gap-1`}>
              {t(row.label)}
              {row.tip && <Tip label={t("taxNumberInfoLabel")} text={t("taxNumberTip")} />}
            </label>
            <input
              id={row.key}
              name={row.key}
              type={row.type ?? "text"}
              autoComplete="off"
              maxLength={row.type === "email" ? DETAIL_EMAIL_MAX_LENGTH : DETAIL_TEXT_MAX_LENGTH}
              placeholder={row.placeholder ? t(row.placeholder) : undefined}
              aria-invalid={bad ? true : undefined}
              value={mc.values[row.key]}
              onChange={(e) => mc.setValue(row.key, e.target.value)}
              className={`${INPUT}${bad ? " !border-status-failed-text" : ""}`}
            />
          </div>
        );
      })}
      <div className="mb-[14px] border-t border-border sm:col-span-2" aria-hidden="true" />
    </>
  );
}
