import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";

import { Field } from "@/components/form";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { ADMIN_REFUSALS } from "@/lib/admin/refusals";
import { ADMIN_PATHS } from "@/server/admin/paths";
import { loadSupportProblems, searchSupportCompanies } from "@/server/admin/support";
import { requireAdmin } from "@/server/admin/session";

import { ProblemsBody } from "./problems-panel";
import { SupportDesk } from "./support-desk";

export const metadata: Metadata = { title: "Support desk" };

const DESCRIPTION =
  "Find one person in one company by an exact email address or staff ID, and fix sign-in problems. Name, email, roles and sign-in status only. Every look-up and fix is logged, and the company's own log shows Metalira support.";

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:p-5">
      <h2 className="m-0 type-h3">{title}</h2>
      {children}
    </section>
  );
}

/** Step 1: choose the company (a name search over the customer list). */
async function CompanyPicker({ search }: { search: string }) {
  const companies = await searchSupportCompanies(search);
  return (
    <Card title="Choose the company">
      <form method="get" className="flex flex-col gap-3 sm:flex-row sm:items-end" role="search">
        <Field
          label="Company name"
          name="company"
          defaultValue={search}
          minLength={2}
          maxLength={80}
          required
          className="min-w-0 flex-1"
        />
        <Button type="submit" className="h-11 rounded-lg px-5">
          Search
        </Button>
      </form>
      {search.trim().length >= 2 ? (
        companies.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">No company matches.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="support-companies">
            {companies.map((c) => (
              <li key={c.id} className="text-sm">
                {c.mine ? (
                  <span className="text-fg-muted">
                    {c.name} (your company: another admin helps)
                  </span>
                ) : (
                  <Link href={`${ADMIN_PATHS.support}?org=${c.id}`}>{c.name}</Link>
                )}
              </li>
            ))}
          </ul>
        )
      ) : null}
    </Card>
  );
}

async function SupportInner({
  searchParams,
}: {
  searchParams: PageProps<"/admin/support">["searchParams"];
}) {
  await requireAdmin("support");
  const params = await searchParams;
  const org =
    typeof params.org === "string" && z.uuid().safeParse(params.org).success ? params.org : null;
  const search = typeof params.company === "string" ? params.company.slice(0, 80) : "";

  if (!org) {
    return (
      <>
        <PageHeader title="Support desk" description={DESCRIPTION} />
        <CompanyPicker search={search} />
      </>
    );
  }

  // The problems read checks the company and the own-company refusal before anything is shown.
  const problems = await loadSupportProblems(org);
  if (!problems.ok) {
    return (
      <>
        <PageHeader title="Support desk" description={DESCRIPTION} />
        <p className="m-0 text-sm" role="alert" data-testid="support-company-refused">
          {ADMIN_REFUSALS[problems.code] ?? "That company can't be helped from here."}
        </p>
        <Link href={ADMIN_PATHS.support} className="text-sm">
          Choose another company
        </Link>
      </>
    );
  }
  const name = problems.problems.organisation_name;
  return (
    <>
      <PageHeader
        title="Support desk"
        description={DESCRIPTION}
        back={{ href: `${ADMIN_PATHS.customers}/${org}`, label: name }}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span>
          Company: <strong data-testid="support-company-name">{name}</strong>
        </span>
        <Link href={ADMIN_PATHS.support}>Choose another company</Link>
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card title="Find a person">
          <SupportDesk organisationId={org} />
        </Card>
        <Card title="Company problems">
          <ProblemsBody p={problems.problems} />
        </Card>
      </div>
    </>
  );
}

export default function AdminSupportPage({ searchParams }: PageProps<"/admin/support">) {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <SupportInner searchParams={searchParams} />
    </Suspense>
  );
}
