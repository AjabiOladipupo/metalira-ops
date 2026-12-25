import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import { Download } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { billingOff, canSeeArea, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { todayIn } from "@/lib/dates";
import { ALL_MODULES_ON } from "@/lib/modules";
import { reportSource } from "@/lib/reports/builder";
import { MONTH_PATTERN, monthLabel, previousMonth } from "@/lib/reports/service-report";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";
import { ACCOUNTANT_PACK_MAKERS, SERVICE_REPORT_MAKERS } from "@/server/reports/access";
import { loadSavedReports } from "@/server/reports/builder";
import { REPORT_BUILDERS, reportSourcesFor } from "@/server/reports/builder-access";
import { REPORT_LINK_SECONDS, signedReportLink } from "@/server/reports/links";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Reports" };

const PATH = "/app/reports";

const FIELD =
  "h-10 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function Ready({
  href,
  label,
  what,
  testId,
}: {
  href: string;
  label: string;
  what: string;
  testId: string;
}) {
  return (
    <div
      className="flex flex-col gap-3 rounded-xl bg-surface p-4 sm:flex-row sm:items-center sm:justify-between"
      data-testid={testId}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-semibold">{what}</span>
        <span className="text-[13px] text-fg-muted">
          The link works for {REPORT_LINK_SECONDS / 60} minutes, for you only.
        </span>
      </div>
      <Button asChild>
        <a href={href} download>
          <Download strokeWidth={1.75} aria-hidden />
          {label}
        </a>
      </Button>
    </div>
  );
}

/**
 * Reports (slice L2.12, Lira decisions 31 and 41): the client service report (owner and
 * ops_manager) and the accountant pack (owner and Finance), each a download made when the person
 * asks, never stored and never emailed. Choosing a client and month (or a year) shows a signed
 * download link for the person, as Lira's own link does; the download checks the role and the
 * areas again and writes the audit row.
 */
async function ReportsPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/reports">["searchParams"];
}) {
  const say = await pageSay();
  const session = await getPageSession();
  const active = session?.active;
  if (
    !session ||
    !active ||
    !hasAnyPack(active.access, [
      ...SERVICE_REPORT_MAKERS,
      ...ACCOUNTANT_PACK_MAKERS,
      ...REPORT_BUILDERS,
    ])
  ) {
    redirect(NO_ACCESS_PATH);
  }
  const { organisationId, access } = active;
  const supabase = await createServerSupabase();
  const { data: org } = await supabase
    .from("organisations")
    .select("timezone")
    .eq("id", organisationId)
    .maybeSingle();
  const today = todayIn(org?.timezone ?? "Africa/Lagos");
  const thisMonth = today.slice(0, 7);
  const thisYear = today.slice(0, 4);
  const owner = { organisationId, userId: session.user.id };
  const params = await searchParams;

  const makesReport = hasAnyPack(access, SERVICE_REPORT_MAKERS) && canSeeArea(access, "clients");
  const makesPack =
    hasAnyPack(access, ACCOUNTANT_PACK_MAKERS) && canSeeArea(access, "accountant_pack");
  const noBilling = billingOff(access);
  const company = await getActiveCompany();
  const sources = reportSourcesFor(access, company?.modules ?? ALL_MODULES_ON);
  const saved = sources.length > 0 ? await loadSavedReports(supabase, organisationId, sources) : [];

  let clients: { id: string; name: string; status: string }[] = [];
  if (makesReport) {
    const { data } = await supabase
      .from("clients")
      .select("id, name, status")
      .eq("organisation_id", organisationId)
      .order("name")
      .limit(1000);
    clients = data ?? [];
  }

  const askedClient = first(params.client);
  const askedMonth = first(params.month);
  const reportClient = clients.find((c) => c.id === askedClient);
  const reportMonth =
    askedMonth && MONTH_PATTERN.test(askedMonth) && askedMonth <= thisMonth && askedMonth >= "2020"
      ? askedMonth
      : null;
  const reportLink =
    makesReport && reportClient && reportMonth
      ? signedReportLink({ kind: "service", clientId: reportClient.id, month: reportMonth }, owner)
      : null;

  const askedYear = first(params.year);
  const years = [0, 1, 2, 3].map((n) => String(Number(thisYear) - n));
  const packYear = askedYear && years.includes(askedYear) ? askedYear : null;
  const packLink =
    makesPack && packYear ? signedReportLink({ kind: "accountant", year: packYear }, owner) : null;

  return (
    <>
      <PageHeader
        title="Reports"
        description="Downloads you make when you need them. Nothing is stored or emailed: you send them on yourself."
      />
      {sources.length > 0 ? (
        <section
          aria-labelledby="built-heading"
          className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
          data-testid="built-reports"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <h2 id="built-heading" className="m-0 type-h3">
                Your own reports
              </h2>
              <p className="m-0 text-sm text-fg-muted">
                Pick columns and filters, save the layout and download it. Everyone sees only their
                own allowed figures.
              </p>
            </div>
            <Button asChild>
              <Link href={`${PATH}/build`}>Build a report</Link>
            </Button>
          </div>
          {saved.length > 0 ? (
            <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
              {saved.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`${PATH}/build?saved=${r.id}`}
                    className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 text-sm"
                  >
                    <span className="font-semibold break-words">{r.name}</span>
                    <span className="text-fg-muted">
                      {say(reportSource(r.layout.source)!.label)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {makesReport ? (
          <section
            aria-labelledby="service-heading"
            className="flex min-w-0 flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
            data-testid="service-report"
          >
            <div className="flex flex-col gap-1">
              <h2 id="service-heading" className="m-0 type-h3">
                Client service report
              </h2>
              <p className="m-0 text-sm text-fg-muted">
                {say(
                  "A PDF for one client and month: shift coverage, attendance, patrol rounds, {staff} on site by name, invoices and payments.",
                )}
              </p>
            </div>
            {clients.length === 0 ? (
              <p className="m-0 text-sm text-fg-muted">Add a client to make a service report.</p>
            ) : (
              <form
                method="get"
                action={PATH}
                className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end"
              >
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                  <span className="text-fg-muted">Client</span>
                  <select
                    name="client"
                    defaultValue={reportClient?.id ?? clients[0]?.id}
                    className={FIELD}
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.status === "archived" ? " (archived)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                  <span className="text-fg-muted">Month</span>
                  <input
                    type="month"
                    name="month"
                    defaultValue={reportMonth ?? previousMonth(today)}
                    max={thisMonth}
                    min="2020-01"
                    required
                    className={FIELD}
                  />
                </label>
                <Button type="submit" variant="outline">
                  Make the report
                </Button>
              </form>
            )}
            {reportLink && reportClient && reportMonth ? (
              <Ready
                href={reportLink.href}
                label="Download PDF"
                what={`${reportClient.name}, ${monthLabel(reportMonth)}`}
                testId="service-report-ready"
              />
            ) : null}
          </section>
        ) : null}

        {makesPack ? (
          <section
            aria-labelledby="pack-heading"
            className="flex min-w-0 flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
            data-testid="accountant-pack"
          >
            <div className="flex flex-col gap-1">
              <h2 id="pack-heading" className="m-0 type-h3">
                Accountant pack
              </h2>
              <p className="m-0 text-sm text-fg-muted">
                {noBilling
                  ? say(
                      "A ZIP of spreadsheets for one year: payroll by month and per {worker}, and remittances.",
                    )
                  : say(
                      "A ZIP of spreadsheets for one year: invoices, credit notes, payments, receipts, WHT and VAT by month and client, payroll by month and per {worker}, and remittances.",
                    )}
              </p>
            </div>
            <form
              method="get"
              action={PATH}
              className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
            >
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="text-fg-muted">Year</span>
                <select name="year" defaultValue={packYear ?? thisYear} className={FIELD}>
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" variant="outline">
                Make the pack
              </Button>
            </form>
            {packLink && packYear ? (
              <Ready
                href={packLink.href}
                label="Download ZIP"
                what={`Accountant pack, ${packYear}`}
                testId="accountant-pack-ready"
              />
            ) : null}
          </section>
        ) : null}
      </div>
      {!makesReport && !makesPack && sources.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {noBilling
            ? "There are no reports for your role while Clients and billing is switched off."
            : "Your role doesn't show the parts these reports come from. Ask an owner to show them in Settings, Team."}
        </p>
      ) : null}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/reports">) {
  return (
    <RouteGate href={PATH}>
      <ReportsPage searchParams={searchParams} />
    </RouteGate>
  );
}
