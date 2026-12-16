import { Suspense } from "react";

import { Effects } from "@/components/effects/effects";
import { LogoMark } from "@/components/logo";
import { ThemeButton } from "@/components/theme/theme-button";

import { AdminNav } from "../_components/admin-nav";
import { AdminGate, AdminUser } from "../_components/admin-slots";

/**
 * The menu reads the path (usePathname), which a dynamic route such as /admin/customers/[id]
 * doesn't know while prerendering: it sits behind its own Suspense boundary, as the customer app's
 * nav does (src/app/app/_shell/slots.tsx), so the rest of the shell stays in the static shell.
 */
function Nav({ layout }: { layout: "side" | "top" }) {
  return (
    <Suspense fallback={<div aria-hidden className="h-9 rounded-md bg-surface" />}>
      <AdminNav layout={layout} />
    </Suspense>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5 px-3 py-1">
      <LogoMark />
      <span className="text-sm font-bold">Metalira admin</span>
    </div>
  );
}

/**
 * Slice AP.1: the admin portal's shell, apart from the customer app. Access is checked here
 * (AdminGate), on each page and in each Server Function, and again by the database in every
 * function it calls (docs/ADMIN_PORTAL.md "Access"). Slice LP.2: the manager app's look
 * (`fx-app`): frosted sidebar and header, glass cards, soft shadows, shaded figures, page enter.
 */
export default function AdminPortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="fx-app fx-figures flex min-h-dvh bg-background text-foreground">
      <div aria-hidden="true" className="fx-backdrop" />
      <aside className="glass-header sticky top-0 z-20 hidden h-dvh w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line px-3 py-5 lg:flex">
        <Brand />
        <Nav layout="side" />
        <div className="mt-auto flex flex-col gap-3 px-3">
          <AdminUser />
          <ThemeButton className="self-start" />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass-header flex flex-col gap-3 border-b border-line px-4 py-3 lg:hidden">
          <div className="flex items-center justify-between gap-3">
            <Brand />
            <ThemeButton />
          </div>
          <Nav layout="top" />
        </header>
        <main className="fx-enter mx-auto flex w-full max-w-[1240px] flex-col gap-7 px-4 pt-7 pb-16 lg:px-8">
          <AdminGate>{children}</AdminGate>
          <div className="border-t border-line pt-4 lg:hidden">
            <AdminUser />
          </div>
        </main>
      </div>
      <Effects />
    </div>
  );
}
