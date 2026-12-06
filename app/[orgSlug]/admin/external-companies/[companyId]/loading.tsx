/**
 * Route loading skeleton for the external company detail page (Stage 42b B1, mockup M3 loading state):
 * the shape of the two sections.
 */
function SkeletonRow({ last }: { last?: boolean }) {
  return (
    <div className="grid grid-cols-[260px_minmax(0,1fr)]">
      <div className={`border-r border-border bg-bg-card px-5 py-4 ${last ? "rounded-bl-[13px]" : ""}`}>
        <div className="h-4 w-32 animate-pulse rounded-sm bg-primary-softer" />
      </div>
      <div className="px-5 py-4">
        <div className="h-4 w-56 animate-pulse rounded-sm bg-primary-softer" />
      </div>
    </div>
  );
}

function SkeletonSection({ rows }: { rows: number }) {
  return (
    <div className="rounded-md border border-border bg-bg-white shadow-card">
      <div className="flex min-h-[58px] items-center border-b border-border px-5 py-3">
        <div className="h-4 w-40 animate-pulse rounded-sm bg-primary-softer" />
      </div>
      <div className="divide-y divide-border">
        {Array.from({ length: rows }, (_, i) => (
          <SkeletonRow key={i} last={i === rows - 1} />
        ))}
      </div>
    </div>
  );
}

export default function ExternalCompanyDetailLoading() {
  return (
    <div>
      <div className="mb-4 h-5 w-48 animate-pulse rounded-sm bg-primary-softer" />
      <div className="mb-5 mt-2 h-8 w-80 animate-pulse rounded-sm bg-primary-softer" />
      <div className="flex flex-col gap-5">
        <SkeletonSection rows={4} />
        <SkeletonSection rows={8} />
      </div>
    </div>
  );
}
