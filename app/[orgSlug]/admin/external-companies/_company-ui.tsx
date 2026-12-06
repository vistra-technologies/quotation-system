"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  DETAIL_EMAIL_MAX_LENGTH,
  DETAIL_TEXT_MAX_LENGTH,
  isValidEmailShape,
} from "@/lib/company-details";

/**
 * Shared pieces of the external company detail and create pages (Stage 42b B1, mockup M3 option A, Q-D90):
 * the settings pattern (label column, one card per section), the (i) tip, and the 8 contact and billing rows.
 * Class strings are copied from app/[orgSlug]/admin/settings/_settings-form.tsx (the live reference).
 */

export const BTN_P =
  "inline-flex h-[34px] min-w-[76px] items-center justify-center gap-1.5 whitespace-nowrap rounded-sm border border-primary-dark bg-primary px-3.5 text-[13px] font-bold text-white hover:bg-primary-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50";
export const BTN_S =
  "inline-flex h-[34px] items-center justify-center gap-1.5 whitespace-nowrap rounded-sm border border-border-strong bg-bg-white px-3.5 text-[13px] font-bold text-text-body hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50";

const INPUT =
  "h-[34px] w-full rounded-sm border px-3 text-sm text-text-heading outline-none focus:border-primary focus:shadow-[0_0_0_2px_rgba(78,127,88,.15)] disabled:cursor-not-allowed disabled:opacity-50";
const INPUT_OK = "border-border bg-bg-white";
const INPUT_ERR = "border-danger-border bg-[#FFF5F5]";

export const PENCIL = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-[13px] w-[13px]" aria-hidden="true">
    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
  </svg>
);
export const SPIN = (
  <svg viewBox="0 0 24 24" fill="none" className="h-3.5 w-3.5 animate-spin" aria-hidden="true">
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".3" strokeWidth="3" />
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
  </svg>
);
const ALERT = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-px h-4 w-4 shrink-0" aria-hidden="true">
    <circle cx="12" cy="12" r="10" />
    <path d="M12 8v4M12 16h.01" />
  </svg>
);

/** The (i) icon (24 px hit area, tooltip on hover or focus), same markup as the Organization Settings Info. */
export function Info({ label, text }: { label: string; text: string }) {
  return (
    <span
      tabIndex={0}
      aria-label={label}
      className="group/i relative inline-flex h-6 w-6 shrink-0 cursor-help items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-primary"
    >
      <span
        aria-hidden="true"
        className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border-[1.5px] border-text-placeholder text-[10.5px] font-extrabold text-text-placeholder group-hover/i:border-primary group-hover/i:text-primary"
      >
        i
      </span>
      <span
        role="tooltip"
        className="invisible absolute left-1/2 top-[calc(100%+8px)] z-10 w-max max-w-[240px] -translate-x-1/2 rounded-[6px] bg-text-heading px-2.5 py-[7px] text-[11.5px] font-semibold normal-case leading-snug tracking-normal text-white opacity-0 transition-opacity group-hover/i:visible group-hover/i:opacity-100 group-focus/i:visible group-focus/i:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

export function ErrorBox({ message }: { message: string }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-sm border border-status-failed-bg bg-status-failed-bg px-4 py-3 text-sm text-status-failed-text">
      {ALERT}
      <p>{message}</p>
    </div>
  );
}

/** A section card: title, an action slot (Edit, or Save and Cancel), an optional error, then the rows. */
export function Section({
  id,
  title,
  action,
  error,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`sec-${id}`} className="rounded-md border border-border bg-bg-white shadow-card">
      <div className="flex min-h-[58px] items-center justify-between gap-4 border-b border-border px-5 py-3">
        <h2 id={`sec-${id}`} className="text-[15px] font-extrabold text-text-heading">
          {title}
        </h2>
        {action}
      </div>
      {error ? (
        <div className="border-b border-border px-5 py-4">
          <ErrorBox message={error} />
        </div>
      ) : null}
      <div className="divide-y divide-border">{children}</div>
    </section>
  );
}

/** One label column row. `last` rounds the label cell's bottom left corner to the card. */
export function Row({
  fieldKey,
  label,
  tip,
  editing,
  last,
  children,
}: {
  fieldKey: string;
  label: string;
  tip?: ReactNode;
  editing: boolean;
  last?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[260px_minmax(0,1fr)]">
      <div className={`flex items-center gap-1.5 border-r border-border bg-bg-card px-5 py-4 ${last ? "rounded-bl-[13px]" : ""}`}>
        <label htmlFor={`f-${fieldKey}`} className="text-sm font-bold text-text-heading">
          {label}
        </label>
        {tip}
      </div>
      <div className={`flex min-w-0 items-center px-5 ${editing ? "py-3" : "py-4"}`}>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}

/** Read-only value: bold text, or "Not set" in muted italic (never a dash). */
export function ReadValue({ id, value, notSet }: { id: string; value: string; notSet: string }) {
  return value ? (
    <span data-testid={id} className="text-sm font-semibold text-text-heading [overflow-wrap:anywhere]">
      {value}
    </span>
  ) : (
    <span data-testid={id} className="text-sm italic text-text-muted">
      {notSet}
    </span>
  );
}

export function TextInput({
  id,
  name,
  value,
  onChange,
  disabled,
  required,
  autoFocus,
  type = "text",
  maxLength,
  invalid,
  onBlur,
  errorText,
}: {
  id: string;
  name?: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  type?: "text" | "email" | "tel";
  maxLength?: number;
  invalid?: boolean;
  onBlur?: () => void;
  errorText?: string | null;
}) {
  return (
    <div className="w-full max-w-[460px]">
      <input
        id={`f-${id}`}
        name={name}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        disabled={disabled}
        required={required}
        autoFocus={autoFocus}
        autoComplete="off"
        maxLength={maxLength}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={invalid ? `f-${id}-err` : undefined}
        className={`${INPUT} ${invalid ? INPUT_ERR : INPUT_OK}`}
      />
      {invalid && errorText ? (
        <p id={`f-${id}-err`} role="alert" className="mt-1 text-xs font-bold text-status-failed-text">
          {errorText}
        </p>
      ) : null}
    </div>
  );
}

// ─── The 8 contact and billing fields (Q-D79, S42b-1) ────────────────────────

/** End Client order: contact, phone, email, tax number, then the address. */
export const DETAIL_KEYS = [
  "contactName",
  "phone",
  "email",
  "taxNumber",
  "addressLine1",
  "addressLine2",
  "city",
  "state",
] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];
export type DetailValues = Record<DetailKey, string>;

export function toDetailValues(src: Partial<Record<DetailKey, string | null>>): DetailValues {
  const out = {} as DetailValues;
  for (const k of DETAIL_KEYS) out[k] = src[k] ?? "";
  return out;
}

/** S42b-5: the email shape is checked only when the field is filled. */
export function isEmailInvalid(email: string): boolean {
  const v = email.trim();
  return v !== "" && !isValidEmailShape(v);
}

function useDetailLabels(): Record<DetailKey, string> {
  const t = useTranslations("externalCompanies");
  return {
    contactName: t("fieldContactName"),
    phone: t("fieldPhone"),
    email: t("fieldEmail"),
    taxNumber: t("fieldTaxNumber"),
    addressLine1: t("fieldAddressLine1"),
    addressLine2: t("fieldAddressLine2"),
    city: t("fieldCity"),
    state: t("fieldState"),
  };
}

function TaxTip() {
  const t = useTranslations("externalCompanies");
  return <Info label={t("taxNumberInfoLabel")} text={t("taxNumberTip")} />;
}

/** The 8 rows, read-only ("Not set" when empty). */
export function DetailReadRows({ values }: { values: DetailValues }) {
  const t = useTranslations("externalCompanies");
  const labels = useDetailLabels();
  return (
    <>
      {DETAIL_KEYS.map((k, i) => (
        <Row key={k} fieldKey={k} label={labels[k]} tip={k === "taxNumber" ? <TaxTip /> : undefined} editing={false} last={i === DETAIL_KEYS.length - 1}>
          <ReadValue id={`detail-${k}`} value={values[k]} notSet={t("notSet")} />
        </Row>
      ))}
    </>
  );
}

/**
 * The 8 rows as inputs. The email error shows on leaving the field, then live while typing (AC5); the parent
 * disables Save/Create with `isEmailInvalid`. Input names equal the field keys so the create form can submit them.
 */
export function DetailInputRows({
  values,
  onChange,
  disabled,
  autoFocusFirst,
}: {
  values: DetailValues;
  onChange: (key: DetailKey, value: string) => void;
  disabled?: boolean;
  autoFocusFirst?: boolean;
}) {
  const t = useTranslations("externalCompanies");
  const labels = useDetailLabels();
  const [emailLeft, setEmailLeft] = useState(false);
  return (
    <>
      {DETAIL_KEYS.map((k, i) => {
        const isEmail = k === "email";
        const bad = isEmail && emailLeft && isEmailInvalid(values.email);
        return (
          <Row key={k} fieldKey={k} label={labels[k]} tip={k === "taxNumber" ? <TaxTip /> : undefined} editing last={i === DETAIL_KEYS.length - 1}>
            <TextInput
              id={k}
              name={k}
              type={isEmail ? "email" : k === "phone" ? "tel" : "text"}
              value={values[k]}
              onChange={(v) => onChange(k, v)}
              disabled={disabled}
              autoFocus={autoFocusFirst && i === 0}
              maxLength={isEmail ? DETAIL_EMAIL_MAX_LENGTH : DETAIL_TEXT_MAX_LENGTH}
              invalid={bad}
              onBlur={isEmail ? () => setEmailLeft(true) : undefined}
              errorText={bad ? t("emailInvalid") : null}
            />
          </Row>
        );
      })}
    </>
  );
}
