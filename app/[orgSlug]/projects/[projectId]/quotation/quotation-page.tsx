"use client";

/**
 * Quotation page, wizard step 5 (Stage 38 Batch 4). The one state holder: `q` is the last quotation the server
 * returned, replaced by the response of every mutation (create, Refresh, Reset all prices, Renew, Save of the
 * money inputs), so the Grand total tile, the section totals, the totals panel and the PDF always agree and the
 * totals never change while a field is being typed (Q-D33). Permissions only hide controls here; every gate is
 * enforced by the API (S38-2, S38-9).
 */
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ContextMenu } from "@/components/context-menu";
import { Toast, useToast } from "@/components/toast";
import { apiErrorMessage } from "@/lib/api-error-message";
import { parseMoneyToCents } from "@/lib/money";
import type { EnrichedExtraItem } from "@/lib/extra-items";
import { MAX_OTHER_ROWS } from "@/lib/extra-items-ui";
import type { CalculationProblemReport } from "@/lib/materials/problems";
import type { ConfigSnapshot } from "@/lib/config-snapshot";
import { renewedValidUntil, validityFrom } from "@/lib/quotation/meta";
import { buildQuotationPdf, type QuotationPdfLabels } from "@/lib/quotation/pdf-model";
import { readSnapshotBody, snapshotPdfArgs, type SnapshotBody } from "@/lib/quotation/snapshot";
import {
  chargesFormOf,
  chargesFormValid,
  chargesPatch,
  discountCapExceeded,
  editedLineCount,
  formatDate,
  formatDateTime,
  formatMoney,
  isEditableLine,
  lineKey,
  percentLabel,
  priceUnit,
  sectionsOf,
  type ChargesForm,
  type Kpis,
  type QuotationDto,
} from "@/lib/quotation/present";
import { ProblemPopup } from "../_problem-popup";
import { redirectToLogin } from "../design/login-redirect";
import { ItemDrawer, PickerDrawer } from "../summary/other-section";
import { HistoryDrawer } from "./_history";
import {
  Banner,
  CreateState,
  QuotationBanners,
  QuotationHeader,
  QuotationKpis,
  QuotationLines,
  QuotationTotals,
  SavedHeader,
  SM_BTN,
  type LineEditCtl,
  type OtherEditCtl,
  type TotalsEdit,
} from "./_parts";

export interface QuotationPageProps {
  orgSlug: string;
  projectId: string;
  isSubdomain: boolean;
  /** Org-prefixed (path mode) or empty (subdomain mode) href base, from orgHref(). */
  base: string;
  orgName: string;
  projectName: string;
  projectNumber: number;
  projectLocation: string | null;
  company: string | null;
  endClient: string | null;
  initial: QuotationDto | null;
  /** The design is submitted and a finished calculation exists: Create is enabled. */
  canCreate: boolean;
  /** `Project.designSubmittedAt` is set (false after a design edit). */
  designSubmitted: boolean;
  kpis: Kpis | null;
  snapshot: ConfigSnapshot | null;
  canApplyDiscount: boolean;
  canExtend: boolean;
  /** An external user: the problem popup says "ask your admin" and has no Go link (Q-D33). */
  external: boolean;
}

/** A saved copy opened read only (Stage 41 Batch 4): the frozen body plus the list columns the banner names. */
interface SavedView {
  revision: number;
  createdAt: string;
  createdByName: string;
  body: SnapshotBody;
}

type Action = "create" | "refresh" | "reset" | "renew" | "save" | "line";
type Dialog = "refresh" | "currency" | "reset" | "renew" | null;
/** The Other add/edit drawer (Stage 41 Batch 2): the Summary side drawer, reused. `row` is the live Project.extraItems row. */
type OtherDrawer = { kind: "picker" } | { kind: "custom" } | { kind: "edit"; key: string; row: EnrichedExtraItem } | null;

const svgIcon = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
const BoxIcon = () => (<svg {...svgIcon} className="h-3.5 w-3.5"><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="m3 8 9 5 9-5M12 13v8" /></svg>);
const TextIcon = () => (<svg {...svgIcon} className="h-3.5 w-3.5"><path d="M4 7V4h16v3M9 20h6M12 4v16" /></svg>);

interface Popup {
  report: CalculationProblemReport;
  title: string;
}

const TAILS: Record<Exclude<Action, "create" | "save" | "line">, string> = { refresh: "/refresh", reset: "/reset-prices", renew: "/renew" };

function formFrom(q: QuotationDto): ChargesForm {
  const base = chargesFormOf(q);
  return {
    extraCharges: base.extraCharges.map((r) => ({ label: r.label, amount: formatMoney(r.amount) || r.amount })),
    discountType: base.discountType,
    discount: base.discountType === "PERCENT" ? percentLabel(base.discount) : formatMoney(base.discount),
    taxPercent: percentLabel(base.taxPercent),
  };
}

export function QuotationPage(props: QuotationPageProps) {
  const t = useTranslations("quotation");
  const to = useTranslations("otherItems");
  const router = useRouter();
  const toast = useToast();
  const [q, setQ] = useState<QuotationDto | null>(props.initial);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [form, setForm] = useState<ChargesForm | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  // Stage 41 Batch 4: the History drawer and the saved copy opened from it.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [saved, setSaved] = useState<SavedView | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  /** The revision whose load is wanted; closing the drawer clears it so a late response never opens the saved view. */
  const wantedRef = useRef<number | null>(null);
  // 38c: the line whose price popover is open, its typed price and the server message of a failed save.
  const [lineEdit, setLineEdit] = useState<{ code: string; draft: string } | null>(null);
  const [lineError, setLineError] = useState<string | null>(null);
  // Stage 41 Batch 2: Other editing. Each add, edit and remove is one request that returns the whole quotation.
  const [otherMode, setOtherMode] = useState<"read" | "edit">("read");
  const [otherMenu, setOtherMenu] = useState<{ x: number; y: number } | null>(null);
  const [otherDrawer, setOtherDrawer] = useState<OtherDrawer>(null);
  const [otherDeleting, setOtherDeleting] = useState<{ key: string; name: string } | null>(null);
  const [otherBusy, setOtherBusy] = useState(false);
  const [otherError, setOtherError] = useState<string | null>(null);
  /** D2: the row was removed on the Summary (409 ROW_REMOVED). */
  const [otherConflict, setOtherConflict] = useState(false);

  const url = (tail: string) => `/api/v1/orgs/${props.orgSlug}/projects/${props.projectId}/quotation${tail}`;
  const designHref = `${props.base}/projects/${props.projectId}/design`;
  const summaryHref = `${props.base}/projects/${props.projectId}/summary`;

  /** One request; returns the quotation on success, null when the outcome was shown (popup, error) or a redirect started. */
  async function send(action: Action, init: { method: string; tail: string; body?: unknown }, failure: string, popupTitle?: string, errorToStrip = false): Promise<QuotationDto | null> {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(url(init.tail), {
        method: init.method,
        ...(init.body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) } : {}),
      });
      if (res.status === 401) {
        redirectToLogin(props.orgSlug, props.isSubdomain);
        return null;
      }
      const body = (await res.json().catch(() => ({}))) as { quotation?: QuotationDto; ok?: boolean; problems?: unknown[]; error?: string };
      if (res.ok && body.quotation) return body.quotation;
      if (res.status === 422 && body.ok === false && Array.isArray(body.problems) && popupTitle) {
        setPopup({ report: body as unknown as CalculationProblemReport, title: popupTitle });
        return null;
      }
      if (res.status === 409 && action === "create") {
        // Someone created it first: show theirs.
        const again = await fetch(url(""));
        const data = (await again.json().catch(() => ({}))) as { quotation?: QuotationDto };
        if (again.ok && data.quotation) return data.quotation;
      }
      const message = apiErrorMessage(body, failure);
      if (action === "save") setSaveError(message);
      else if (action === "line" && !errorToStrip) setLineError(message);
      else setError(message);
      return null;
    } catch {
      const message = failure;
      if (action === "save") setSaveError(message);
      else if (action === "line" && !errorToStrip) setLineError(message);
      else setError(message);
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function create() {
    const next = await send("create", { method: "POST", tail: "" }, t("errCreate"), t("popupCreateTitle"));
    if (!next) return;
    setQ(next);
    toast.show(t("toastCreated", { number: next.number }));
    router.refresh(); // the wizard breadcrumb reads hasQuotation from the project detail
  }

  async function runAction(action: "refresh" | "reset" | "renew") {
    const failure = { refresh: t("errRefresh"), reset: t("errReset"), renew: t("errRenew") }[action];
    const popupTitle = { refresh: t("popupRefreshTitle"), reset: t("popupResetTitle"), renew: undefined }[action];
    setDialog(null);
    const next = await send(action, { method: "POST", tail: TAILS[action] }, failure, popupTitle);
    if (!next) return;
    setQ(next);
    toast.show(
      { refresh: t("toastRefreshed"), reset: t("toastReset"), renew: t("toastRenewed", { validUntil: formatDate(next.validUntil) }) }[action],
    );
  }

  async function saveTotals() {
    if (!q || !form) return;
    const patch = chargesPatch(chargesFormOf(q), form);
    if (!patch) {
      setForm(null);
      return;
    }
    setSaveError(null);
    const next = await send("save", { method: "PATCH", tail: "", body: patch }, t("saveFailed"));
    if (!next) return;
    setQ(next);
    setForm(null);
    toast.show(t("toastSaved"));
  }

  /** One line, one request (Q-D33): set the typed price, or put the line back to its stored default. */
  async function saveLine(code: string, body: { unitPrice: string } | { reset: true }) {
    setLineError(null);
    // The popover shows its own error; a row-icon Reset has no popover open for that line, so its error goes to the page strip (M-2).
    const next = await send("line", { method: "PATCH", tail: "/lines", body: { code, ...body } }, t("lineSaveFailed"), undefined, lineEdit?.code !== code);
    if (!next) return;
    setQ(next);
    setLineEdit(null);
    toast.show("reset" in body ? t("toastLineReset") : t("toastLineSaved"));
  }

  /** One Other write (POST add, PATCH edit, DELETE remove). The quotation on success; null when the outcome was shown. */
  async function otherCall(method: "POST" | "PATCH" | "DELETE", rowKey: string | null, body: unknown, failure: string): Promise<QuotationDto | null> {
    setOtherBusy(true);
    setOtherError(null);
    setOtherConflict(false);
    try {
      const res = await fetch(url(rowKey ? `/other-items/${rowKey}` : "/other-items"), {
        method,
        ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      if (res.status === 401) {
        redirectToLogin(props.orgSlug, props.isSubdomain);
        return null;
      }
      const data = (await res.json().catch(() => ({}))) as { quotation?: QuotationDto; error?: string; code?: string };
      if (res.ok && data.quotation) return data.quotation;
      if (res.status === 409 && data.code === "ROW_REMOVED") {
        setOtherConflict(true);
        return null;
      }
      setOtherError(apiErrorMessage(data, failure));
      return null;
    } catch {
      setOtherError(failure);
      return null;
    } finally {
      setOtherBusy(false);
    }
  }

  function closeOtherDrawer() {
    setOtherDrawer(null);
    setOtherError(null);
    setOtherConflict(false);
  }

  /** Open the edit drawer from the live Project.extraItems row (typed quantity, Inventory unit); a row the Summary removed opens the D2 box at once. */
  async function openOtherEdit(key: string) {
    if (!q) return;
    const line = q.lines.find((l) => l.source === "OTHER" && lineKey(l) === key);
    if (!line) return;
    setOtherError(null);
    setOtherConflict(false);
    setOtherBusy(true);
    let live: EnrichedExtraItem | null | undefined;
    try {
      const res = await fetch(`/api/v1/orgs/${props.orgSlug}/projects/${props.projectId}/extra-items`);
      if (res.status === 401) {
        redirectToLogin(props.orgSlug, props.isSubdomain);
        return;
      }
      if (!res.ok) {
        setError(t("errOtherLoad"));
        return;
      }
      live = ((await res.json()) as { extraItems: EnrichedExtraItem[] }).extraItems.find((r) => r.id === key) ?? null;
    } catch {
      setError(t("errOtherLoad"));
      return;
    } finally {
      setOtherBusy(false);
    }
    const row: EnrichedExtraItem =
      live ??
      (line.code === ""
        ? { id: key, kind: "FREE", name: line.name, quantity: line.sourceQuantity ?? line.quantity, unit: line.unit }
        : { id: key, kind: "INVENTORY", code: line.code, quantity: line.sourceQuantity ?? line.quantity, itemName: line.name, itemUnit: line.unit });
    setOtherConflict(live === null);
    setOtherDrawer({ kind: "edit", key, row });
  }

  async function submitOther(method: "POST" | "PATCH", rowKey: string | null, body: unknown, toastText: string) {
    const next = await otherCall(method, rowKey, body, to("saveFailed"));
    if (!next) return;
    setQ(next);
    closeOtherDrawer();
    toast.show(toastText);
  }

  async function removeOther() {
    if (!otherDeleting) return;
    const next = await otherCall("DELETE", otherDeleting.key, undefined, to("deleteFailed"));
    if (!next) return;
    setQ(next);
    setOtherDeleting(null);
    toast.show(t("toastOtherRemoved"));
  }

  function pdfLabels(): QuotationPdfLabels {
    return {
      title: t("pdfTitle"),
      preparedFor: t("pdfPreparedFor"),
      issued: (date) => t("pdfIssued", { date }),
      validUntil: (date) => t("pdfValidUntil", { date }),
      bandProject: t("pdfBandProject"),
      bandParties: t("pdfBandParties"),
      quotationNo: t("pdfQuotationNo"),
      projectName: t("pdfProjectName"),
      projectNo: t("pdfProjectNo"),
      location: t("pdfLocation"),
      preparedBy: t("pdfPreparedBy"),
      company: t("pdfCompany"),
      endClient: t("pdfEndClient"),
      mainContractor: t("pdfMainContractor"),
      taxNo: t("pdfTaxNo"),
      item: t("pdfItem"),
      qty: t("pdfQty"),
      rate: (currency) => t("pdfRate", { currency }),
      amount: t("pdfAmount"),
      packOf: (size, unit) => t("pdfPackOf", { size, unit }),
      packs: (count) => `${count} ${count === "1" ? t("pdfPack") : t("pdfPacks")}`,
      linesTotal: t("linesTotal"),
      subtotal: t("subtotal"),
      discount: (percent) => (percent ? t("pdfDiscountPercent", { percent }) : t("pdfDiscount")),
      tax: (percent) => t("pdfTax", { percent }),
      total: t("pdfTotal"),
      otherSectionTitle: t("otherSectionTitle"),
      footerPage: (page, total) => t("pdfFooterPage", { page, total }),
    };
  }

  /** The one PDF path: a frozen body in, the file out. Export and the saved view's Download PDF both end here (D9, S41-6). */
  async function pdfFromBody(body: SnapshotBody) {
    const { q: pdfQ, ctx } = snapshotPdfArgs(body);
    const input = buildQuotationPdf(pdfQ, ctx, pdfLabels());
    const { generateQuotationPdf } = await import("@/lib/quotation/pdf");
    await generateQuotationPdf(input);
  }

  /** Export PDF (S41-6): save the copy first (the server builds it, unchanged content returns the latest one), then build the PDF from the RETURNED body. A failed save builds nothing. */
  async function exportPdf() {
    if (!q) return;
    setExporting(true);
    setError(null);
    try {
      const res = await fetch(url("/snapshots"), { method: "POST" });
      if (res.status === 401) {
        redirectToLogin(props.orgSlug, props.isSubdomain);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { snapshot?: { body?: unknown }; error?: string };
      if (!res.ok || !data.snapshot) {
        setError(apiErrorMessage(data, t("errExport")));
        return;
      }
      await pdfFromBody(readSnapshotBody(data.snapshot.body));
    } catch {
      setError(t("errPdf"));
    } finally {
      setExporting(false);
    }
  }

  async function openSaved(revision: number) {
    wantedRef.current = revision;
    setOpening(revision);
    setError(null);
    try {
      const res = await fetch(url(`/snapshots/${revision}`));
      if (res.status === 401) {
        redirectToLogin(props.orgSlug, props.isSubdomain);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { snapshot?: { body?: unknown; createdAt: string; createdByName: string; revision: number }; error?: string };
      if (wantedRef.current !== revision) return; // the drawer was closed meanwhile: drop the result
      if (!res.ok || !data.snapshot) {
        setError(apiErrorMessage(data, t("errSavedVersion")));
        setHistoryOpen(false);
        return;
      }
      setSaved({ revision: data.snapshot.revision, createdAt: data.snapshot.createdAt, createdByName: data.snapshot.createdByName, body: readSnapshotBody(data.snapshot.body) });
      setHistoryOpen(false);
    } catch {
      if (wantedRef.current === revision) {
        setError(t("errSavedVersion"));
        setHistoryOpen(false);
      }
    } finally {
      if (wantedRef.current === revision) wantedRef.current = null;
      setOpening(null);
    }
  }

  /** Download PDF of a saved copy: rebuilt from the frozen data with the current PDF code (D9); nothing is saved. */
  async function downloadSaved() {
    if (!saved) return;
    setExporting(true);
    setError(null);
    try {
      await pdfFromBody(saved.body);
    } catch {
      setError(t("errPdf"));
    } finally {
      setExporting(false);
    }
  }

  const canReset = !!q && (props.canApplyDiscount || !q.anyLineEdited);
  const refreshDisabled = !!q && q.designChanged && !props.designSubmitted;
  const openRefresh = () => setDialog(q?.currencyDiffers ? "currency" : "refresh");

  // The totals form (read-only first: no form until Edit).
  let totalsEdit: TotalsEdit | null = null;
  if (q && form) {
    const linesTotalCents = parseMoneyToCents(q.totals.linesTotal) ?? 0;
    totalsEdit = {
      form,
      setForm,
      saving: busy === "save",
      error: saveError,
      cap: discountCapExceeded(linesTotalCents, form, q.totals.incomplete),
      valid: chargesFormValid(form),
      changed: chargesPatch(chargesFormOf(q), form) !== null,
      onSave: () => void saveTotals(),
      onCancel: () => {
        setForm(null);
        setSaveError(null);
      },
    };
  }

  // Staff only: an external payload carries no range, so its lines are never editable (Q-D14, S38-9).
  const lineCtl: LineEditCtl | null =
    q && props.canApplyDiscount && !props.external
      ? {
          code: lineEdit?.code ?? null,
          draft: lineEdit?.draft ?? "",
          error: lineError,
          saving: busy === "line",
          busy: busy !== null,
          onOpen: (code) => {
            const line = q.lines.find((l) => lineKey(l) === code);
            if (!line || !isEditableLine(line)) return;
            setLineError(null);
            setLineEdit({ code, draft: formatMoney(line.unitPrice) });
          },
          onDraft: (draft) => {
            setLineError(null);
            setLineEdit((cur) => (cur ? { ...cur, draft } : cur));
          },
          onCancel: () => {
            setLineEdit(null);
            setLineError(null);
          },
          onSave: () => {
            if (lineEdit) void saveLine(lineEdit.code, { unitPrice: lineEdit.draft.replace(/,/g, "").trim() });
          },
          onReset: (code) => void saveLine(code, { reset: true }),
        }
      : null;

  // Other editing: every QUOTE holder (the page itself needs QUOTE) on a Draft or expired quotation; an ORDERED one is read only (D5).
  const otherLines = q ? q.lines.filter((l) => l.source === "OTHER") : [];
  const otherCtl: OtherEditCtl | null =
    q && q.status !== "ORDERED"
      ? {
          mode: otherMode,
          busy: otherBusy || busy !== null,
          full: otherLines.length >= MAX_OTHER_ROWS,
          onMode: (mode) => {
            setOtherMode(mode);
            setLineEdit(null);
            setLineError(null);
          },
          onAddMenu: (anchor) => {
            setOtherError(null);
            setOtherMenu(anchor);
          },
          onEditRow: (key) => void openOtherEdit(key),
          onDeleteRow: (key) => {
            setOtherError(null);
            setOtherConflict(false);
            setOtherDeleting({ key, name: otherLines.find((l) => lineKey(l) === key)?.name ?? "" });
          },
        }
      : null;
  // Staff with APPLY_DISCOUNT get the Unit price field in the drawer; a QUOTE-only user gets the live drawer (D6).
  const otherPricing = q && props.canApplyDiscount && !props.external ? { currency: q.currency } : undefined;
  const otherMenuItems = [
    { label: to("menuInventory"), icon: <BoxIcon />, onClick: () => { setOtherMenu(null); setOtherDrawer({ kind: "picker" }); } },
    { label: to("menuCustom"), icon: <TextIcon />, onClick: () => { setOtherMenu(null); setOtherDrawer({ kind: "custom" }); } },
  ];
  const editLine = otherDrawer?.kind === "edit" ? q?.lines.find((l) => l.source === "OTHER" && lineKey(l) === otherDrawer.key) : undefined;

  const edited = q ? editedLineCount(q.lines) : 0;
  const now = new Date();

  let content: React.ReactNode;
  if (saved) {
    // M1 option B: header, info banner with Back, the Glass and Doors tiles, lines and totals, all from the frozen body (no live data).
    const frozen = saved.body.quotation;
    content = (
      <>
        <SavedHeader body={saved.body} revision={saved.revision} exporting={exporting} onDownload={() => void downloadSaved()} />
        <div className="mt-4 flex flex-col gap-2">
          <Banner
            tone="info"
            testId="quotation-saved-banner"
            actions={<button type="button" data-testid="quotation-saved-back" onClick={() => setSaved(null)} className={SM_BTN}>{t("savedBack")}</button>}
          >
            {t.rich("savedBanner", { at: formatDateTime(saved.createdAt), by: saved.createdByName, b: (chunks) => <b>{chunks}</b> })}
          </Banner>
        </div>
        <QuotationKpis q={frozen} kpis={saved.body.kpis} sectionCount={sectionsOf(frozen.lines, snapshotPdfArgs(saved.body).ctx.snapshot, t("otherSectionTitle")).length} />
        <QuotationLines q={frozen} snapshot={snapshotPdfArgs(saved.body).ctx.snapshot} />
        <QuotationTotals q={frozen} canEdit={false} edit={null} onEdit={() => undefined} />
      </>
    );
  } else if (!q) {
    content = <CreateState canCreate={props.canCreate} creating={busy === "create"} designHref={designHref} onCreate={() => void create()} />;
  } else {
    content = (
      <>
        <QuotationHeader
          q={q}
          projectName={props.projectName}
          projectNumber={props.projectNumber}
          company={props.company}
          endClient={props.endClient}
          preparedBy={q.createdByName}
          canReset={canReset}
          canRenew={props.canExtend}
          refreshDisabled={refreshDisabled}
          busy={busy !== null}
          exporting={exporting}
          pdfDisabled={q.totals.incomplete}
          pdfDisabledTitle={q.totals.incomplete ? t("pdfDisabledTooltip") : undefined}
          onRefresh={openRefresh}
          onReset={() => setDialog("reset")}
          onRenew={() => setDialog("renew")}
          onExport={() => void exportPdf()}
          onHistory={() => setHistoryOpen(true)}
        />
        <QuotationBanners
          q={q}
          designNeedsSubmit={refreshDisabled}
          refreshDisabled={refreshDisabled}
          designHref={designHref}
          canReset={canReset}
          canRenew={props.canExtend}
          busy={busy !== null}
          onRefresh={openRefresh}
          onReset={() => setDialog("reset")}
          onRenew={() => setDialog("renew")}
          onRefreshCurrency={() => setDialog("currency")}
        />
        <QuotationKpis q={q} kpis={props.kpis} sectionCount={sectionsOf(q.lines, props.snapshot, t("otherSectionTitle")).length} />
        <QuotationLines q={q} snapshot={props.snapshot} edit={lineCtl} other={otherCtl} />
        <QuotationTotals q={q} canEdit={props.canApplyDiscount} edit={totalsEdit} onEdit={() => { setSaveError(null); setForm(formFrom(q)); }} />
      </>
    );
  }

  const validUntilText = q ? formatDate(q.validUntil) : "";
  const warnBlock = q && dialog === "currency" ? (
    <div className="mb-3 flex items-start gap-2 rounded-sm border border-status-pending-border bg-status-pending-bg px-3.5 py-2.5 text-sm font-semibold text-status-pending-text">
      <span>
        {edited > 0
          ? t("currencyWarnSome", { from: q.currency, to: q.projectCurrency, count: edited })
          : t("currencyWarnNone", { from: q.currency, to: q.projectCurrency })}
      </span>
    </div>
  ) : null;

  return (
    <div className="py-8">
      <div className="mb-6 rounded-md border border-border bg-bg-card p-5 shadow-card">
        {error ? (
          <div role="alert" data-testid="quotation-error" className="mb-4 rounded-sm border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-[13px] font-semibold text-[var(--color-status-failed-text)]">
            {error}
          </div>
        ) : null}
        {content}
      </div>

      <div className="flex items-center justify-start">
        <Link
          href={summaryHref}
          className="inline-flex items-center rounded-sm border border-border bg-bg-white px-5 py-2.5 text-sm font-bold text-text-body hover:bg-primary-softer hover:text-text-heading"
        >
          ← Back
        </Link>
      </div>

      {q ? (
        <>
          <ConfirmDialog
            isOpen={dialog === "refresh"}
            title={t("refreshTitle")}
            message={t("refreshBody", { validUntil: validUntilText })}
            confirmLabel={t("actionRefresh")}
            confirmVariant="primary"
            pendingAction={busy === "refresh" ? "confirm" : null}
            onConfirm={() => void runAction("refresh")}
            onCancel={() => setDialog(null)}
          />
          <ConfirmDialog
            isOpen={dialog === "currency"}
            title={t("currencyTitle", { currency: q.projectCurrency })}
            message={
              <>
                {warnBlock}
                {t("currencyBody", { currency: q.projectCurrency })}
                {q.discountType === "FIXED" && parseMoneyToCents(q.discount) ? ` ${t("currencyFixedDiscount", { amount: formatMoney(q.discount), currency: q.currency })}` : ""}
                {` ${t("currencyValidUntil", { validUntil: validUntilText })}`}
              </>
            }
            confirmLabel={t("refreshIn", { currency: q.projectCurrency })}
            confirmVariant="primary"
            pendingAction={busy === "refresh" ? "confirm" : null}
            onConfirm={() => void runAction("refresh")}
            onCancel={() => setDialog(null)}
          />
          <ConfirmDialog
            isOpen={dialog === "reset"}
            title={t("resetTitle")}
            message={t("resetBody", { currency: q.currency, count: edited, validUntil: formatDate(validityFrom(now)) })}
            confirmLabel={t("actionResetPrices")}
            confirmVariant="primary"
            pendingAction={busy === "reset" ? "confirm" : null}
            onConfirm={() => void runAction("reset")}
            onCancel={() => setDialog(null)}
          />
          <ConfirmDialog
            isOpen={dialog === "renew"}
            title={t("renewTitle")}
            message={t("renewBody", { validUntil: formatDate(renewedValidUntil(new Date(q.validUntil), now)) })}
            confirmLabel={t("actionRenew")}
            confirmVariant="primary"
            pendingAction={busy === "renew" ? "confirm" : null}
            onConfirm={() => void runAction("renew")}
            onCancel={() => setDialog(null)}
          />
        </>
      ) : null}

      {q && historyOpen && !saved ? (
        <HistoryDrawer
          orgSlug={props.orgSlug}
          projectId={props.projectId}
          number={q.number}
          opening={opening}
          onClose={() => {
            wantedRef.current = null;
            setHistoryOpen(false);
          }}
          onOpen={(rev) => void openSaved(rev)}
          onUnauthorized={() => redirectToLogin(props.orgSlug, props.isSubdomain)}
        />
      ) : null}

      {q && otherMenu ? <ContextMenu anchorX={otherMenu.x} anchorY={otherMenu.y} items={otherMenuItems} onClose={() => setOtherMenu(null)} /> : null}
      {q && otherDrawer?.kind === "picker" ? (
        <PickerDrawer
          orgSlug={props.orgSlug}
          projectId={props.projectId}
          takenCodes={new Set(otherLines.filter((l) => l.code !== "").map((l) => l.code))}
          busy={otherBusy}
          error={otherError}
          pricing={otherPricing}
          onClose={closeOtherDrawer}
          onAdd={(item, quantity, unitPrice) => void submitOther("POST", null, { kind: "INVENTORY", code: item.code, quantity, ...(unitPrice ? { unitPrice } : {}) }, t("toastOtherAdded"))}
        />
      ) : null}
      {q && (otherDrawer?.kind === "custom" || otherDrawer?.kind === "edit") ? (
        <ItemDrawer
          key={otherDrawer.kind === "edit" ? otherDrawer.key : "new"}
          row={otherDrawer.kind === "edit" ? otherDrawer.row : null}
          busy={otherBusy}
          error={otherError}
          pricing={otherPricing}
          priceLine={
            otherDrawer.kind === "edit" && editLine
              ? { unitPrice: editLine.unitPrice, band: { minPrice: editLine.minPrice ?? null, defaultPrice: editLine.defaultPrice ?? null, allowAbove: editLine.allowAbove ?? null }, unitLabel: priceUnit(editLine) }
              : null
          }
          conflict={otherConflict ? { message: to("conflict"), refreshLabel: to("conflictRefresh"), onRefresh: () => { closeOtherDrawer(); openRefresh(); } } : null}
          onClose={closeOtherDrawer}
          onSubmit={(values) =>
            void (otherDrawer.kind === "edit"
              ? submitOther("PATCH", otherDrawer.key, values, t("toastOtherUpdated"))
              : submitOther("POST", null, { kind: "FREE", ...values }, t("toastOtherAdded")))
          }
        />
      ) : null}
      <ConfirmDialog
        isOpen={otherDeleting !== null}
        title={to("deleteTitle")}
        message={otherDeleting ? to.rich("deleteBodyQuotation", { name: otherDeleting.name, b: (chunks) => <b>{chunks}</b> }) : ""}
        errorMessage={otherDeleting ? (otherConflict ? to("conflict") : otherError) : null}
        confirmLabel={to("delete")}
        pendingAction={otherBusy ? "confirm" : null}
        onCancel={() => { setOtherDeleting(null); setOtherError(null); setOtherConflict(false); }}
        onConfirm={() => void removeOther()}
      />

      {popup ? (
        <ProblemPopup
          report={popup.report}
          title={popup.title}
          orgSlug={props.orgSlug}
          projectId={props.projectId}
          isSubdomain={props.isSubdomain}
          external={props.external}
          onClose={() => setPopup(null)}
        />
      ) : null}
      <Toast {...toast} />
    </div>
  );
}
