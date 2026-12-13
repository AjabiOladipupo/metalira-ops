import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { Illustration } from "@/components/illustration";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/dates";
import { readMaintenance } from "@/lib/maintenance";
import { getSupabasePublicEnv } from "@/lib/supabase/env";

export const metadata: Metadata = {
  title: "We're updating Metalira Ops",
  robots: { index: false, follow: false },
};

/**
 * Slice AP.4: the maintenance page. The proxy rewrites the customer app, the worker app and
 * sign-in here while Metalira's maintenance switch is on (src/lib/maintenance.ts); opened
 * directly while it is off, it says the app is back. The not-found page's frame and scene.
 */

function env() {
  try {
    return getSupabasePublicEnv();
  } catch {
    return null;
  }
}

async function MaintenanceInner() {
  await connection();
  const state = await readMaintenance(env());
  if (!state.active) {
    return (
      <>
        <div className="flex max-w-md flex-col gap-2">
          <h1 className="m-0 type-h2">Metalira Ops is running</h1>
          <p className="m-0 type-body-lg text-fg-muted">There is no update in progress.</p>
        </div>
        <Button asChild>
          <Link href="/app">Go to the dashboard</Link>
        </Button>
      </>
    );
  }
  return (
    <div className="flex max-w-md flex-col gap-2" data-testid="maintenance-page">
      <h1 className="m-0 type-h2">We&apos;re updating Metalira Ops</h1>
      <p className="m-0 type-body-lg text-fg-muted">{state.message}</p>
      <p className="m-0 text-sm text-fg-muted">
        {state.endsAt
          ? `We expect to be back by ${formatDateTime(state.endsAt)}.`
          : "We'll be back shortly."}
      </p>
    </div>
  );
}

export default function MaintenancePage() {
  return (
    <div className="flex min-h-dvh flex-1 flex-col bg-background text-foreground">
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
        <Suspense fallback={<h1 className="m-0 type-h2">We&apos;re updating Metalira Ops</h1>}>
          <MaintenanceInner />
        </Suspense>
      </main>
    </div>
  );
}
