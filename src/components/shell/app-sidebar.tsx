import Link from "next/link";

import { Logo } from "@/components/logo";

/**
 * Desktop sidebar (lg and up). On smaller screens the same links live in the mobile menu.
 * `nav` is the role-filtered link list, streamed in behind a Suspense boundary by the layout.
 * Frosted glass over the app's backdrop (slice LP.2).
 */
export function AppSidebar({ nav, planCard }: { nav: React.ReactNode; planCard: React.ReactNode }) {
  return (
    <aside className="glass-header sticky top-0 z-20 hidden h-dvh w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line px-3 py-5 lg:flex">
      <Link href="/app" aria-label="Metalira Ops home" className="px-3 py-1 no-underline">
        <Logo />
      </Link>
      {nav}
      {planCard}
    </aside>
  );
}

/**
 * The company's subscription (slice 9.4): the plan and one short line about it. `planName` is
 * undefined while it loads; `href` links billing readers to Settings > Your Metalira plan.
 */
export function PlanCard({
  planName,
  caption,
  href,
}: {
  planName?: string;
  caption?: string;
  href?: string;
}) {
  const body = (
    <>
      <span className="type-label text-fg-muted">Plan</span>
      {planName === undefined ? (
        <span aria-hidden className="h-5 w-24 rounded bg-surface" />
      ) : (
        <span className="text-sm font-semibold">{planName}</span>
      )}
      {caption ? <span className="type-caption text-fg-muted">{caption}</span> : null}
    </>
  );
  return href ? (
    <Link
      href={href}
      data-testid="plan-card"
      className="mt-auto flex flex-col gap-1 rounded-lg border border-line p-3 text-foreground no-underline hover:bg-surface"
    >
      {body}
    </Link>
  ) : (
    <div
      data-testid="plan-card"
      className="mt-auto flex flex-col gap-1 rounded-lg border border-line p-3"
    >
      {body}
    </div>
  );
}
