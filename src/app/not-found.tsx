import type { Metadata } from "next";
import Link from "next/link";

import { ENTRY_FRAME, EntryBackdrop } from "@/components/effects/entry-frame";
import { Illustration } from "@/components/illustration";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: false },
};

/**
 * The 404 page for every unknown URL (the root `not-found.tsx` handles unmatched routes app-wide)
 * and for `notFound()` in any segment, none of which has its own boundary. It renders inside the
 * root layout only, so it brings its own frame. Kept a Server Component with plain links: Next
 * sends the root not-found with every route. A worker who follows "Go to the dashboard" lands on
 * the worker app, because the proxy sends a worker's session from /app to /m. Slice LP.2: the
 * entry pages' look (dots, glow, the shaded scene, the sentence on glass).
 */
export default function NotFound() {
  return (
    <div
      data-glow
      className={`${ENTRY_FRAME} flex min-h-dvh flex-1 flex-col bg-background text-foreground`}
    >
      <EntryBackdrop />
      <header className="px-4 py-4 sm:px-8">
        <Link
          href="/"
          aria-label="Metalira Ops home"
          className="inline-flex text-foreground no-underline"
        >
          <Logo />
        </Link>
      </header>
      <main className="flex flex-1 flex-col items-center justify-center gap-6 px-4 pt-4 pb-16 text-center">
        <Illustration name="not-found" size="onboarding" decorative />
        <div className="glass flex max-w-md flex-col gap-2 rounded-xl px-6 py-5">
          <h1 className="m-0 type-h2">Page not found</h1>
          <p className="m-0 type-body-lg text-fg-muted">
            The link may be old, or the page has moved.
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          <Button asChild>
            <Link href="/app">Go to the dashboard</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/">Go to the home page</Link>
          </Button>
        </div>
      </main>
    </div>
  );
}
