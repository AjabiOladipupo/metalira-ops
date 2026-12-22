import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { hasAnyPack } from "@/lib/access";
import { ListSelectionBar } from "@/components/list-export";
import { PageHeader } from "@/components/page-header";
import {
  RowCheckbox,
  RowSelection,
  SelectAllCheckbox,
  selectableRowClass,
} from "@/components/row-selection";
import { Status } from "@/components/status";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira, type Kobo } from "@/lib/money";
import { RUN_STATUS, runMonth } from "@/lib/payroll/run-format";
import { cn } from "@/lib/utils";
import { loadRunPayslipDocuments, PAYSLIP_PUBLISHERS } from "@/server/payroll/payslip-reads";
import { loadRunDetail } from "@/server/payroll/run-data";
import { loadRunTurn } from "@/server/payroll/run-turn";
import { peoplePageContext } from "@/server/people/page-context";

import { canOpenPages } from "../../../_shell/can-open";
import { RouteGate } from "../../../_shell/slots";
import { PayslipPdfButton, PublishPayslipsForm } from "../../_components/payslip-forms";
import { RunNav, RunTurnCard } from "../../_components/run-top";

export const metadata: Metadata = { title: "Payslips" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const naira = (k: Kobo) => formatNaira(k, { whole: true });
const TH = "px-3 py-2.5 text-left font-semibold whitespace-nowrap";
const THN = "px-3 py-2.5 text-right font-semibold whitespace-nowrap";
const TD = "px-3 py-3 whitespace-nowrap";
const TDN = "px-3 py-3 text-right tabular-nums whitespace-nowrap";

async function PayslipsPage({
  params,
}: {
  params: PageProps<"/app/payroll/[id]/payslips">["params"];
}) {
  const say = await pageSay();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const ctx = await peoplePageContext();
  const d = await loadRunDetail(ctx.supabase, ctx.organisationId, id);
  if (!d) notFound();
  const released = d.run.status === "released";
  const [docs, top, opens] = await Promise.all([
    loadRunPayslipDocuments(
      ctx.supabase,
      ctx.organisationId,
      d.run.id,
      d.payslips.map((p) => p.id),
      // Inboxes are read by owner, admin and hr; finance sees no notices.
      { canSeeNotices: hasAnyPack(ctx.access, ["owner", "super_admin", "hr"]) },
    ),
    // Slice 13.2: the run's own top, so Payslips reads as its fourth part.
    loadRunTurn(ctx.supabase, ctx.organisationId, d, ctx.userId, ctx.today),
    canOpenPages("/app/settings/team"),
  ]);
  const made = [...docs.values()].filter((x) => x.documentId).length;
  const notified = [...docs.values()].filter((x) => x.notified).length;
  const canSeeNotices = hasAnyPack(ctx.access, ["owner", "super_admin", "hr"]);
  const canPublish = hasAnyPack(ctx.access, PAYSLIP_PUBLISHERS);
  const status = RUN_STATUS[d.run.status];
  const payslips = [...d.payslips].sort((a, b) => a.workerName.localeCompare(b.workerName));

  return (
    <>
      <PageHeader
        back={{
          href: `/app/payroll/${d.run.id}`,
          label: `Run ${runMonth(d.run.periodEnd)} payroll`,
        }}
        eyebrow={`${formatLeaveRange(d.run.periodStart, d.run.periodEnd)} · pay date ${formatDate(d.run.payDate)}`}
        title={`${runMonth(d.run.periodEnd)} payslips`}
        description={
          released
            ? say`${made} of ${payslips.length} PDFs made${canSeeNotices ? say` · ${notified} {workers} told` : ""}. {Workers} see their payslip in the app; emails carry no amounts.`
            : say("{Workers} see their payslips and PDFs are made once the run is released.")
        }
        actions={<Status tone={status.tone}>{status.label}</Status>}
      />
      {top ? (
        <RunTurnCard
          runId={d.run.id}
          turn={top.turn}
          place="payslips"
          canOpenTeam={opens["/app/settings/team"]}
        />
      ) : null}
      <RunNav
        runId={d.run.id}
        place="payslips"
        progress={top?.progress ?? null}
        opensAt={top?.turn.step ?? null}
        asOf={null}
      />
      {released &&
      canPublish &&
      (made < payslips.length || (canSeeNotices && notified < payslips.length)) ? (
        <PublishPayslipsForm runId={d.run.id} />
      ) : null}
      {/* Slice U.2: tick payslips to export them (amounts only; never bank or RSA details). */}
      <RowSelection
        rowIds={payslips.map((p) => p.id)}
        matchingCount={payslips.length}
        noun={{ one: "payslip", many: "payslips" }}
      >
        <ListSelectionBar
          params={{ list: "payslips", runId: d.run.id }}
          noun={{ one: "payslip", many: "payslips" }}
        />
        <div className="relative overflow-x-auto rounded-xl border border-line">
          <table className="w-full border-collapse text-sm" aria-label="Payslips">
            <thead className="bg-surface">
              <tr>
                <th className="w-10 px-3 py-2.5">
                  <SelectAllCheckbox label="Select all payslips" />
                </th>
                <th className={TH}>{say("{Worker}")}</th>
                <th className={THN}>Gross</th>
                <th className={THN}>Net pay</th>
                <th className={TH}>PDF</th>
                {canSeeNotices ? <th className={TH}>Notice</th> : null}
                <th className={TH}>
                  <span className="sr-only">Download</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {payslips.map((p) => {
                const doc = docs.get(p.id);
                return (
                  <tr
                    key={p.id}
                    className={cn("border-t border-line", selectableRowClass)}
                    data-testid="payslip-row"
                  >
                    <td className="px-3 py-3">
                      <RowCheckbox rowId={p.id} label={`Select ${p.workerName}`} />
                    </td>
                    <td className={TD}>
                      <span className="flex flex-col">
                        <span className="font-semibold">{p.workerName}</span>
                        <span className="text-xs text-fg-muted">
                          {[p.staffId, p.jobTitle].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </td>
                    <td className={TDN}>{naira(p.grossKobo)}</td>
                    <td className={cn(TDN, "font-semibold")}>{naira(p.netKobo)}</td>
                    <td className={TD}>
                      {doc?.madeAt ? (
                        <Status tone="done">Made {formatDateTime(doc.madeAt)}</Status>
                      ) : (
                        <Status tone="pending">{released ? "Not made yet" : "At release"}</Status>
                      )}
                    </td>
                    {canSeeNotices ? (
                      <td className={TD}>
                        {doc?.notified ? (
                          <Status tone="done">Told</Status>
                        ) : (
                          <Status tone="pending">Not yet</Status>
                        )}
                      </td>
                    ) : null}
                    <td className={cn(TD, "text-right")}>
                      {doc?.documentId ? (
                        <PayslipPdfButton payslipId={p.id} workerName={p.workerName} />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </RowSelection>
      <p className="m-0 text-[13px] text-fg-muted">
        Each PDF opens through a link that lasts 60 seconds, and every download is recorded. Bank
        accounts and RSA PINs show the last 4 digits only.
      </p>
    </>
  );
}

/** A run's payslips with their PDFs (slice 5.5): owner, hr and finance. */
export default function Page({ params }: PageProps<"/app/payroll/[id]/payslips">) {
  return (
    <RouteGate href="/app/payroll/[id]/payslips">
      <PayslipsPage params={params} />
    </RouteGate>
  );
}
