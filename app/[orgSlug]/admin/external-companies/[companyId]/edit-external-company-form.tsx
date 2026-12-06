"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { SelectField } from "@/components/select-field";
import { Toast, useToast } from "@/components/toast";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";
import { updateExternalCompany } from "../actions";
import {
  BTN_P,
  BTN_S,
  DetailInputRows,
  DetailReadRows,
  PENCIL,
  ReadValue,
  Row,
  Section,
  SPIN,
  TextInput,
} from "../_company-ui";
import { DETAIL_KEYS, isEmailInvalid, type DetailKey, type DetailValues } from "../_company-fields";

interface BaseValues {
  name: string;
  type: string;
  country: string;
  defaultCurrency: string;
}

interface EditExternalCompanyFormProps {
  orgSlug: string;
  companyId: string;
  backHref: string;
  initialBase: BaseValues;
  initialDetails: DetailValues;
}

/**
 * External company detail page body (Stage 42b B1, mockup M3 option A, Q-D90).
 *
 * Opens read-only. Two sections, "Company" (name, type, country, default currency) and "Contact and Billing"
 * (the 8 optional details), each with its own Edit, Save and Cancel in place. While one section is being edited
 * the other's Edit is disabled. Save stays on the page in view mode and shows a toast; a failure keeps the
 * section in edit with the message (apiErrorMessage, with the Reference on a 5xx). Each Save sends the base
 * fields and, from the details section only, the 8 details (PATCH: absent = unchanged).
 */
export function EditExternalCompanyForm({
  orgSlug,
  companyId,
  backHref,
  initialBase,
  initialDetails,
}: EditExternalCompanyFormProps) {
  const t = useTranslations("externalCompanies");
  const router = useRouter();
  const toast = useToast();

  const [savedBase, setSavedBase] = useState<BaseValues>(initialBase);
  const [draftBase, setDraftBase] = useState<BaseValues>(initialBase);
  const [savedDetails, setSavedDetails] = useState<DetailValues>(initialDetails);
  const [draftDetails, setDraftDetails] = useState<DetailValues>(initialDetails);
  const [editing, setEditing] = useState<"company" | "details" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typeLabel = (v: string) => (v === "DISTRIBUTOR" ? t("typeDistributor") : t("typeArchitecturalFirm"));
  const countryLabel = (v: string) => (v === "INDIA" ? t("countryIndia") : v === "UAE" ? t("countryUAE") : v);
  const currencyLabel = (v: string) =>
    v === "INR" ? t("currencyINR") : v === "AED" ? t("currencyAED") : v === "USD" ? t("currencyUSD") : v;

  const companyDirty = (Object.keys(savedBase) as (keyof BaseValues)[]).some((k) => draftBase[k] !== savedBase[k]);
  const detailsDirty = DETAIL_KEYS.some((k) => draftDetails[k] !== savedDetails[k]);
  const emailBad = isEmailInvalid(draftDetails.email);

  function startEdit(section: "company" | "details") {
    setDraftBase(savedBase);
    setDraftDetails(savedDetails);
    setError(null);
    setEditing(section);
  }
  function cancel() {
    setDraftBase(savedBase);
    setDraftDetails(savedDetails);
    setError(null);
    setEditing(null);
  }

  async function save(section: "company" | "details") {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const base = section === "company" ? { ...draftBase, name: draftBase.name.trim() } : savedBase;
      const details =
        section === "details"
          ? (Object.fromEntries(DETAIL_KEYS.map((k) => [k, draftDetails[k].trim()])) as Record<DetailKey, string>)
          : undefined;
      const result = await updateExternalCompany({ orgSlug, companyId, base, details });
      if (result.error) {
        setError(result.error);
        return;
      }
      if (section === "company") {
        setSavedBase(base);
        setDraftBase(base);
      } else if (details) {
        setSavedDetails(details);
        setDraftDetails(details);
      }
      setEditing(null);
      toast.show(t("saved"));
      router.refresh();
    } catch {
      setError(t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  function actions(section: "company" | "details", dirty: boolean, invalid: boolean) {
    if (editing === section) {
      return (
        <div className="flex items-center gap-2">
          <button type="button" disabled={saving} onClick={cancel} className={BTN_S}>
            {t("cancel")}
          </button>
          <button
            type="button"
            disabled={saving || !dirty || invalid}
            onClick={() => save(section)}
            className={BTN_P}
          >
            {saving ? (
              <>
                {SPIN}
                {t("saving")}
              </>
            ) : (
              t("save")
            )}
          </button>
        </div>
      );
    }
    return (
      <button type="button" disabled={editing !== null} onClick={() => startEdit(section)} className={BTN_S}>
        {PENCIL}
        {t("edit")}
      </button>
    );
  }

  const companyEditing = editing === "company";

  return (
    <div>
      <Link
        href={backHref}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-text-muted hover:text-text-heading"
      >
        {t("backToList")}
      </Link>

      <h1 className="mb-5 mt-2 text-2xl font-extrabold tracking-tight text-text-heading [overflow-wrap:anywhere]">
        {savedBase.name}
      </h1>

      <div className="flex flex-col gap-5">
        <Section
          id="company"
          title={t("sectionCompany")}
          action={actions("company", companyDirty, draftBase.name.trim() === "")}
          error={companyEditing ? error : null}
        >
          <Row fieldKey="name" label={t("fieldName")} editing={companyEditing}>
            {companyEditing ? (
              <TextInput
                id="name"
                value={draftBase.name}
                onChange={(v) => setDraftBase({ ...draftBase, name: v })}
                disabled={saving}
                required
                autoFocus
              />
            ) : (
              <ReadValue id="company-name" value={savedBase.name} notSet={t("notSet")} />
            )}
          </Row>
          <Row fieldKey="type" label={t("fieldType")} editing={companyEditing}>
            {companyEditing ? (
              <div className="w-full max-w-[280px]">
                <SelectField id="f-type" value={draftBase.type} disabled={saving} onChange={(e) => setDraftBase({ ...draftBase, type: e.target.value })}>
                  <option value="DISTRIBUTOR">{t("typeDistributor")}</option>
                  <option value="ARCHITECTURAL_FIRM">{t("typeArchitecturalFirm")}</option>
                </SelectField>
              </div>
            ) : (
              <ReadValue id="company-type" value={typeLabel(savedBase.type)} notSet={t("notSet")} />
            )}
          </Row>
          <Row fieldKey="country" label={t("fieldCountry")} editing={companyEditing}>
            {companyEditing ? (
              <div className="w-full max-w-[280px]">
                <SelectField id="f-country" value={draftBase.country} disabled={saving} onChange={(e) => setDraftBase({ ...draftBase, country: e.target.value })}>
                  <option value="INDIA">{t("countryIndia")}</option>
                  <option value="UAE">{t("countryUAE")}</option>
                </SelectField>
              </div>
            ) : (
              <ReadValue id="company-country" value={countryLabel(savedBase.country)} notSet={t("notSet")} />
            )}
          </Row>
          <Row fieldKey="defaultCurrency" label={t("fieldDefaultCurrency")} editing={companyEditing} last>
            {companyEditing ? (
              <div className="w-full max-w-[280px]">
                <SelectField id="f-defaultCurrency" value={draftBase.defaultCurrency} disabled={saving} onChange={(e) => setDraftBase({ ...draftBase, defaultCurrency: e.target.value })}>
                  {SUPPORTED_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {currencyLabel(c)}
                    </option>
                  ))}
                </SelectField>
              </div>
            ) : (
              <ReadValue id="company-currency" value={currencyLabel(savedBase.defaultCurrency)} notSet={t("notSet")} />
            )}
          </Row>
        </Section>

        <Section
          id="details"
          title={t("sectionDetails")}
          action={actions("details", detailsDirty, emailBad)}
          error={editing === "details" ? error : null}
        >
          {editing === "details" ? (
            <DetailInputRows
              values={draftDetails}
              onChange={(k, v) => setDraftDetails({ ...draftDetails, [k]: v })}
              disabled={saving}
              autoFocusFirst
            />
          ) : (
            <DetailReadRows values={savedDetails} />
          )}
        </Section>
      </div>
      <Toast {...toast} />
    </div>
  );
}
