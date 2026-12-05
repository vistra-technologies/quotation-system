"use client";

/**
 * The History drawer of the quotation page (Stage 41 Batch 4, M1 option A, Q-D78): a 720 px side drawer (DrawerShell family)
 * listing the saved copies newest first with the D7 columns, or an empty state. No marker for which copy matches the current
 * quotation. The list is read from GET .../quotation/snapshots (list columns only, never a body) each time it opens.
 */
import { useEffect, useId, useState } from "react";
import { useTranslations } from "next-intl";
import { InfoTip } from "@/components/info-tip";
import { apiErrorMessage } from "@/lib/api-error-message";
import { formatDate, formatDateTime, formatMoney } from "@/lib/quotation/present";
import { DrawerShell } from "../../../admin/inventory/_drawer-shell";
import { C, Spinner } from "./_parts";

/** What GET .../quotation/snapshots returns per copy (list columns only; dates are ISO strings over JSON). */
export interface HistoryRow {
  id: string;
  revision: number;
  number: string;
  createdAt: string;
  createdByName: string;
  currency: string;
  grandTotal: string;
  validUntil: string;
}

const XIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-3.5 w-3.5">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

export function HistoryDrawer({
  orgSlug,
  projectId,
  number,
  opening,
  onClose,
  onOpen,
  onUnauthorized,
}: {
  orgSlug: string;
  projectId: string;
  number: string;
  /** The revision being opened (its row is busy), or null. */
  opening: number | null;
  onClose: () => void;
  onOpen: (revision: number) => void;
  onUnauthorized: () => void;
}) {
  const t = useTranslations("quotation");
  const titleId = useId();
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(`/api/v1/orgs/${orgSlug}/projects/${projectId}/quotation/snapshots`);
        if (!live) return;
        if (res.status === 401) {
          onUnauthorized();
          return;
        }
        const data = (await res.json().catch(() => ({}))) as { snapshots?: HistoryRow[] };
        if (res.ok && Array.isArray(data.snapshots)) setRows(data.snapshots);
        else setError(apiErrorMessage(data, t("errHistory")));
      } catch {
        if (live) setError(t("errHistory"));
      }
    })();
    return () => {
      live = false;
    };
    // The list is read once per open; the callbacks and the translator are stable enough for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgSlug, projectId]);

  const th = (label: string, right = false) => <th className={`${C.th} sticky top-0 z-[1] ${right ? "text-right" : "text-left"}`}>{label}</th>;

  return (
    <DrawerShell titleId={titleId} onRequestClose={onClose} widthClass="w-[720px]">
      <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-6 pb-3.5 pt-5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h2 id={titleId} className="text-base font-extrabold text-text-heading">{t("historyTitle")}</h2>
            <InfoTip label={t("historyTipLabel")} text={t("historyTip")} testId="quotation-history-tip" left />
          </div>
          <p className="mt-0.5 truncate text-xs text-text-muted">{number}</p>
        </div>
        <button type="button" data-testid="quotation-history-close" aria-label={t("historyClose")} onClick={onClose} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border border-border text-text-muted hover:bg-primary-softer"><XIcon /></button>
      </div>
      <div data-testid="quotation-history" className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {error ? (
          <div role="alert" data-testid="quotation-history-error" className="rounded-sm border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2.5 text-xs font-semibold text-[var(--color-status-failed-text)]">{error}</div>
        ) : rows === null ? (
          <div role="status" aria-label={t("historyLoading")} className="flex justify-center py-14 text-text-muted"><Spinner /></div>
        ) : rows.length === 0 ? (
          <div data-testid="quotation-history-empty" className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-bg-subtle text-text-muted">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-5 w-5">
                <path d="M3 12a9 9 0 1 0 2.64-6.36L3 8" />
                <path d="M3 3v5h5" />
                <path d="M12 7v5l3 2" />
              </svg>
            </span>
            <p className="text-sm font-bold text-text-heading">{t("historyEmpty")}</p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-sm border border-border">
            <table className="w-full border-collapse text-[12.5px] [font-variant-numeric:tabular-nums]">
              <thead>
                <tr>
                  {th(t("historyVersionCol"))}
                  {th(t("historyExportedAtCol"))}
                  {th(t("historyExportedByCol"))}
                  {th(t("historyGrandTotalCol"), true)}
                  {th(t("historyValidUntilCol"))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} data-testid="quotation-history-row" data-revision={r.revision} className="hover:[&>td]:bg-bg-page">
                    <td className={`${C.td} whitespace-nowrap`}>
                      <button
                        type="button"
                        data-testid="quotation-history-open"
                        disabled={opening !== null}
                        onClick={() => onOpen(r.revision)}
                        className="text-[12.5px] font-bold text-primary-dark underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {t("historyVersion", { number: r.number, revision: r.revision })}
                      </button>
                    </td>
                    <td className={`${C.td} whitespace-nowrap`}>{formatDateTime(r.createdAt)}</td>
                    <td className={C.td}><div className="max-w-[120px] truncate" title={r.createdByName}>{r.createdByName}</div></td>
                    <td className={`${C.td} whitespace-nowrap text-right tabular-nums`}>
                      <span className="font-extrabold text-text-heading">{formatMoney(r.grandTotal)}</span> <span className="text-[11.5px] text-text-muted">{r.currency}</span>
                    </td>
                    <td className={`${C.td} whitespace-nowrap`}>{formatDate(r.validUntil)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </DrawerShell>
  );
}
