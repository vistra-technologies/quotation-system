"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { SelectField } from "@/components/select-field";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";
import { createExternalCompany, type CreateExternalCompanyState } from "../actions";
import {
  BTN_P,
  DetailInputRows,
  ErrorBox,
  Row,
  Section,
  SPIN,
  TextInput,
} from "../_company-ui";
import { isEmailInvalid, toDetailValues, type DetailValues } from "../_company-fields";

interface CreateExternalCompanyFormProps {
  orgSlug: string;
  backHref: string;
}

const initialState: CreateExternalCompanyState = { error: null };

/**
 * Client Component form for creating a new external company.
 *
 * Uses useActionState (React 19) so the server action can return a user-readable
 * error rather than crashing to an error boundary.
 *
 * Stage 11 Batch 8: restyled to Sage Ease tokens. No logic changes.
 * Stage 13 Batch 2: added country + defaultCurrency fields (both required).
 * Stage 42b B1 (mockup M3 option A, Q-D90): two sections, Company (name required) and Contact and Billing (8
 * optional details); email checked on leaving the field, then live; Create disabled while the email is invalid;
 * a spinner in the button instead of the full screen overlay. After Create the action redirects to the list.
 */
export function CreateExternalCompanyForm({ orgSlug, backHref }: CreateExternalCompanyFormProps) {
  const t = useTranslations("externalCompanies");
  const [state, formAction, isPending] = useActionState(createExternalCompany, initialState);
  const [details, setDetails] = useState<DetailValues>(toDetailValues({}));
  const [name, setName] = useState("");
  const invalid = isEmailInvalid(details.email);

  return (
    <div>
      <Link
        href={backHref}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-text-muted hover:text-text-heading"
      >
        {t("backToList")}
      </Link>

      <h1 className="mb-5 mt-2 text-2xl font-extrabold tracking-tight text-text-heading">
        {t("createPageTitle")}
      </h1>

      {state.error ? (
        <div className="mb-5">
          <ErrorBox message={state.error} />
        </div>
      ) : null}

      <form action={formAction} className="flex flex-col gap-5">
        <input type="hidden" name="orgSlug" value={orgSlug} />

        <Section id="company" title={t("sectionCompany")}>
          <Row fieldKey="name" label={t("fieldName")} editing>
            <TextInput id="name" name="name" value={name} onChange={setName} disabled={isPending} required autoFocus />
          </Row>
          <Row fieldKey="type" label={t("fieldType")} editing>
            <div className="w-full max-w-[280px]">
              <SelectField id="f-type" name="type" required disabled={isPending}>
                <option value="DISTRIBUTOR">{t("typeDistributor")}</option>
                <option value="ARCHITECTURAL_FIRM">{t("typeArchitecturalFirm")}</option>
              </SelectField>
            </div>
          </Row>
          <Row fieldKey="country" label={t("fieldCountry")} editing>
            <div className="w-full max-w-[280px]">
              <SelectField id="f-country" name="country" required disabled={isPending}>
                <option value="INDIA">{t("countryIndia")}</option>
                <option value="UAE">{t("countryUAE")}</option>
              </SelectField>
            </div>
          </Row>
          <Row fieldKey="defaultCurrency" label={t("fieldDefaultCurrency")} editing last>
            <div className="w-full max-w-[280px]">
              <SelectField id="f-defaultCurrency" name="defaultCurrency" required disabled={isPending}>
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`currency${c}`)}
                  </option>
                ))}
              </SelectField>
            </div>
          </Row>
        </Section>

        <Section id="details" title={t("sectionDetails")}>
          <DetailInputRows
            values={details}
            onChange={(k, v) => setDetails({ ...details, [k]: v })}
            disabled={isPending}
          />
        </Section>

        <div className="flex justify-end">
          <button type="submit" disabled={isPending || invalid} className={BTN_P}>
            {isPending ? (
              <>
                {SPIN}
                {t("creating")}
              </>
            ) : (
              t("submitCreate")
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
