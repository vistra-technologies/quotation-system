"use client";

/**
 * Summary "Other" section (Stage 40 Batch 5, signed-off mockup M5 rev 2; Q-D45, Q-D48, Q-D52, Q-D65 to Q-D67).
 * Rendered as the last <tbody> of the Material List table. No price anywhere. The rows are server props only: every
 * add, edit and delete is ONE row-level call (POST, PATCH or DELETE .../extra-items, Stage 41 D1) followed by
 * `router.refresh()`, so the table, the notices and the PDF rows all come from the same server render. Hidden until the first item is added (empty = only the foot row for
 * editors); read-only viewers (project not Draft) see no entry point.
 */
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ContextMenu } from "@/components/context-menu";
import { SelectField } from "@/components/select-field";
import { Spinner } from "@/components/spinner";
import { InfoTip } from "@/components/info-tip";
import { apiErrorMessage } from "@/lib/api-error-message";
import { centsToFixed } from "@/lib/money";
import { lineRange } from "@/lib/quotation/line-edit";
import { MEASUREMENT_UNITS, unitSymbol } from "@/lib/units";
import { formatUnit } from "@/lib/summary/view";
import type { EnrichedExtraItem } from "@/lib/extra-items";
import {
  MAX_OTHER_ROWS,
  customErrors,
  customValid,
  filterPicker,
  checkTypedPrice,
  parseQuantity,
  pickerChips,
  priceSuffix,
  type PriceBand,
  rowName,
  rowUnit,
  type PickerItem,
} from "@/lib/extra-items-ui";
import { DrawerShell } from "../../../admin/inventory/_drawer-shell";
import { C } from "../../../admin/inventory/_styles";

const TH = "whitespace-nowrap border border-border bg-primary-softer px-2.5 py-1.5 text-[11px] font-extrabold uppercase tracking-wide text-text-heading";
const TD = "border border-border bg-bg-white px-2.5 py-1.5 text-text-body";
const SM = "inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-sm border border-border bg-bg-white px-3 text-xs font-bold text-text-body hover:bg-primary-softer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50";
const XS = "inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-sm border border-border bg-bg-white px-2 text-[11.5px] font-bold text-text-body hover:bg-primary-softer focus-visible:outline-2 focus-visible:outline-primary";
const XSP = "inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-sm border border-primary-dark bg-primary px-2 text-[11.5px] font-bold text-white hover:bg-primary-dark focus-visible:outline-2 focus-visible:outline-primary";
const ICON24 = "flex h-6 w-6 items-center justify-center rounded-sm text-text-muted hover:bg-bg-hover hover:text-text-heading focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";
const TAG = "inline-flex h-[18px] items-center rounded-[4px] bg-status-refunded-bg px-1.5 font-sans text-[10.5px] font-extrabold text-status-refunded-text";

const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
const Chev = () => (<svg {...svg} className="h-3 w-3"><path d="m6 9 6 6 6-6" /></svg>);
const Pencil = () => (<svg {...svg} className="h-[13px] w-[13px]"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>);
const Trash = () => (<svg {...svg} className="h-[13px] w-[13px]"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" /></svg>);
const Check = () => (<svg {...svg} className="h-3 w-3"><path d="M20 6 9 17l-5-5" /></svg>);
const BoxIcon = () => (<svg {...svg} className="h-3.5 w-3.5"><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="m3 8 9 5 9-5M12 13v8" /></svg>);
const TextIcon = () => (<svg {...svg} className="h-3.5 w-3.5"><path d="M4 7V4h16v3M9 20h6M12 4v16" /></svg>);
const SearchIcon = () => (<svg {...svg} strokeWidth={1.75} className="absolute left-[9px] top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-placeholder"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" /></svg>);
const XIcon = () => (<svg {...svg} className="h-3.5 w-3.5"><path d="M18 6 6 18M6 6l12 12" /></svg>);

export interface OtherSectionProps {
  orgSlug: string;
  projectId: string;
  rows: EnrichedExtraItem[];
  /** The project is Draft: editors get the entry point; everyone else a read-only table (S40-D5). */
  canEdit: boolean;
}

type Drawer = { kind: "picker" } | { kind: "custom" } | { kind: "edit"; id: string } | null;

const qtyText = (q: number, unit: string) => `${q.toLocaleString("en-GB", { maximumFractionDigits: 3 })} ${formatUnit(unit, q)}`;

export function OtherSection({ orgSlug, projectId, rows, canEdit }: OtherSectionProps) {
  const t = useTranslations("otherItems");
  const router = useRouter();
  // `pending` stays true until router.refresh() has landed, so no mutation is sent from a stale list (review-8 #2).
  const [pending, startTransition] = useTransition();
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [deleting, setDeleting] = useState<EnrichedExtraItem | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = saving || pending;
  const [error, setError] = useState<string | null>(null);

  const url = `/api/v1/orgs/${orgSlug}/projects/${projectId}/extra-items`;

  /** One row-level write (add: POST; edit: PATCH `/<rowId>`; remove: DELETE `/<rowId>`). True on success (the page is then refreshed from the server). */
  const write = useCallback(async (method: "POST" | "PATCH" | "DELETE", rowId: string | null, payload: unknown, failure: string): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(rowId ? `${url}/${rowId}` : url, {
        method,
        ...(payload === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(apiErrorMessage(body, failure));
        return false;
      }
      startTransition(() => router.refresh());
      return true;
    } catch {
      setError(failure);
      return false;
    } finally {
      setSaving(false);
    }
  }, [url, router]);

  const full = rows.length >= MAX_OTHER_ROWS;

  function openMenu(e: React.MouseEvent<HTMLButtonElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 4 });
  }
  const menuItems = [
    { label: t("menuInventory"), icon: <BoxIcon />, onClick: () => { setMenu(null); setError(null); setDrawer({ kind: "picker" }); } },
    { label: t("menuCustom"), icon: <TextIcon />, onClick: () => { setMenu(null); setError(null); setDrawer({ kind: "custom" }); } },
  ];
  const addButton = (label: string, testId: string) => (
    <button type="button" data-testid={testId} aria-haspopup="menu" aria-expanded={menu !== null} disabled={full || busy} onClick={openMenu} className={SM}>
      {label}
      <Chev />
    </button>
  );

  let body: React.ReactNode = null;
  if (rows.length === 0 && mode === "read") {
    // Hidden until the first item: editors get only the foot row, viewers nothing (Q-D52).
    body = canEdit ? (
      <tbody data-testid="other-add-row">
        <tr>
          <td colSpan={6} className={`${TD} bg-bg-card py-2`}>{addButton(t("addOtherItems"), "other-add-menu")}</td>
        </tr>
      </tbody>
    ) : null;
  } else {
    body = (
      <tbody data-testid="other-section">
        <tr>
          <th className={`${TH} w-9 text-center`}>#</th>
          <th className={`${TH} text-left`}>{t("colCode")}</th>
          <th className={`${TH} text-left`}>{t("sectionTitle")}</th>
          <th className={`${TH} text-right`}>{t("colQty")}</th>
          <th colSpan={2} className={`${TH} text-right`}>
            <div className="flex min-h-6 items-center justify-end">
              {canEdit && mode === "edit" ? (
                <button type="button" data-testid="other-done" disabled={busy} className={XSP} onClick={() => setMode("read")}><Check />{t("done")}</button>
              ) : canEdit && rows.length > 0 ? (
                <button type="button" data-testid="other-edit" disabled={busy} className={XS} onClick={() => setMode("edit")}><Pencil />{t("edit")}</button>
              ) : null}
            </div>
          </th>
        </tr>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={6} className={`${TD} py-3`}>
              <div className="flex min-h-8 items-center justify-between gap-3">
                <span className="text-text-muted">{t("none")}</span>
                {addButton(t("addItem"), "other-add-item")}
              </div>
            </td>
          </tr>
        ) : (
          rows.map((r, i) => (
            <tr key={r.id} data-testid="other-row" data-row-id={r.id} className="hover:bg-bg-page">
              <td className={`${TD} text-center`}>{i + 1}</td>
              <td className={`${TD} whitespace-nowrap`}>{r.kind === "INVENTORY" ? r.code : <span className={TAG}>{t("customTag")}</span>}</td>
              <td className={TD}><div className="line-clamp-2">{rowName(r)}</div></td>
              <td className={`${TD} whitespace-nowrap text-right`}>{qtyText(r.quantity, rowUnit(r))}</td>
              <td colSpan={2} className={`${TD} py-1`}>
                {mode === "edit" && canEdit ? (
                  <div className="flex justify-end gap-0.5">
                    <button type="button" data-testid="other-row-edit" disabled={busy} aria-label={t("editRow", { name: rowName(r) })} className={ICON24} onClick={() => { setError(null); setDrawer({ kind: "edit", id: r.id }); }}><Pencil /></button>
                    <button type="button" data-testid="other-row-delete" disabled={busy} aria-label={t("deleteRow", { name: rowName(r) })} className={`${ICON24} hover:text-[var(--color-status-failed-text)]`} onClick={() => { setError(null); setDeleting(r); }}><Trash /></button>
                  </div>
                ) : null}
              </td>
            </tr>
          ))
        )}
        {mode === "edit" && canEdit && rows.length > 0 ? (
          <tr>
            <td colSpan={6} className={`${TD} bg-bg-card py-2`}>{addButton(t("addItem"), "other-add-item")}</td>
          </tr>
        ) : null}
      </tbody>
    );
  }

  const editing = drawer?.kind === "edit" ? rows.find((r) => r.id === drawer.id) ?? null : null;

  return (
    <>
      {body}
      {menu ? <ContextMenu anchorX={menu.x} anchorY={menu.y} items={menuItems} onClose={() => setMenu(null)} /> : null}
      {drawer?.kind === "picker" ? (
        <PickerDrawer
          orgSlug={orgSlug}
          projectId={projectId}
          takenCodes={new Set(rows.filter((r) => r.kind === "INVENTORY").map((r) => (r as { code: string }).code))}
          busy={busy}
          error={error}
          onClose={() => { setDrawer(null); setError(null); }}
          onAdd={async (item, quantity) => {
            const ok = await write("POST", null, { kind: "INVENTORY", code: item.code, quantity }, t("saveFailed"));
            if (ok) setDrawer(null);
          }}
        />
      ) : null}
      {drawer?.kind === "custom" || (drawer?.kind === "edit" && editing) ? (
        <ItemDrawer
          key={drawer.kind === "edit" ? drawer.id : "new"}
          row={editing}
          busy={busy}
          error={error}
          onClose={() => { setDrawer(null); setError(null); }}
          onSubmit={async (values) => {
            const ok = editing
              ? await write("PATCH", editing.id, values, t("saveFailed"))
              : await write("POST", null, { kind: "FREE", ...values }, t("saveFailed"));
            if (ok) setDrawer(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        isOpen={deleting !== null}
        title={t("deleteTitle")}
        message={deleting ? t.rich("deleteBody", { name: rowName(deleting), b: (chunks) => <b>{chunks}</b> }) : ""}
        errorMessage={deleting ? error : null}
        confirmLabel={t("delete")}
        pendingAction={busy ? "confirm" : null}
        onCancel={() => { setDeleting(null); setError(null); }}
        onConfirm={async () => {
          if (!deleting) return;
          const ok = await write("DELETE", deleting.id, undefined, t("deleteFailed"));
          if (ok) setDeleting(null);
        }}
      />
    </>
  );
}

// ─── Drawers ─────────────────────────────────────────────────────────────────────────────────────────────

export function DrawerFrame({ titleId, title, sub, onClose, foot, band, children }: { titleId: string; title: string; sub?: string; onClose: () => void; foot: React.ReactNode; band?: React.ReactNode; children: React.ReactNode }) {
  const t = useTranslations("otherItems");
  return (
    <DrawerShell titleId={titleId} onRequestClose={onClose} widthClass="w-[480px]">
      <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-6 pb-3.5 pt-5">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-extrabold text-text-heading">{title}</h2>
          {sub ? <p className="mt-0.5 truncate text-xs text-text-muted">{sub}</p> : null}
        </div>
        <button type="button" aria-label={t("close")} onClick={onClose} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border border-border text-text-muted hover:bg-primary-softer"><XIcon /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>
      {band}
      <div className="flex shrink-0 items-center justify-end gap-3 border-t border-border bg-bg-card px-6 py-3">{foot}</div>
    </DrawerShell>
  );
}

export function FailBox({ message, action }: { message: string | null; action?: React.ReactNode }) {
  if (!message) return null;
  return (
    <div role="alert" data-testid="other-drawer-error" className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-sm border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2.5 text-xs font-semibold text-[var(--color-status-failed-text)]">
      <span className="min-w-0 flex-1">{message}</span>
      {action}
    </div>
  );
}

/** The quotation-page staff price context (Stage 41 Batch 2): the quotation currency. Absent = no price field (QUOTE only, D6). */
export interface PricingCtx {
  currency: string;
}

/** One Unit price field (M1 option A): suffix input, then the range line or the (i) for "leave blank". */
function PriceField({ id, value, onChange, suffix, band, hasBand, error, disabled, blankTip }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  suffix: string;
  band: PriceBand | null;
  hasBand: boolean;
  error: string | null;
  disabled?: boolean;
  blankTip: boolean;
}) {
  const t = useTranslations("otherItems");
  const r = hasBand && band ? lineRange({ minPrice: band.minPrice, defaultPrice: band.defaultPrice, allowAbove: band.allowAbove }) : null;
  const hint = r ? (r.max === null ? t("priceRangeUp", { min: r.min }) : t("priceRange", { min: r.min, max: r.max })) : t("priceAny");
  return (
    <div className="flex flex-col gap-1.5">
      <span className={`flex items-center gap-1 ${C.label}`}>
        <label htmlFor={id}>{t("unitPrice")}</label>
        {blankTip ? <InfoTip label={t("blankTipLabel")} text={t("blankTip")} left testId="other-price-blank-tip" /> : null}
      </span>
      <div className="flex">
        <input
          id={id}
          data-testid="other-price"
          inputMode="decimal"
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange(e.target.value)}
          className={`${C.input} rounded-r-none text-right tabular-nums disabled:cursor-not-allowed disabled:bg-bg-subtle ${error ? C.inErr : C.inOk}`}
        />
        <span className="flex h-[34px] items-center whitespace-nowrap rounded-r-sm border border-l-0 border-border bg-bg-subtle px-2 text-[11.5px] font-bold text-text-muted">{suffix}</span>
      </div>
      {error ? <p role="alert" data-testid="other-price-error" className={`${C.err} mt-0`}>{error}</p> : <p data-testid="other-price-range" className="text-[11px] tabular-nums text-text-muted">{hint}</p>}
    </div>
  );
}

export function PickerDrawer({ orgSlug, projectId, takenCodes, busy, error, pricing, onClose, onAdd }: {
  orgSlug: string;
  projectId: string;
  takenCodes: Set<string>;
  busy: boolean;
  error: string | null;
  /** Quotation page, staff only: a Unit price band above the footer, prefilled from the item's Inventory price. */
  pricing?: PricingCtx;
  onClose: () => void;
  onAdd: (item: PickerItem, quantity: number, unitPrice?: string) => void;
}) {
  const t = useTranslations("otherItems");
  const [items, setItems] = useState<PickerItem[] | null>(null);
  const [types, setTypes] = useState<Array<{ id: string; name: string }>>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [chip, setChip] = useState("all");
  const [picked, setPicked] = useState<PickerItem | null>(null);
  const [qty, setQty] = useState("");
  const [prices, setPrices] = useState<Record<string, { price: string; min: string; allowAbove: boolean; pack: boolean }>>({});
  const [priceText, setPriceText] = useState("");
  const loaded = useRef(false);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const base = `/api/v1/orgs/${orgSlug}`;
    Promise.all([
      fetch(`${base}/projects/${projectId}/extra-items/options${pricing ? "?prices=1" : ""}`),
      fetch(`${base}/component-types`),
    ])
      .then(async ([a, b]) => {
        if (!a.ok) {
          const body = (await a.json().catch(() => ({}))) as { error?: string };
          setLoadError(apiErrorMessage(body, t("loadFailed")));
          return;
        }
        const data = (await a.json()) as { items: PickerItem[]; prices?: Record<string, { price: string; min: string; allowAbove: boolean; pack: boolean }> };
        setItems(data.items);
        if (data.prices) setPrices(data.prices);
        if (b.ok) setTypes(((await b.json()) as { componentTypes: Array<{ id: string; name: string }> }).componentTypes.map((c) => ({ id: c.id, name: c.name })));
      })
      .catch(() => setLoadError(t("loadFailed")));
  }, [orgSlug, projectId, pricing, t]);

  const chips = items ? pickerChips(items, types, t("chipShared"), t("chipAll")) : [];
  const shown = items ? filterPicker(items, q, chip) : [];
  const qtyValue = parseQuantity(qty);
  const pickedPrice = picked ? prices[picked.code] ?? null : null;
  const band: PriceBand | null = pickedPrice ? { minPrice: pickedPrice.min, defaultPrice: pickedPrice.price, allowAbove: pickedPrice.allowAbove } : null;
  const typed = checkTypedPrice(priceText, band);
  const canAdd = picked !== null && qtyValue !== null && !typed.error && !busy;
  const qtyBad = qty.trim() !== "" && qtyValue === null;

  return (
    <DrawerFrame
      titleId="other-picker-title"
      title={t("drawerAddInventory")}
      onClose={onClose}
      band={pricing ? (
        <div className="shrink-0 border-t border-border bg-bg-white px-6 py-3">
          <div className="w-[240px]">
            <PriceField
              id="other-picker-price"
              value={priceText}
              onChange={setPriceText}
              suffix={priceSuffix(pricing.currency, picked, pickedPrice?.pack ?? false)}
              band={band}
              hasBand={pickedPrice !== null}
              error={typed.error}
              disabled={!picked}
              blankTip={pickedPrice === null}
            />
          </div>
        </div>
      ) : undefined}
      foot={
        <>
          <div className="mr-auto flex items-center gap-2">
            <label htmlFor="other-picker-qty" className={C.label}>{t("quantity")}</label>
            <div className="flex w-[150px]">
              <input
                id="other-picker-qty"
                data-testid="other-picker-qty"
                inputMode="decimal"
                value={qty}
                disabled={!picked}
                aria-invalid={qtyBad ? true : undefined}
                onChange={(e) => setQty(e.target.value)}
                className={`${C.input} rounded-r-none text-right tabular-nums disabled:cursor-not-allowed disabled:bg-bg-subtle ${qtyBad ? C.inErr : C.inOk}`}
              />
              <span className="flex h-[34px] items-center rounded-r-sm border border-l-0 border-border bg-bg-subtle px-2 text-[11.5px] font-bold text-text-muted">{picked ? unitSymbol(picked.unit) : t("qtyHint")}</span>
            </div>
          </div>
          <button type="button" disabled={busy} onClick={onClose} className={C.btnS}>{t("cancel")}</button>
          <button type="button" data-testid="other-picker-add" disabled={!canAdd} onClick={() => picked && qtyValue !== null && onAdd(picked, qtyValue, pricing && typed.cents !== null && typed.cents !== (pickedPrice ? Math.round(Number(pickedPrice.price) * 100) : -1) ? centsToFixed(typed.cents) : undefined)} className={C.btnP}>
            {busy ? <><Spinner tone="onPrimary" />{t("adding")}</> : t("add")}
          </button>
        </>
      }
    >
      <FailBox message={error ?? loadError} />
      <div className="relative">
      <SearchIcon />
      <input
        data-testid="other-picker-search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label={t("searchLabel")}
        placeholder={t("searchLabel")}
        className="h-8 w-full rounded-full border border-border bg-bg-white pl-[30px] pr-3 text-[13px] text-text-body outline-none placeholder:text-text-muted focus:border-primary"
      />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {chips.map((c) => (
          <button key={c.key} type="button" aria-pressed={chip === c.key} onClick={() => setChip(c.key)} className={`${C.chip} ${chip === c.key ? C.chipOn : C.chipOff}`}>
            {c.label}<span className="text-[11px] opacity-80">{c.count}</span>
          </button>
        ))}
      </div>
      <div role="listbox" aria-label={t("listLabel")} data-testid="other-picker-list" className="mt-3 overflow-hidden rounded-sm border border-border">
        {items === null && !loadError ? (
          <div className="flex justify-center px-4 py-8"><Spinner /></div>
        ) : shown.length === 0 && items !== null ? (
          <div className="px-4 py-8 text-center text-[13px] text-text-muted">{t("noResults", { q: q.trim() })}</div>
        ) : (
          shown.map((i) => {
            const added = takenCodes.has(i.code);
            const on = picked?.code === i.code;
            return (
              <button
                key={i.code}
                type="button"
                role="option"
                data-testid="other-picker-option"
                data-code={i.code}
                aria-selected={on}
                aria-disabled={added || undefined}
                onClick={() => {
                  if (added) return;
                  setPicked(i);
                  // Staff: prefill the item's Inventory price (blank when it has none, Q-D49).
                  setPriceText(prices[i.code]?.price ?? "");
                }}
                className={`flex w-full items-center gap-3 border-b border-border px-3 py-2 text-left last:border-b-0 ${on ? "bg-primary-softer shadow-[inset_3px_0_0_var(--color-primary)]" : added ? "cursor-not-allowed bg-bg-subtle" : "hover:bg-bg-hover"}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-[11.5px] text-text-muted">{i.code}</span>
                  <span className={`block truncate text-[13px] font-bold ${added ? "text-text-muted" : "text-text-heading"}`}>{i.name}</span>
                </span>
                {added ? <span className={`${TAG} shrink-0`}>{t("inOther")}</span> : null}
                <span className="w-[42px] shrink-0 text-right text-xs text-text-muted">{unitSymbol(i.unit)}</span>
              </button>
            );
          })
        )}
      </div>
    </DrawerFrame>
  );
}

/** Add custom item (row null) or edit one: an Inventory row edits its quantity only (Code and Unit read-only). */
export function ItemDrawer({ row, busy, error, pricing, priceLine, conflict, onClose, onSubmit }: {
  row: EnrichedExtraItem | null;
  busy: boolean;
  error: string | null;
  /** Quotation page, staff only: show the Unit price field. */
  pricing?: PricingCtx;
  /** Edit on the quotation page: the row's stored line (price, band and the per-unit label of the suffix). */
  priceLine?: { unitPrice: string | null; band: PriceBand; unitLabel: string } | null;
  /** D2: the row was removed on the Summary. The box (with Refresh) replaces the error and Save is off. */
  conflict?: { message: string; refreshLabel: string; onRefresh: () => void } | null;
  onClose: () => void;
  onSubmit: (values: { name?: string; quantity: number; unit?: string; unitPrice?: string }) => void;
}) {
  const t = useTranslations("otherItems");
  const inv = row?.kind === "INVENTORY" ? row : null;
  const [name, setName] = useState(row?.kind === "FREE" ? row.name : "");
  const [quantity, setQuantity] = useState(row ? String(row.quantity) : "");
  const [unit, setUnit] = useState(row?.kind === "FREE" ? row.unit : "");
  const [touched, setTouched] = useState(false);
  const [priceText, setPriceText] = useState(priceLine?.unitPrice ?? "");
  const typed = checkTypedPrice(priceText, pricing ? (priceLine?.band ?? null) : null);
  const errs = customErrors({ name, quantity, unit });
  const valid = (inv ? !errs.quantity : customValid({ name, quantity, unit })) && !typed.error && !conflict;
  const show = (bad: boolean) => touched && bad;
  const title = row ? t("drawerEdit") : t("drawerAddCustom");

  function submit() {
    if (!valid || busy) return;
    const q = parseQuantity(quantity)!;
    // The price goes only when typed and changed (blank = leave as is, or add with no price).
    const current = priceLine?.unitPrice ? Math.round(Number(priceLine.unitPrice.replace(/,/g, "")) * 100) : null;
    const unitPrice = pricing && typed.cents !== null && typed.cents !== current ? centsToFixed(typed.cents) : undefined;
    const base = inv ? { quantity: q } : { name: name.trim(), quantity: q, unit };
    onSubmit(unitPrice ? { ...base, unitPrice } : base);
  }

  return (
    <DrawerFrame
      titleId="other-item-title"
      title={title}
      sub={inv ? inv.itemName : row ? t("customSub") : undefined}
      onClose={onClose}
      foot={
        <>
          <button type="button" disabled={busy} onClick={onClose} className={C.btnS}>{t("cancel")}</button>
          <button type="button" data-testid="other-item-save" disabled={busy || !valid} onClick={submit} className={C.btnP}>
            {busy ? <><Spinner tone="onPrimary" />{row ? t("saving") : t("adding")}</> : row ? t("save") : t("add")}
          </button>
        </>
      }
    >
      <FailBox message={conflict ? conflict.message : error} action={conflict ? <button type="button" data-testid="other-conflict-refresh" onClick={conflict.onRefresh} className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-sm border border-border bg-bg-white px-3 text-xs font-bold text-text-body hover:bg-primary-softer">{conflict.refreshLabel}</button> : undefined} />
      {inv ? (
        <div className="mb-4 grid grid-cols-2 gap-x-6 rounded-sm border border-border bg-bg-subtle px-4 py-3">
          <div className="flex flex-col gap-px"><span className="text-[10.5px] font-extrabold uppercase tracking-wide text-text-muted">{t("colCode")}</span><span className="font-mono text-xs font-bold text-text-heading">{inv.code}</span></div>
          <div className="flex flex-col gap-px"><span className="text-[10.5px] font-extrabold uppercase tracking-wide text-text-muted">{t("unit")}</span><span className="text-[13px] font-bold text-text-heading">{MEASUREMENT_UNITS.find((u) => u.value === inv.itemUnit)?.label ?? inv.itemUnit}</span></div>
        </div>
      ) : (
        <div className="mb-4 flex flex-col gap-1.5">
          <label htmlFor="other-name" className={C.label}>{t("name")}</label>
          <input id="other-name" data-testid="other-name" value={name} autoFocus aria-invalid={show(errs.name) ? true : undefined} onChange={(e) => { setTouched(true); setName(e.target.value); }} className={`${C.input} ${show(errs.name) ? C.inErr : C.inOk}`} />
          {show(errs.name) ? <p className={C.err}>{t("errName")}</p> : null}
        </div>
      )}
      <div className={inv ? "" : "grid grid-cols-2 gap-3"}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="other-qty" className={C.label}>{t("quantity")}</label>
          <div className={inv ? "flex w-[180px]" : "flex"}>
            <input id="other-qty" data-testid="other-qty" inputMode="decimal" value={quantity} autoFocus={!!inv} aria-invalid={show(errs.quantity) ? true : undefined} onChange={(e) => { setTouched(true); setQuantity(e.target.value); }} className={`${C.input} text-right tabular-nums ${inv ? "rounded-r-none" : ""} ${show(errs.quantity) ? C.inErr : C.inOk}`} />
            {inv ? <span className="flex h-[34px] items-center rounded-r-sm border border-l-0 border-border bg-bg-subtle px-2 text-[11.5px] font-bold text-text-muted">{formatUnit(inv.itemUnit, 2)}</span> : null}
          </div>
          {show(errs.quantity) ? <p className={C.err}>{t("errQty")}</p> : null}
        </div>
        {inv ? null : (
          <div className="flex flex-col gap-1.5">
            <span className={C.label}>{t("unit")}</span>
            <div data-testid="other-unit">
              <SelectField value={unit} onChange={(e) => { setTouched(true); setUnit(e.target.value); }} placeholder={t("selectUnit")}>
                {MEASUREMENT_UNITS.map((u) => (<option key={u.value} value={u.value}>{u.label}</option>))}
              </SelectField>
            </div>
            {show(errs.unit) ? <p className={C.err}>{t("errUnit")}</p> : null}
          </div>
        )}
      </div>
      {pricing ? (
        <div className={`mt-4 ${inv ? "w-[240px]" : ""}`}>
          <PriceField
            id="other-item-price"
            value={priceText}
            onChange={setPriceText}
            suffix={`${pricing.currency}${priceLine ? `/${priceLine.unitLabel}` : unit ? `/${unitSymbol(unit)}` : ""}`}
            band={priceLine?.band ?? null}
            hasBand={!!priceLine && priceLine.band.minPrice !== null}
            error={typed.error}
            blankTip={!row}
          />
        </div>
      ) : null}
    </DrawerFrame>
  );
}
