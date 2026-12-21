import { Suspense } from "react";

import { canSeeArea, hasAnyPack, roleLabel } from "@/lib/access";
import { PlanCard } from "@/components/shell/app-sidebar";
import { TodayBell } from "@/components/shell/today-bell";
import { NavLinks, NavSkeleton } from "@/components/shell/nav-links";
import { OrgSwitcher } from "@/components/shell/org-switcher";
import { OrgSwitcherSkeleton } from "@/components/shell/top-bar";
import { SwitchedOffPage } from "@/components/shell/switched-off-page";
import { UserMenu, UserMenuFallback } from "@/components/shell/user-menu";
import { liraButtonStatus } from "@/lib/lira";
import { PEOPLE_IMPORTERS } from "@/lib/pay-access";
import { moduleForHref, navForRole, withMyTime } from "@/lib/nav";
import { signOut, switchOrganisation } from "@/server/identity/actions";
import { getActiveCompany, getActiveCompanyLogoUrl } from "@/server/identity/company-data";
import { getPageSession, requireAppAccess } from "@/server/identity/session";
import { subscriptionCard } from "@/server/billing/subscription-card";
import { getTodayList } from "@/server/home/today";
import { liraConnected } from "@/server/lira/config";
import { liraTestModelActive } from "@/server/lira/test-model";
import { loadMyAnnouncements, pausedFeatures } from "@/server/identity/platform-notices";
import { AnnouncementBanner } from "@/components/shell/announcement-banner";

import { LiraPanel } from "./lira-panel";

/**
 * Session-dependent parts of the manager shell. Each reads the session (cookies), so each sits
 * behind its own Suspense boundary and the rest of the shell stays in the static prerender.
 * getPageSession() is cached per request, so they share one lookup.
 */

async function RoleNavInner() {
  const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
  if (!session?.active) return null;
  // The company's module switches (slice 3.0) hide the parts it has turned off.
  // Slice MC.1: "My time" for a manager login linked to their own employee record.
  const groups = withMyTime(
    navForRole(session.active.access, company?.modules),
    Boolean(session.active.linkedWorkerId),
    company?.modules,
  );
  return <NavLinks groups={groups} />;
}

export function RoleNav() {
  return (
    <Suspense fallback={<NavSkeleton />}>
      <RoleNavInner />
    </Suspense>
  );
}

async function OrgSwitcherInner() {
  const session = await getPageSession();
  if (!session?.active) return null;
  const logoUrl = await getActiveCompanyLogoUrl();
  return (
    <OrgSwitcher
      logoUrl={logoUrl}
      options={session.managerMemberships.map((m) => ({
        id: m.organisationId,
        name: m.organisationName,
        roleLabel: roleLabel(m.access),
      }))}
      activeId={session.active.organisationId}
      switchAction={switchOrganisation}
    />
  );
}

export function OrgSwitcherSlot() {
  return (
    <Suspense fallback={<OrgSwitcherSkeleton />}>
      <OrgSwitcherInner />
    </Suspense>
  );
}

async function PlanCardInner() {
  const session = await getPageSession();
  const active = session?.active;
  if (!active) return <PlanCard />;
  const card = await subscriptionCard(active.organisationId, active.access);
  return <PlanCard planName={card.planName} caption={card.caption} href={card.href} />;
}

/** The active company's subscription, at the foot of the sidebar and the mobile menu (slice 9.4). */
export function PlanCardSlot() {
  return (
    <Suspense fallback={<PlanCard />}>
      <PlanCardInner />
    </Suspense>
  );
}

async function UserMenuInner() {
  const session = await getPageSession();
  if (!session) return <UserMenuFallback />;
  return (
    <UserMenu
      name={session.user.fullName}
      email={session.user.email}
      roleLabel={session.active ? roleLabel(session.active.access) : null}
      signOutAction={signOut}
    />
  );
}

export function UserMenuSlot() {
  return (
    <Suspense fallback={<UserMenuFallback />}>
      <UserMenuInner />
    </Suspense>
  );
}

async function BellInner() {
  // One read a request, shared with Home; a failed read leaves a plain bell, never a wrong zero.
  const list = await getTodayList().catch(() => null);
  return <TodayBell total={list ? list.total : null} />;
}

/** The top bar's bell: how many things need this person today (slice 11.1). */
export function BellSlot() {
  return (
    <Suspense fallback={<TodayBell total={null} />}>
      <BellInner />
    </Suspense>
  );
}

async function LiraSlotInner() {
  const [session, company, testModel] = await Promise.all([
    getPageSession(),
    getActiveCompany(),
    // The card e2e specs' scripted model (never on Vercel; src/server/lira/test-model.ts).
    liraTestModelActive(),
  ]);
  // Slice AP.4: Lira paused for the company by Metalira support hides the button (the database
  // refuses its questions and cards too, MLFK1).
  const paused = company ? await pausedFeatures(company.id) : [];
  const status = liraButtonStatus({
    // CR.5: the session's access, so a custom role's own Lira switch counts.
    role: session?.active?.access,
    hasCompany: company !== null,
    liraEnabled: (company?.liraEnabled ?? false) && !paused.includes("lira"),
    connected: liraConnected() || testModel,
  });
  // Slice L2.5: an owner or HR, with People on, can attach an employee file (CR.5: and a role
  // that shows People).
  const access = session?.active?.access;
  const canImport =
    access !== undefined &&
    hasAnyPack(access, PEOPLE_IMPORTERS) &&
    canSeeArea(access, "people") &&
    (company?.modules.people ?? false);
  return status ? <LiraPanel status={status} canImport={canImport} /> : null;
}

/**
 * The floating "Ask Lira" button and its panel (docs/LIRA_STAGE_1.md), for managers of the active
 * company. Rendered by the /app layout only, so the worker app and public pages never show it.
 */
export function LiraSlot() {
  return (
    <Suspense fallback={null}>
      <LiraSlotInner />
    </Suspense>
  );
}

async function AnnouncementsInner() {
  const session = await getPageSession();
  if (!session?.active) return null;
  const announcements = await loadMyAnnouncements();
  return announcements.length > 0 ? <AnnouncementBanner announcements={announcements} /> : null;
}

/** Slice AP.4: Metalira's announcements for the signed-in manager's companies, dismissible. */
export function AnnouncementsSlot() {
  return (
    <Suspense fallback={null}>
      <AnnouncementsInner />
    </Suspense>
  );
}

async function AccessGateInner() {
  await requireAppAccess("/app");
  return null;
}

/** Layout-wide check: signed in, and a manager in some organisation. Renders nothing. */
export function AccessGate() {
  return (
    <Suspense fallback={null}>
      <AccessGateInner />
    </Suspense>
  );
}

async function RouteGateInner({ href, children }: { href: string; children: React.ReactNode }) {
  const session = await requireAppAccess(href);
  // Slice 3.0: a page the role may open, in a part the company has switched off, shows "This
  // part is switched off" in its place (the sidebar already hides it).
  const part = moduleForHref(href);
  if (part) {
    const company = await getActiveCompany();
    if (company && !company.modules[part]) {
      return (
        <SwitchedOffPage
          module={part}
          canManage={hasAnyPack(session.active.access, ["owner", "super_admin", "admin"])}
        />
      );
    }
  }
  return children;
}

function PageSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-3">
      <span className="h-3 w-24 rounded bg-surface" />
      <span className="h-9 w-56 rounded bg-surface" />
      <span className="h-4 w-80 max-w-full rounded bg-surface" />
    </div>
  );
}

/**
 * Per-page check against the role-to-nav decision and the company's module switches, so typing
 * a URL is refused the same way the sidebar hides the link. Every page under /app wraps its content in this. Layouts cannot
 * see the pathname, which is why the check lives in the page.
 */
export function RouteGate({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <RouteGateInner href={href}>{children}</RouteGateInner>
    </Suspense>
  );
}
