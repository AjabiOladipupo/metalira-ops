import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { canAccessHref, findNavItem, staffPartForHref } from "@/lib/nav";
import {
  sectionInWords,
  visibleSettings,
  type SettingsSection as Section,
} from "@/lib/settings-sections";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { getStaffParts } from "@/server/identity/staff-parts";
import { CUSTOMER_DPA } from "@/lib/legal/documents";
import { legalDocumentApproved } from "@/server/legal/approved";
import { loadDpaView } from "@/server/legal/dpa";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Settings" };

function SectionCards({ sections }: { sections: readonly Section[] }) {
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
 * Settings sections the viewer's role may open (company and team: owner and admin; where clients pay
 * and billing: also finance; departments, leave and holidays: also hr; payroll rules: owner, hr and finance).
 */
async function SettingsSections() {
  const [session, company, say] = await Promise.all([
    getPageSession(),
    getActiveCompany(),
    pageSay(),
  ]);
  const inWords = (sections: readonly Section[]) => sections.map((s) => sectionInWords(s, say));
  const access = session?.active?.access;
  // Payroll rules belong to Payroll: hidden when the company has it off.
  // And a part of the staff file only once the company turned it on (slice 2.1).
  const parts = company ? await getStaffParts(company.id) : null;
  const { groups, more } = visibleSettings(
    (href) => {
      const part = staffPartForHref(href);
      return (
        access !== undefined &&
        canAccessHref(access, href, company?.modules) &&
        (part === null || parts?.[part] === true)
      );
    },
    company?.appMode,
    company?.sections.billing,
  );
  if (groups.length === 0 && more.length === 0) return null;
  return (
    <div className="flex flex-col gap-7">
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title} className="flex flex-col gap-3">
          <h2 className="m-0 type-h3">{group.title}</h2>
          <SectionCards sections={inWords(group.sections)} />
        </section>
      ))}
      {more.length > 0 ? (
        <details className="group flex flex-col gap-3" data-testid="more-settings">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 type-h3 [&::-webkit-details-marker]:hidden">
            <ChevronRight
              strokeWidth={1.75}
              className="size-5 shrink-0 text-fg-muted transition-transform group-open:rotate-90"
              aria-hidden
            />
            More settings
            <span className="text-sm font-normal text-fg-muted">{more.length}</span>
          </summary>
          <div className="pt-3">
            <SectionCards sections={inWords(more)} />
          </div>
        </details>
      ) : null}
    </div>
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
