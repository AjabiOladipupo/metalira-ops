import Link from "next/link";
import { Suspense } from "react";

import { canSeeArea, hasAnyPack, roleLabel } from "@/lib/access";
import { AlertsOwner } from "@/components/alerts/alerts-owner";
import { ChatUnreadWatch } from "@/components/chat/chat-unread";
import { PlanCard } from "@/components/shell/app-sidebar";
import { ShellCompany, TodayBell, TodayBellFallback } from "@/components/shell/today-bell";
import { NavLinks, NavSkeleton } from "@/components/shell/nav-links";
import { CompanyMark, CompanyWatch } from "@/components/shell/company-watch";
import { OrgSwitcher } from "@/components/shell/org-switcher";
import { SectionTabs } from "@/components/shell/section-tabs";
import { OrgSwitcherSkeleton, TopBarFiltersSkeleton } from "@/components/shell/top-bar";
import { TopBarFilters } from "@/components/shell/top-bar-filters";
import { SwitchedOffPage } from "@/components/shell/switched-off-page";
import { UserMenu, UserMenuFallback } from "@/components/shell/user-menu";
import { Button } from "@/components/ui/button";
import { TWO_STEP_SETTINGS } from "@/lib/auth/two-step";
import { formatDate, lagosToday } from "@/lib/dates";
import { liraButtonStatus } from "@/lib/lira";
import { PEOPLE_IMPORTERS } from "@/lib/pay-access";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadMyAttendance } from "@/server/people/attendance";
import {
  moduleForHref,
  staffPartForHref,
  navForRole,
  navInWords,
  withChat,
  withMyTime,
  withPurchases,
  withSurveys,
  type NavGroup,
} from "@/lib/nav";
import { WordsProvider } from "@/components/words";
import { sayWith } from "@/lib/words";
import { pageWords } from "@/server/identity/company-words";
import { signOut, switchOrganisation } from "@/server/identity/actions";
import { alertKey } from "@/server/alerts/keys";
import { managerPageChat } from "@/server/chat/page";
import { getActiveCompany, getActiveCompanyLogoUrl } from "@/server/identity/company-data";
import { loadMyPhotoForPage } from "@/server/people/profile-photo-page";
import { getPageSession, requireAppAccess } from "@/server/identity/session";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadExpenseState } from "@/server/people/expenses";
import { loadPurchaseState } from "@/server/business/purchases";
import { GoToCode } from "@/app/_two-step/go-to-code";
import { codeOwed, getTwoStep } from "@/server/identity/two-step";
import { STAFF_PART_SETTERS } from "@/lib/staff-parts";
import { subscriptionCard } from "@/server/billing/subscription-card";
import { liraConnected } from "@/server/lira/config";
import { liraTestModelActive } from "@/server/lira/test-model";
import { hasOwnChecklist } from "@/server/people/checklists-data";
import { loadMyAnnouncements, pausedFeatures } from "@/server/identity/platform-notices";
import { AnnouncementBanner } from "@/components/shell/announcement-banner";

import { LiraPanel } from "./lira-panel";

/**
 * Session-dependent parts of the manager shell. Each reads the session (cookies), so each sits
 * behind its own Suspense boundary and the rest of the shell stays in the static prerender.
 * getPageSession() is cached per request, so they share one lookup.
 */

/** The viewer's menu sections, or null with no active company. */
async function roleGroups(): Promise<NavGroup[] | null> {
  const [session, company, words, chat] = await Promise.all([
    getPageSession(),
    getActiveCompany(),
    pageWords(),
    managerPageChat(),
  ]);
  if (!session?.active) return null;
  const linked = Boolean(session.active.linkedWorkerId);
  // Slice 12.9: no My time or My hours for a linked manager who doesn't clock in.
  const attendance =
    linked && company?.modules.shifts !== false
      ? await loadMyAttendance(await createServerSupabase(), session.active.organisationId)
      : undefined;
  // The company's module switches (slice 3.0) hide the parts it has turned off.
  // Slice MC.1: "My time" for a manager login linked to their own employee record.
  // Slice 12.5: its labels in the company's own words.
  const parts = await getStaffParts(session.active.organisationId);
  const mine = linked ? parts : null;
  // Slice 3.2: My expenses while claims are on, or the person has some.
  const claims = linked
    ? await loadExpenseState(await createServerSupabase(), session.active.organisationId)
    : null;
  const groups = withMyTime(
    // Slice 11.8: Simple mode's shorter menu (hides only; every page still checks its own access).
    navForRole(session.active.access, company?.modules, company?.appMode),
    linked,
    company?.modules,
    attendance,
    mine?.documents,
    mine?.letters,
    mine?.equipment,
    // Slice 2.3: only while there is something to do.
    mine?.checklists === true && (await hasOwnChecklist(session.active.organisationId)),
    claims?.enabled === true || claims?.hasOwnClaims === true,
    mine?.training,
    mine?.goals,
    mine?.reviews,
  );
  // Slice 14.1: Chat under Home, while this person can read it.
  // Slice 6.2: Purchases while Buying is on.
  const buying = await loadPurchaseState(
    await createServerSupabase(),
    session.active.organisationId,
  );
  return navInWords(
    withPurchases(
      withSurveys(withChat(groups, chat?.state.canRead ?? false), parts.surveys),
      buying?.canRaise === true,
    ),
    sayWith(words),
  );
}

async function RoleNavInner() {
  const [groups, company] = await Promise.all([roleGroups(), getActiveCompany()]);
  return groups ? (
    <NavLinks groups={groups} setupPending={company?.setupCompletedAt === null} />
  ) : null;
}

export function RoleNav() {
  return (
    <Suspense fallback={<NavSkeleton />}>
      <RoleNavInner />
    </Suspense>
  );
}

async function SectionTabsInner() {
  const groups = await roleGroups();
  return groups ? <SectionTabs groups={groups} /> : null;
}

/**
 * Slice 11.2: the tabs at the top of a section's pages (Roster, Live attendance, Timesheets…),
 * from the same role-filtered sections as the menu. Shows nothing on other pages.
 */
export function SectionTabsSlot() {
  return (
    <Suspense fallback={null}>
      <SectionTabsInner />
    </Suspense>
  );
}

async function ChatInner() {
  const chat = await managerPageChat();
  return chat?.state.canRead ? (
    <ChatUnreadWatch organisationId={chat.ctx.organisationId} userId={chat.ctx.userId} />
  ) : null;
}

async function AlertsInner() {
  const session = await getPageSession();
  return session?.active ? (
    <AlertsOwner
      app="app"
      organisationId={session.active.organisationId}
      userId={session.user.id}
      publicKey={alertKey()?.publicKey ?? null}
    />
  ) : null;
}

/** Slice 14.5: whose phone alerts this device may show: only those of whoever is signed in. */
export function AlertsSlot() {
  return (
    <Suspense fallback={null}>
      <AlertsInner />
    </Suspense>
  );
}

/** Slice 14.1: keeps the menu's unread number right while team chat is open to this person. */
export function ChatSlot() {
  return (
    <Suspense fallback={null}>
      <ChatInner />
    </Suspense>
  );
}

async function OrgSwitcherInner() {
  const session = await getPageSession();
  if (!session?.active) return null;
  const logoUrl = await getActiveCompanyLogoUrl();
  const companies = session.managerMemberships.map((m) => ({
    id: m.organisationId,
    name: m.organisationName,
  }));
  return (
    <>
      <CompanyMark part="shell" company={session.active.organisationId} companies={companies} />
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
    </>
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
  const photo = session.active ? await loadMyPhotoForPage(session.active.organisationId) : null;
  return (
    <UserMenu
      photo={photo?.url ?? null}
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

/** The bell's company, streamed in after the bell itself (never waited for to draw it). */
async function ShellCompanyInner() {
  const active = (await getPageSession())?.active;
  return active ? <ShellCompany organisationId={active.organisationId} /> : null;
}

/**
 * The top bar's bell (slice 11.1): plain everywhere; on Home it shows the number Home read. A tap
 * opens the "Needs you today" panel (src/components/shell/today-bell.tsx), which reads the list
 * only then, and only off Home.
 */
export function BellSlot() {
  // usePathname() inside TodayBell must sit in a Suspense boundary (cacheComponents); the
  // fallback is the same plain bell link, so nothing jumps. The session is read in a boundary of
  // its own, so the bell never waits for it: a tap before then opens the panel, still checking.
  return (
    <>
      <Suspense fallback={<TodayBellFallback />}>
        <TodayBell />
      </Suspense>
      <Suspense fallback={null}>
        <ShellCompanyInner />
      </Suspense>
    </>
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
  return status ? (
    <WordsProvider words={await pageWords()}>
      <LiraPanel
        status={status}
        canImport={canImport}
        billing={company?.sections.billing ?? true}
      />
    </WordsProvider>
  ) : null;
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

async function TopBarFiltersInner() {
  return (
    <WordsProvider words={await pageWords()}>
      <TopBarFilters />
    </WordsProvider>
  );
}

/** The top bar's site filter and search, in the active company's own words (slice 12.5). */
export function TopBarFiltersSlot() {
  return (
    <Suspense fallback={<TopBarFiltersSkeleton />}>
      <TopBarFiltersInner />
    </Suspense>
  );
}

/** Slice 13.14: keeps a tab to one company when another tab switches. */
export function CompanyWatchSlot() {
  // usePathname() must sit in a Suspense boundary (cacheComponents).
  return (
    <Suspense fallback={null}>
      <CompanyWatch />
    </Suspense>
  );
}

async function AnnouncementsInner() {
  const session = await getPageSession();
  if (!session?.active) return null;
  const announcements = await loadMyAnnouncements();
  return announcements.length > 0 ? <AnnouncementBanner announcements={announcements} /> : null;
}

/** Slice 2.6a: for somebody their company asks to set up two-step sign-in: the date, until it is on. */
async function TwoStepDueInner() {
  const session = await getPageSession();
  if (!session?.active) return null;
  const state = await getTwoStep();
  if (state.on || !state.dueAt || state.overdue) return null;
  return (
    <div
      role="status"
      data-testid="two-step-due"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-foreground bg-surface px-4 py-3"
    >
      <p className="m-0 min-w-0 flex-1 basis-64 text-sm">
        <span className="font-semibold">
          {`Set up two-step sign-in by ${formatDate(lagosToday(new Date(state.dueAt)))}.`}
        </span>{" "}
        Your company asks for it. It takes about 2 minutes, and after that date the app opens only
        once it is done.
      </p>
      <Button asChild className="h-11 rounded-lg px-5">
        <Link href={TWO_STEP_SETTINGS}>Set it up</Link>
      </Button>
    </div>
  );
}

export function TwoStepDueSlot() {
  return (
    <Suspense fallback={null}>
      <TwoStepDueInner />
    </Suspense>
  );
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
  // Slice 2.6a: a session that owes a two-step code goes to it and comes back to this very page.
  const session = await getPageSession();
  if (session && !session.active && (await codeOwed())) {
    return <GoToCode />;
  }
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
  // Slice 13.14: the company this page body is read for, compared with the top bar's.
  const mark = <CompanyMark part="page" company={session.active.organisationId} />;
  if (part) {
    const company = await getActiveCompany();
    if (company && !company.modules[part]) {
      return (
        <>
          {mark}
          <SwitchedOffPage
            module={part}
            canManage={hasAnyPack(session.active.access, ["owner", "super_admin", "admin"])}
          />
        </>
      );
    }
  }
  // Slice 2.1: a part of the staff file the company hasn't turned on.
  const staffPart = staffPartForHref(href);
  if (staffPart && !(await getStaffParts(session.active.organisationId))[staffPart]) {
    return (
      <>
        {mark}
        <SwitchedOffPage
          module={staffPart}
          canManage={hasAnyPack(session.active.access, STAFF_PART_SETTERS)}
        />
      </>
    );
  }
  // Slice 12.5: the company's own words arrive with the page, inside its boundary.
  return (
    <WordsProvider words={await pageWords()}>
      {mark}
      {children}
    </WordsProvider>
  );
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
