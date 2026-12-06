"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { C } from "./_styles";

/**
 * The page header's More menu (M1 option B, Q-D88): Export inventory and Import from file. Panel and item classes are
 * the Admin flyout panel of `app/[orgSlug]/sidebar.tsx` as drawn in the mockup kit. Escape and an outside press
 * close it and focus returns to the button; arrow keys move between the items.
 */

const DOTS = (
  <svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2.2" className="h-4 w-4" aria-hidden="true">
    <circle cx="5" cy="12" r="1.3" />
    <circle cx="12" cy="12" r="1.3" />
    <circle cx="19" cy="12" r="1.3" />
  </svg>
);
const DOWN = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
    <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
  </svg>
);
const UP = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
    <path d="M12 15V3M7 8l5-5 5 5M5 21h14" />
  </svg>
);

const MENU_PANEL =
  "absolute right-0 top-full z-30 mt-1.5 min-w-[200px] rounded-md border border-border bg-bg-white py-1.5 shadow-[0_16px_34px_-12px_rgba(27,40,30,.28)]";
const MENU_ITEM =
  "flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] font-semibold text-text-body hover:bg-primary-softer hover:text-text-heading focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary";

export function MoreMenu({
  onExport,
  onImport,
  exporting,
  buttonRef,
}: {
  onExport: () => void;
  onImport: () => void;
  exporting: boolean;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations("inventory");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    function onDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }
    if (!open) return;
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(at + 1) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(at - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  function pick(action: () => void) {
    setOpen(false);
    action();
  }

  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={t("moreActions")}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={exporting}
        onClick={() => setOpen((o) => !o)}
        className={`${C.btnS} w-[34px] !px-0 ${open ? "bg-bg-hover" : ""}`}
      >
        {exporting ? (
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary-soft border-t-primary" role="status" aria-label={t("exporting")} />
        ) : (
          DOTS
        )}
      </button>
      {open ? (
        <div ref={panelRef} role="menu" aria-label={t("moreActions")} className={MENU_PANEL}>
          <button type="button" role="menuitem" onClick={() => pick(onExport)} className={MENU_ITEM}>
            {DOWN}
            {t("menuExport")}
          </button>
          <button type="button" role="menuitem" onClick={() => pick(onImport)} className={MENU_ITEM}>
            {UP}
            {t("menuImport")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
