import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { DataTable, type Column } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { lagosToday } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { canReadPay } from "@/lib/pay-access";
import { COST_READERS, addMonths, monthLabel, parseMonthParam } from "@/lib/revenue/costs";
import { OVERHEAD_BASIS_LABELS, basisOn, type OverheadSiteShare } from "@/lib/revenue/overhead";
import { formatMinutes } from "@/lib/timesheets/minutes";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { marginsSeen } from "@/server/revenue/margins";
import { loadOverhead } from "@/server/revenue/overhead";

import { RouteGate } from "../../_shell/slots";

export const metadata: Metadata = { title: "Overhead" };

const NOT_SHOWN = "Not shown";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Overhead shares (slice 7.3; docs/PHASE_7.md "What 7.3 built"): one month's overhead pool
 * (overhead costs, and office labour for roles that see pay) and each client site's share by the
 * rule in force, worked out on read. Owner, super admin, Finance, admin and ops manager.
 */
async function Overhead({
  searchParams,
}: {
  searchParams: PageProps<"/app/revenue/overhead">["searchParams"];
}) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const thisMonth = `${lagosToday().slice(0, 7)}-01`;
  const query = await searchParams;
  const month = parseMonthParam(first(query.month)) ?? thisMonth;
  const result = await loadOverhead(
    supabase,
    organisationId,
    { from: month, to: month },
    {
      costs: hasAnyPack(access, COST_READERS) && canSeeArea(access, "costs"),
      pay: canReadPay(access) && canSeeArea(access, "payroll"),
      materials: marginsSeen(access).materials,
    },
  );
  const m = result.months[0];
  if (!m) throw new Error("No month in the overhead read");
  const { data: siteRows, error } = await supabase
    .from("sites")
    .select("id, name")
    .eq("organisation_id", organisationId);
  if (error) throw new Error(`Could not read sites (${error.code})`);
  const siteName = new Map((siteRows ?? []).map((s) => [s.id, s.name]));
  const basis = basisOn(result.rules, null, month);
  const href = (to: string) => `/app/revenue/overhead?month=${to.slice(0, 7)}`;
  const columns: Column<OverheadSiteShare>[] = [
    { key: "site", header: say("{Site}"), cell: (s) => siteName.get(s.siteId) ?? "Not found" },
    {
      key: "hours",
      header: "Approved hours",
      cell: (s) => (s.approvedMinutes === null ? NOT_SHOWN : formatMinutes(s.approvedMinutes)),
    },
    {
      key: "people",
      header: "Headcount",
      cell: (s) => (s.headcount === null ? NOT_SHOWN : String(s.headcount)),
    },
    {
      key: "revenue",
      header: "Revenue",
      cell: (s) => (s.revenueKobo === null ? NOT_SHOWN : formatNaira(s.revenueKobo)),
    },
    {
      key: "share",
      header: "Overhead share",
      cell: (s) => (
        <span className="tabular-nums">
          {s.amountKobo === null ? NOT_SHOWN : formatNaira(s.amountKobo)}
        </span>
      ),
    },
  ];
  return (
    <>
      <PageHeader
        eyebrow="Money overview"
        title="Overhead"
        description={`${monthLabel(month)}: ${formatNaira(m.poolKobo)} shared by ${OVERHEAD_BASIS_LABELS[basis].toLowerCase()} unless a category says otherwise.`}
        actions={
          <nav aria-label="Month" className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={href(addMonths(month, -1))}>Previous month</Link>
            </Button>
            {month !== thisMonth ? (
              <Button asChild variant="outline" size="sm">
                <Link href={href(thisMonth)}>This month</Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" size="sm">
              <Link href={href(addMonths(month, 1))}>Next month</Link>
            </Button>
          </nav>
        }
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
        <KpiTile label="Overhead" value={formatNaira(m.poolKobo)} variant="filled" />
        <KpiTile
          label="Overhead costs"
          value={result.costsShown ? formatNaira(m.costKobo) : "Not shown"}
          variant="filled"
        />
        <KpiTile
          label={say("{Office} {staff}")}
          value={result.labourShown ? formatNaira(m.officeLabourKobo) : "Not shown"}
          variant="filled"
        />
        <KpiTile label="Not shared" value={formatNaira(m.unallocatedKobo)} variant="filled" />
      </div>
      {!result.labourShown ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="overhead-labour-not-shown">
          {say(
            "{Office} {staff|adj} pay is not shown to your role, so it is left out of these shares.",
          )}
        </p>
      ) : result.unpricedWorkers > 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {result.unpricedWorkers} {result.unpricedWorkers === 1 ? "person's" : "people's"}{" "}
          {say(" open pay couldn't be estimated, so {office} {staff|adj} pay may be short.")}
        </p>
      ) : null}
      {!result.costsShown ? (
        <p className="m-0 text-sm text-fg-muted">
          {say(
            "Costs are hidden for your role, so overhead costs, costs at {offices} and stock issued to {offices} are left out of these shares.",
          )}
        </p>
      ) : !result.materialsShown ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="overhead-materials-not-shown">
          {say(
            "Stores are hidden for your role, so stock issued to {offices} is left out of these shares.",
          )}
        </p>
      ) : (
        <p className="m-0 text-sm text-fg-muted" data-testid="overhead-office-costs">
          {say(
            "Overhead costs include costs logged to {an office} and stock issued to one, less returns.",
          )}
        </p>
      )}
      {m.sharesHidden ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="overhead-shares-not-shown">
          {formatNaira(m.notShownKobo)} is shared by{" "}
          {m.pools
            .filter((p) => !p.shown)
            .map((p) => OVERHEAD_BASIS_LABELS[p.basis].toLowerCase())
            .join(" and ")}
          {say(", which your role can't see, so the shares by {site} are not shown.")}
        </p>
      ) : null}
      {m.unallocatedKobo !== 0n ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="overhead-unallocated">
          {formatNaira(m.unallocatedKobo)} is not shared: no client site had the basis its rule uses
          this month.
        </p>
      ) : null}
      {m.sites.length > 0 ? (
        <DataTable
          caption={say("Overhead share by {site}")}
          columns={columns}
          rows={m.sites}
          getRowId={(s) => s.siteId}
        />
      ) : (
        <EmptyState
          message="No client site has approved hours or revenue this month."
          noAction="A month with no figures; the month picker above is the way on."
        />
      )}
      <p className="m-0 text-sm text-fg-muted">
        <Link href="/app/settings/overhead">Overhead rules</Link> decide how it is shared.
      </p>
    </>
  );
}

export default function Page(props: PageProps<"/app/revenue/overhead">) {
  return (
    <RouteGate href="/app/revenue/overhead">
      <Overhead searchParams={props.searchParams} />
    </RouteGate>
  );
}
