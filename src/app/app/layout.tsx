import type { Metadata } from "next";

import { Effects } from "@/components/effects/effects";
import { AppSidebar } from "@/components/shell/app-sidebar";
import { TodayBellProvider } from "@/components/shell/today-bell";
import { TopBar } from "@/components/shell/top-bar";

import {
  AccessGate,
  AlertsSlot,
  AnnouncementsSlot,
  BellSlot,
  ChatSlot,
  CompanyWatchSlot,
  LiraSlot,
  OrgSwitcherSlot,
  PlanCardSlot,
  RoleNav,
  SectionTabsSlot,
  TopBarFiltersSlot,
  TwoStepDueSlot,
  UserMenuSlot,
} from "./_shell/slots";

/** Slice 14.5: so a manager can keep the app on an iPhone's home screen, where alerts need it. */
export const metadata: Metadata = {
  manifest: "/manager.webmanifest",
  appleWebApp: { capable: true, title: "Metalira Ops", statusBarStyle: "default" },
};

/**
 * Manager shell. The frame is static; the role-filtered nav, company switcher and user menu
 * stream in. Access is checked three times: optimistically in src/proxy.ts, here (signed-in
 * manager) and per page (role may open it). Row-level security checks every query on top.
 *
 * Slice LP.2: the landing's look across the app (`fx-app`, src/app/effects.css): roster dots and
 * grey pools fixed behind, a frosted sidebar and sticky top bar (lg and up), glass cards with
 * soft shadows, the shaded figures in empty states (`fx-figures`) and a short page-enter fade.
 * `--app-bar-h` tells tables how much of the screen the sticky bar takes.
 */
export default function AppLayout({ children }: LayoutProps<"/app">) {
  return (
    <TodayBellProvider>
      <div className="fx-app fx-figures flex min-h-dvh [--app-bar-h:0px] lg:[--app-bar-h:4.5rem]">
        <div aria-hidden="true" className="fx-backdrop" />
        <AccessGate />
        <AppSidebar nav={<RoleNav />} planCard={<PlanCardSlot />} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar
            menuNav={<RoleNav />}
            orgSwitcher={<OrgSwitcherSlot />}
            userMenu={<UserMenuSlot />}
            planCard={<PlanCardSlot />}
            bell={<BellSlot />}
            filters={<TopBarFiltersSlot />}
          />
          {/* Bottom padding leaves room to scroll the last of a page clear of the Lira button. */}
          <main className="fx-enter mx-auto flex w-full max-w-[1240px] flex-col gap-7 px-4 pt-7 pb-28 lg:px-8">
            <CompanyWatchSlot />
            <TwoStepDueSlot />
            <AnnouncementsSlot />
            <SectionTabsSlot />
            {children}
          </main>
        </div>
        {/* Lira's floating button (bottom-left until dragged) and panel, for managers while Lira is offered. */}
        <LiraSlot />
        <ChatSlot />
        <AlertsSlot />
        <Effects />
      </div>
    </TodayBellProvider>
  );
}
