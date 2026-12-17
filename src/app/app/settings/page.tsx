import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { canAccessHref, findNavItem } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";
import { CUSTOMER_DPA } from "@/lib/legal/documents";
import { legalDocumentApproved } from "@/server/legal/approved";
import { loadDpaView } from "@/server/legal/dpa";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Settings" };

const SECTIONS = [
  {
    href: "/app/settings/account",
    title: "Your account",
    body: "How you sign in: password, Google and email links.",
  },
  {
    href: "/app/settings/company",
    title: "Company",
    body: "Business details, logo, pay cycle, invoices, modules and plan.",
  },
  {
    href: "/app/settings/documents",
    title: "Documents and PDFs",
    body: "One style and three colours for invoices, receipts, credit notes, payslips and reports.",
  },
  {
    href: "/app/settings/data",
    title: "Data and export",
    body: "Download all the company's data, answer people's data requests, or close the account.",
  },
  {
    href: "/app/settings/bank-account",
    title: "Where clients pay",
    body: "Your business bank account on invoices, with approvals and history.",
  },
  {
    href: "/app/settings/bank-account/verification",
    title: "Bank account verification",
    body: "Show your business documents so invoices can say the account name was checked.",
  },
  {
    href: "/app/settings/subscription",
    title: "Subscription",
    body: "Your Metalira plan, active workers, invoices and paying them, and Lira questions.",
  },
  {
    href: "/app/settings/billing",
    title: "Billing",
    body: "VAT rate as dated versions, invoice numbers, reminders and your accountant's check.",
  },
  {
    href: "/app/settings/team",
    title: "Team",
    body: "Invite managers, change their roles and remove access.",
  },
  {
    href: "/app/settings/departments",
    title: "Departments",
    body: "Add and rename departments and set who heads each one.",
  },
  {
    href: "/app/settings/certificates",
    title: "Certificates",
    body: "Licence and training types, how early to warn, and which post roles need each.",
  },
  {
    href: "/app/settings/rotations",
    title: "Rotation patterns",
    body: "Working and off days in a repeating cycle, such as 5 on, 2 off.",
  },
  {
    href: "/app/settings/probation",
    title: "Probation",
    body: "3 months from the start date, or none, for new employees.",
  },
  {
    href: "/app/settings/leavers",
    title: "Leavers",
    body: "Notice by length of service (preset A) and the notice during probation.",
  },
  {
    href: "/app/settings/leave",
    title: "Leave",
    body: "Leave types, days a year and pay, from a preset or your own.",
  },
  {
    href: "/app/settings/holidays",
    title: "Holidays",
    body: "Public holidays and the working week that leave counts.",
  },
  {
    href: "/app/settings/overhead",
    title: "Overhead",
    body: "How overhead is shared across sites: approved hours, headcount or revenue.",
  },
  {
    href: "/app/settings/payroll",
    title: "Payroll rules",
    body: "PAYE bands, reliefs, pension, NHF and levies, as dated versions.",
  },
] as const;

/**
 * Settings sections the viewer's role may open (company and team: owner and admin; where clients pay
 * and billing: also finance; departments, leave and holidays: also hr; payroll rules: owner, hr and finance).
 */
async function SettingsSections() {
  const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
  const access = session?.active?.access;
  // Payroll rules belong to Payroll: hidden when the company has it off.
  const sections = access
    ? SECTIONS.filter((s) => canAccessHref(access, s.href, company?.modules))
    : [];
  if (sections.length === 0) return null;
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-3 p-0">
      {sections.map((section) => (
        <li key={section.href}>
          <Link
            href={section.href}
            className="flex items-center gap-4 rounded-xl border border-line p-5 text-foreground no-underline hover:bg-surface"
          >
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-base font-semibold">{section.title}</span>
              <span className="text-sm text-fg-muted">{section.body}</span>
            </span>
            <ChevronRight
              strokeWidth={1.75}
              className="size-5 shrink-0 text-fg-muted"
              aria-hidden
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Slice 9.3: once the lawyer has approved the DPA (LEGAL_DOCS_APPROVED on), an owner whose company
 * hasn't accepted its version is asked here, on their first visit to Settings, until it is
 * accepted. Nothing blocks; with the switch off nothing shows.
 */
async function DpaPrompt() {
  if (!legalDocumentApproved(CUSTOMER_DPA)) return null;
  const session = await getPageSession();
  if (!session?.active || !isOwner(session.active.access)) return null;
  const supabase = await createServerSupabase();
  const view = await loadDpaView(supabase, session.active.organisationId, session.user.id, true);
  if (view.state !== "ask") return null;
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-xl border border-signal p-5"
      data-testid="dpa-prompt"
    >
      <p className="m-0 min-w-0 flex-1 text-[15px]">
        Please read and accept the Data Processing Agreement, version {view.version}, for your
        company.
      </p>
      <Link href="/app/settings/company#data-protection" className="text-signal">
        Read and accept
      </Link>
    </div>
  );
}

export default function Page() {
  const item = findNavItem("/app/settings");
  return (
    <RouteGate href="/app/settings">
      <PageHeader
        back={{ href: "/app", label: "dashboard" }}
        title={item.label}
        description={item.description}
      />
      <DpaPrompt />
      <SettingsSections />
    </RouteGate>
  );
}
