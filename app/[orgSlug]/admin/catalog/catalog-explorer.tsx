"use client";

import { useState } from "react";
import type { FieldEntry } from "@/lib/types/field-entry";
import type { FieldOptionsConfig } from "@/lib/types/field-options-config";
import { choiceFields, emptyGroups, isChain, lastMatchKey, missingCount, neverShownKeys, offenderKeys, sync, withCombinationIssues } from "./catalog-model";
import { inventoryCombinationIssues, inventoryLinkIssues, type MatchRowItem } from "@/lib/inventory-link";
import { SegmentTabs } from "./segment-tabs";
import { CatalogTree } from "./catalog-tree";
import { AttributeEditorModal } from "./attribute-editor-modal";
import { Toast, useToast } from "@/components/toast";

export interface CatalogComponentType {
  id: string;
  code: string;
  name: string;
  fieldsSchema: FieldEntry[];
  fieldOptionsConfig: FieldOptionsConfig;
  /** Stage 35 B8: the org's ACTIVE inventory item codes of this type (the Catalog editor flags unsaved values against it). */
  inventoryLinkCodes: string[];
  /** Stage 37 Q1: linked fields that are Matches row keys; the per-code check skips them. */
  inventoryMatchLinkedKeys: string[];
  /** Stage 42a B3: "From Inventory" picks per linked field (active items, no parent filter). */
  inventoryPicks: Record<string, string[]>;
  /** Stage 42a B3: the distinct Matches rows, to recompute missing combinations on the client. */
  inventoryMatchRows: MatchRowItem[];
  /** Stage 42a B3: the active formula set's exactKeys for this type (null = none). */
  inventoryExactKeys: string[][] | null;
}

interface CatalogExplorerProps {
  orgSlug: string;
  componentTypes: CatalogComponentType[];
  /** MANAGE_PRICING: shows "Add to inventory" (the inventory route enforces it server-side too). */
  canAddInventory: boolean;
}

/**
 * Top-level Catalog page orchestrator — Stage 27.
 *
 * Owns the last-*saved* config per segment (`configsByType`, the direct equivalent of the
 * mockup's `DATA` object — only ever updated after a successful PUT), which segment is active,
 * the search query, and which attribute's editor modal is open. Fetches nothing itself — every
 * ComponentType's `fieldsSchema` + `fieldOptionsConfig` already arrived via `page.tsx` props.
 */
export function CatalogExplorer({ orgSlug, componentTypes, canAddInventory }: CatalogExplorerProps) {
  const [configsByType, setConfigsByType] = useState<Record<string, FieldOptionsConfig>>(() => {
    const init: Record<string, FieldOptionsConfig> = {};
    for (const ct of componentTypes) {
      init[ct.id] = sync(ct.fieldsSchema, ct.fieldOptionsConfig);
    }
    return init;
  });
  // Stage 35 B8: the active same-type codes per type (grows as items are quick-added). The missing map is derived
  // from them with lib/inventory-link.ts, the server's own rule, so tree, pill and editor always agree.
  const [linkedByType, setLinkedByType] = useState<Record<string, Set<string>>>(() =>
    Object.fromEntries(componentTypes.map((ct) => [ct.id, new Set(ct.inventoryLinkCodes)])),
  );
  // Stage 42a B3 (G8): the Matches rows per type; a combination quick-add appends its row, so the warning clears.
  const [matchRowsByType, setMatchRowsByType] = useState<Record<string, MatchRowItem[]>>(() =>
    Object.fromEntries(componentTypes.map((ct) => [ct.id, ct.inventoryMatchRows])),
  );
  // The last offender the pill opened, per type: the next click steps from it, a new type (or a changed offender set) starts at the first.
  const [lastOffender, setLastOffender] = useState<Record<string, string>>({});
  const [activeTypeId, setActiveTypeId] = useState(componentTypes[0]?.id ?? "");
  const [searchQuery, setSearchQuery] = useState("");
  const [openAttr, setOpenAttr] = useState<{ typeId: string; fieldKey: string } | null>(null);
  const toast = useToast();

  const active = componentTypes.find((ct) => ct.id === activeTypeId);

  function handleSaved(typeId: string, newConfig: FieldOptionsConfig, savedLabel: string) {
    setConfigsByType((prev) => ({ ...prev, [typeId]: newConfig }));
    toast.show(`${savedLabel} saved`);
  }

  function handleInventoryAdded(typeId: string, code: string) {
    setLinkedByType((prev) => ({ ...prev, [typeId]: new Set(prev[typeId]).add(code) }));
  }

  function handleComboAdded(typeId: string, rows: Record<string, string>) {
    setMatchRowsByType((prev) => ({ ...prev, [typeId]: [...(prev[typeId] ?? []), { active: true, rows }] }));
  }

  if (!active) return null;

  const activeFields = choiceFields(active.fieldsSchema);
  const activeConfig = configsByType[active.id] ?? {};
  const chainCount = activeFields.filter((f) => isChain(activeFields, f)).length;
  const warnCount = activeFields.filter((f) => emptyGroups(activeFields, activeConfig, f).length > 0).length;
  // Stage 35 S35-5: gated fields whose `in` values this org's controller cannot produce (warn-only).
  const neverCount = neverShownKeys(activeFields, activeConfig).size;
  // Stage 35 S35-8: missing inventory values; the pill steps through the offending fields in tree order.
  // Stage 42a B3 (G5): missing combinations count too, merged under the last Matches field.
  const activeCombos = inventoryCombinationIssues(active.fieldsSchema, activeConfig, matchRowsByType[active.id] ?? [], active.inventoryExactKeys ?? undefined);
  const activeIssues = withCombinationIssues(
    inventoryLinkIssues(active.fieldsSchema, activeConfig, (code) => linkedByType[active.id]?.has(code) === true, new Set(active.inventoryMatchLinkedKeys)),
    lastMatchKey(active.fieldsSchema, new Set(active.inventoryMatchLinkedKeys)),
    activeCombos,
  );
  const missingTotal = missingCount(activeIssues);
  const offenders = offenderKeys(activeFields, activeIssues);

  function stepToOffender() {
    if (offenders.length === 0) return;
    const next = offenders[(offenders.indexOf(lastOffender[active!.id]) + 1) % offenders.length];
    setOpenAttr({ typeId: active!.id, fieldKey: next });
    setLastOffender((prev) => ({ ...prev, [active!.id]: next }));
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SegmentTabs
          segments={componentTypes.map((ct) => ({
            typeId: ct.id,
            code: ct.code,
            name: ct.name,
            fieldsSchema: ct.fieldsSchema,
            config: configsByType[ct.id] ?? {},
          }))}
          activeTypeId={activeTypeId}
          searchQuery={searchQuery}
          onSelect={setActiveTypeId}
        />
        <div className="flex-1" />
        <div className="relative w-[300px] max-w-full">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Find an attribute or value…"
            autoComplete="off"
            className="w-full rounded-sm border border-border bg-bg-white py-2.5 pl-3 pr-3 text-[13px] text-text-body focus:border-primary-soft focus:outline-none focus:ring-3 focus:ring-primary-softer"
          />
        </div>
      </div>

      <section aria-label="Catalog dependency tree" className="overflow-hidden rounded-md border border-border bg-bg-card shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border bg-bg-white px-5.5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-extrabold text-text-heading">
              {active.name} <span className="text-text-muted">({active.code})</span>
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <span className="whitespace-nowrap rounded-pill bg-primary-softer px-2.5 py-1 text-[11.5px] font-bold text-primary-dark">
                {chainCount} in dependency chain
              </span>
              <span className="whitespace-nowrap rounded-pill bg-primary-softer px-2.5 py-1 text-[11.5px] font-bold text-primary-dark">
                {activeFields.length - chainCount} independent
              </span>
              {warnCount > 0 && (
                <span className="whitespace-nowrap rounded-pill bg-status-pending-bg px-2.5 py-1 text-[11.5px] font-bold text-status-pending-text">
                  {warnCount} need options
                </span>
              )}
              {missingTotal > 0 && (
                <button
                  type="button"
                  data-testid="not-in-inventory-pill"
                  onClick={stepToOffender}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill border border-[#EBD39E] bg-status-pending-bg px-2.5 py-1 text-[11.5px] font-bold text-status-pending-text hover:border-[#D9B25F]"
                >
                  {missingTotal} not in inventory
                </button>
              )}
              {neverCount > 0 && (
                <span
                  data-testid="never-shown-pill"
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill border border-[#EBD39E] bg-status-pending-bg px-2.5 py-1 text-[11.5px] font-bold text-status-pending-text"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 9v4M12 17h.01" />
                    <path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
                  </svg>
                  {neverCount} never shown
                </span>
              )}
            </div>
          </div>
        </div>
        <CatalogTree
          segmentName={active.name}
          segmentCode={active.code}
          fieldsSchema={active.fieldsSchema}
          config={activeConfig}
          searchQuery={searchQuery}
          issues={activeIssues}
          onOpenAttr={(fieldKey) => setOpenAttr({ typeId: active.id, fieldKey })}
        />
      </section>

      {openAttr && (
        <AttributeEditorModal
          orgSlug={orgSlug}
          typeId={openAttr.typeId}
          fieldsSchema={componentTypes.find((ct) => ct.id === openAttr.typeId)?.fieldsSchema ?? []}
          savedConfig={configsByType[openAttr.typeId] ?? {}}
          typeName={componentTypes.find((ct) => ct.id === openAttr.typeId)?.name ?? ""}
          linkedCodes={linkedByType[openAttr.typeId] ?? new Set<string>()}
          matchLinkedKeys={new Set(componentTypes.find((ct) => ct.id === openAttr.typeId)?.inventoryMatchLinkedKeys ?? [])}
          picks={componentTypes.find((ct) => ct.id === openAttr.typeId)?.inventoryPicks ?? {}}
          matchRows={matchRowsByType[openAttr.typeId] ?? []}
          exactKeys={componentTypes.find((ct) => ct.id === openAttr.typeId)?.inventoryExactKeys ?? null}
          onComboAdded={(rows) => handleComboAdded(openAttr.typeId, rows)}
          canAddInventory={canAddInventory}
          onInventoryAdded={(code) => handleInventoryAdded(openAttr.typeId, code)}
          openFieldKey={openAttr.fieldKey}
          onClose={() => setOpenAttr(null)}
          onSaved={(newConfig, label) => {
            handleSaved(openAttr.typeId, newConfig, label);
            setOpenAttr(null);
          }}
        />
      )}

      <Toast {...toast} />
    </div>
  );
}
