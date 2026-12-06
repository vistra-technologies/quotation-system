"use client";

import { useTranslations } from "next-intl";
import type { AddedRow, ChangedRow, ImportError, MissingRow } from "@/lib/inventory-io";
import type { ListType } from "@/lib/inventory-list";
import { WARN_ICON } from "./_parts";
import { C, INACTIVE_BADGE, UNASSIGNED_BADGE } from "./_styles";

/** The tab tables of the import dialog (M1 option A). Class strings are the mockup's `import.js` panelTable. */

/** The 200 body of POST import/preview (`previewBody` in lib/inventory-io.ts) as the dialog reads it. */
export interface PreviewData {
  hash: string;
  canApply: boolean;
  file: { itemCount: number };
  counts: { added: number; changed: number; unchanged: number; notInFile: number; risky: number; ignoredPriceFields: number };
  added: AddedRow[];
  changed: ChangedRow[];
  notInFile: MissingRow[];
  errors: ImportError[];
}

export type ImportTab = "added" | "changed" | "missing" | "errors";

export function Flag({ text }: { text: string }) {
  return (
    <span className={C_FLAG}>
      {WARN_ICON}
      {text}
    </span>
  );
}
const C_FLAG =
  "inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-status-pending-border bg-status-pending-bg px-2 py-px text-[11px] font-extrabold text-status-pending-text [&>svg]:h-3 [&>svg]:w-3";

function TypeCell({ code, part, types }: { code: string | null; part?: string; types: ListType[] }) {
  const t = useTranslations("inventory");
  const type = code ? types.find((x) => x.code === code) : undefined;
  return (
    <>
      {code ? (type?.name ?? code) : <span className={UNASSIGNED_BADGE}>{t("unassigned")}</span>}
      {code && part ? <div className="mt-0.5 text-[11.5px] text-text-muted">{part}</div> : null}
    </>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="px-3.5 py-12 text-center text-[13px] font-bold text-text-heading">{text}</div>;
}

const TH = `${C.th} sticky top-0 z-10 bg-bg-subtle`;
const td = (x = "") => `${C.td} ${x}`;

function matches(q: string, ...vals: string[]): boolean {
  const n = q.trim().toLowerCase();
  return n === "" || vals.some((v) => v.toLowerCase().includes(n));
}

/** The rows of the active tab after the search box filter (the box only shows above 50 rows). */
export function tabRowCount(data: PreviewData, tab: ImportTab): number {
  return tab === "added" ? data.added.length : tab === "changed" ? data.changed.length : tab === "missing" ? data.notInFile.length : data.errors.length;
}

export function ImportPanel({ data, tab, deact, query, types }: { data: PreviewData; tab: ImportTab; deact: boolean; query: string; types: ListType[] }) {
  const t = useTranslations("inventory");
  const wrap = (head: React.ReactNode, body: React.ReactNode) => (
    <table className="w-full border-collapse">
      <thead>
        <tr>{head}</tr>
      </thead>
      <tbody>{body}</tbody>
    </table>
  );

  if (tab === "errors") {
    if (data.errors.length === 0) return <Empty text={t("importEmptyErrors")} />;
    return wrap(
      <>
        <th className={`${TH} w-[72px] text-right`}>{t("importColRow")}</th>
        <th className={`${TH} w-[200px]`}>{t("colCode")}</th>
        <th className={TH}>{t("importColProblem")}</th>
      </>,
      data.errors.map((e, i) => (
        <tr key={`${e.row}:${i}`}>
          <td className={td("text-right tabular-nums text-text-muted")}>{e.row}</td>
          <td className={td("whitespace-nowrap font-mono text-xs text-text-heading")}>{e.code}</td>
          <td className={td("font-semibold text-[var(--color-status-failed-text)]")}>{e.message}</td>
        </tr>
      )),
    );
  }

  if (tab === "added") {
    const rows = data.added.filter((r) => matches(query, r.code, r.name));
    if (data.added.length === 0) return <Empty text={t("importEmptyAdded")} />;
    return wrap(
      <>
        <th className={TH}>{t("colCode")}</th>
        <th className={TH}>{t("colName")}</th>
        <th className={TH}>{t("colComponent")}</th>
        <th className={TH}>{t("colPack")}</th>
      </>,
      rows.map((r) => (
        <tr key={r.code}>
          <td className={td("whitespace-nowrap font-mono text-xs text-text-heading")}>{r.code}</td>
          <td className={td("font-semibold text-text-heading")}>
            <div className="line-clamp-2 max-w-[420px]">{r.name}</div>
          </td>
          <td className={td("whitespace-nowrap")}>
            <TypeCell code={r.componentTypeCode} part={r.part} types={types} />
          </td>
          <td className={td("whitespace-nowrap tabular-nums")}>{r.packSize}</td>
        </tr>
      )),
    );
  }

  if (tab === "changed") {
    const rows = data.changed.filter((r) => matches(query, r.code, r.name));
    if (data.changed.length === 0) return <Empty text={t("importEmptyChanged")} />;
    return wrap(
      <>
        <th className={`${TH} w-[170px]`}>{t("colCode")}</th>
        <th className={`${TH} w-[30%]`}>{t("colName")}</th>
        <th className={TH}>{t("importColChanges")}</th>
      </>,
      rows.map((r) => (
        <tr key={r.code}>
          <td className={td("whitespace-nowrap align-top font-mono text-xs text-text-heading")}>{r.code}</td>
          <td className={td("align-top font-semibold text-text-heading")}>
            <div className="line-clamp-2">{r.name}</div>
          </td>
          <td className={td("!py-2 align-top")}>
            {r.fields.map((f) => (
              <div key={f.field} className="grid grid-cols-[132px_1fr] gap-x-2 py-1 leading-relaxed">
                <span className="text-[12.5px] text-text-muted">{f.field}</span>
                <span>
                  <span className="text-text-muted line-through decoration-text-placeholder">{f.before}</span>
                  <span className="mx-1 text-text-muted" aria-hidden="true">
                    {"→"}
                  </span>
                  <span className="font-semibold text-text-heading">{f.after}</span>
                  {f.risky ? (
                    <span className="ml-1 inline-flex align-[1px]">
                      <Flag text={t("importAffectsBilling")} />
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </td>
        </tr>
      )),
    );
  }

  const rows = data.notInFile.filter((r) => matches(query, r.code, r.name));
  if (data.notInFile.length === 0) return <Empty text={t("importEmptyMissing")} />;
  return wrap(
    <>
      <th className={TH}>{t("colCode")}</th>
      <th className={TH}>{t("colName")}</th>
      <th className={TH}>{t("colComponent")}</th>
      <th className={TH}>{t("importColAfter")}</th>
    </>,
    rows.map((r) => (
      <tr key={r.code}>
        <td className={td("whitespace-nowrap font-mono text-xs text-text-heading")}>{r.code}</td>
        <td className={td("font-semibold text-text-heading")}>{r.name}</td>
        <td className={td("whitespace-nowrap")}>
          <TypeCell code={r.componentTypeCode} types={types} />
        </td>
        <td className={td("whitespace-nowrap")}>
          {deact ? (
            <span className="inline-flex items-center gap-2">
              <span className={INACTIVE_BADGE}>{t("statusInactive")}</span>
              <Flag text={t("importAffectsBilling")} />
            </span>
          ) : (
            <span className="text-text-muted">{t("importNoChange")}</span>
          )}
        </td>
      </tr>
    )),
  );
}
