/**
 * The (i) tooltip (the only way helper text is shown, root CLAUDE.md). Same markup as the quotation PDF-disabled (i)
 * in app/[orgSlug]/projects/[projectId]/quotation/_parts.tsx. No `useTranslations`: the caller passes both strings,
 * so it is safe under any layout.
 */
export function InfoTip({ label, text, testId, left = false }: { label: string; text: string; testId?: string; left?: boolean }) {
  return (
    <span
      tabIndex={0}
      data-testid={testId}
      aria-label={label}
      className="group/i relative inline-flex h-6 w-6 shrink-0 cursor-help items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-primary"
    >
      <span aria-hidden="true" className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border-[1.5px] border-text-placeholder text-[10.5px] font-extrabold normal-case tracking-normal text-text-placeholder group-hover/i:border-primary group-hover/i:text-primary">i</span>
      <span role="tooltip" className={`invisible absolute ${left ? "left-0" : "right-0"} top-[calc(100%+8px)] z-10 w-max max-w-[240px] rounded-[6px] bg-text-heading px-2.5 py-[7px] text-[11.5px] font-semibold normal-case leading-snug tracking-normal text-white opacity-0 transition-opacity group-hover/i:visible group-hover/i:opacity-100 group-focus/i:visible group-focus/i:opacity-100`}>
        {text}
      </span>
    </span>
  );
}
