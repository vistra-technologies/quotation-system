import { NextIntlClientProvider } from "next-intl";
import allMessages from "@/messages/en.json";

/**
 * Inquiries section layout (Server Component).
 *
 * Provides NextIntlClientProvider so Client Components under this layout
 * (e.g. CreateInquiryForm, StartProjectButton) can use useTranslations().
 *
 * Auth is NOT gated here — each page handles its own requireSession() call,
 * because the inquiry list is accessible to any authenticated user without
 * a special permission, mirroring the projects layout pattern.
 *
 * Only the `inquiries`, `common` and `quickEstimate` namespaces are forwarded to the client —
 * the full messages/en.json is never sent wholesale.
 *
 * Stage 12 Batch 7c: reduced page margins to match the list-page mockup
 * (28px top × 32px sides × 48px bottom; max-width 1180px).
 */
export default function InquiriesLayout({ children }: { children: React.ReactNode }) {
  const clientMessages = {
    common: allMessages.common,
    inquiries: allMessages.inquiries,
    // Stage 42b B2: the main-contractor block (components/main-contractor.tsx) on the New and Edit Inquiry forms.
    mainContractor: allMessages.mainContractor,
    // Stage 33 Batch 5: the New Inquiry estimate section and the detail card (and their export preview).
    quickEstimate: allMessages.quickEstimate,
  };

  return (
    <NextIntlClientProvider messages={clientMessages}>
      <div className="mx-auto flex h-full w-full max-w-[1180px] flex-col px-8 pb-4 pt-7 max-[760px]:px-4">
        {children}
      </div>
    </NextIntlClientProvider>
  );
}
