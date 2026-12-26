import { pageSay } from "@/server/identity/company-words";
import { hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { addDays, formatDate, formatDateTime } from "@/lib/dates";
import { formatDayCount, formatShiftCover } from "@/lib/leave/days";
import { MATERNITY_LEAVE_CODE, NURSING_BREAK_NOTE } from "@/lib/leave/maternity";
import { formatLeaveSpan, STATUS_LABELS, managerStatusTone } from "@/lib/leave/requests";
import { describeHrDecision } from "@/server/capabilities/leave-previews";
import {
  loadBalances,
  loadDayCount,
  loadLeaveRequest,
  previewHrDecision,
  type StepDecision,
} from "@/server/people/leave-data";
import { BARRED_APPROVAL_TEXT } from "@/lib/extra-approvals";
import {
  loadApprovalsBarred,
  loadLeaveExtraDecisions,
  loadLeaveWaitingFor,
} from "@/server/people/extra-approvals";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { CancelLeaveForm, DecideLeaveForm } from "../_components/leave-decision-forms";

export const metadata: Metadata = { title: "Leave request" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function StepLine({
  label,
  decision,
  waiting,
}: {
  label: string;
  decision: StepDecision | null;
  waiting: string;
}) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-line py-3 last:border-b-0">
      <span className="type-label text-fg-muted">{label}</span>
      {decision ? (
        <>
          <Status tone={decision.decision === "approved" ? "done" : "pending"}>
            {decision.decision === "approved" ? "Approved" : "Declined"}
            {decision.by ? ` by ${decision.by}` : ""}
            {decision.at ? ` · ${formatDateTime(decision.at)}` : ""}
          </Status>
          {decision.note ? <span className="text-sm">“{decision.note}”</span> : null}
        </>
      ) : (
        <span className="text-sm text-fg-muted">{waiting}</span>
      )}
    </div>
  );
}

async function RequestPage({ params }: { params: PageProps<"/app/leave/[requestId]">["params"] }) {
  const say = await pageSay();
  const [{ requestId }, ctx] = await Promise.all([params, peoplePageContext()]);
  if (!UUID.test(requestId)) notFound();
  const request = await loadLeaveRequest(ctx.supabase, ctx.organisationId, requestId);
  if (!request) notFound();

  const live = ["pending_line_manager", "pending_hr", "approved"].includes(request.status);
  const [count, balances, preview, typeCode] = await Promise.all([
    live
      ? loadDayCount(
          ctx.supabase,
          ctx.organisationId,
          request.workerId,
          request.leaveTypeId,
          request.startDate,
          request.endDate,
        )
      : Promise.resolve(null),
    hasAnyPack(ctx.access, ["owner", "super_admin", "admin", "hr", "line_manager"])
      ? loadBalances(ctx.supabase, ctx.organisationId, request.leaveYear, [request.workerId]).catch(
          () => [],
        )
      : Promise.resolve([]),
    request.canDecideStep2
      ? previewHrDecision(ctx.supabase, ctx.organisationId, {
          requestId: request.id,
          decision: "approved",
          note: null,
          certificateSeen: true,
        })
          .then((r) => describeHrDecision(r))
          .catch((error: unknown) => ({
            summary:
              error instanceof Error ? error.message : "This can't be approved as it stands.",
            changes: [],
          }))
      : Promise.resolve(null),
    // Slice LW.1: the leave type's code, for the maternity nursing-break note.
    ctx.supabase
      .from("leave_types")
      .select("code")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", request.leaveTypeId)
      .maybeSingle()
      .then(({ data }) => data?.code ?? null),
  ]);
  const maternity =
    typeCode === MATERNITY_LEAVE_CODE &&
    ["pending_line_manager", "pending_hr", "approved"].includes(request.status);
  const balance = balances.find((b) => b.leaveTypeId === request.leaveTypeId);
  const yours = request.canDecideStep1 || request.canDecideStep2;
  // Slice 4.2a: who the company's extra approval waits for.
  const extraWaiting = (
    await loadLeaveWaitingFor(ctx.supabase, ctx.organisationId, [request.id])
  ).get(request.id);
  const extraStep = (
    await loadLeaveExtraDecisions(ctx.supabase, ctx.organisationId, [request.id])
  ).get(request.id);
  const barred =
    yours &&
    (await loadApprovalsBarred(ctx.supabase, ctx.organisationId, "leave", [request.id])).has(
      request.id,
    );
  // Slice 3.3: a half day counts half of each date.
  const counted = (count?.days ?? 0) * (request.half ? 0.5 : 1);

  return (
    <>
      <PageHeader
        back={{ href: "/app/leave", label: "Leave" }}
        eyebrow={request.leaveTypeName}
        title={request.workerName}
        description={`${formatDayCount(request.days, request.counting)} · ${formatLeaveSpan(request.startDate, request.endDate, request.half)}`}
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <section
          aria-labelledby="details"
          className="flex flex-col gap-3 rounded-xl border border-line p-5"
        >
          <h2 id="details" className="m-0 type-h3">
            Request
          </h2>
          <dl className="m-0 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-0.5">
              <dt className="type-label text-fg-muted">Status</dt>
              <dd className="m-0">
                <Status tone={managerStatusTone(request.status, yours)}>
                  {STATUS_LABELS[request.status]}
                </Status>
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="type-label text-fg-muted">Staff ID</dt>
              <dd className="m-0 text-sm">{request.staffId}</dd>
            </div>
            {count ? (
              <div className="flex flex-col gap-0.5 sm:col-span-2">
                <dt className="type-label text-fg-muted">Counted now</dt>
                <dd className="m-0 text-sm" data-testid="leave-recount">
                  {formatDayCount(counted, request.counting)}. {formatShiftCover(count)}
                  {counted !== request.days
                    ? ` The request says ${request.days}; approving uses the new count.`
                    : ""}
                </dd>
              </div>
            ) : null}
            {balance ? (
              <div className="flex flex-col gap-0.5 sm:col-span-2">
                <dt className="type-label text-fg-muted">
                  {request.leaveTypeName} balance {request.leaveYear}
                </dt>
                <dd className="m-0 text-sm" data-testid="leave-balance">
                  {balance.balance} left of {balance.granted + balance.carried + balance.adjusted}
                  {balance.pending > 0 ? ` · ${balance.pending} waiting for a decision` : ""}
                </dd>
              </div>
            ) : null}
            {request.reason ? (
              <div className="flex flex-col gap-0.5 sm:col-span-2">
                <dt className="type-label text-fg-muted">Reason</dt>
                <dd className="m-0 text-sm">{request.reason}</dd>
              </div>
            ) : null}
            {request.needsCertificate ? (
              <div className="flex flex-col gap-0.5">
                <dt className="type-label text-fg-muted">Certificate</dt>
                <dd className="m-0 text-sm">{request.certificateSeen ? "Seen" : "Not seen yet"}</dd>
              </div>
            ) : null}
            {request.payBelowService ? (
              <div className="flex flex-col gap-0.5 sm:col-span-2">
                <dt className="type-label text-fg-muted">Pay</dt>
                <dd className="m-0 text-sm">
                  {say(
                    "The {worker}'s service is below what this leave's pay needs. The leave is allowed; payroll treats it as unpaid.",
                  )}
                </dd>
              </div>
            ) : null}
            {maternity ? (
              <div className="flex flex-col gap-0.5 sm:col-span-2">
                <dt className="type-label text-fg-muted">
                  Back on {formatDate(addDays(request.endDate, 1))}: nursing breaks
                </dt>
                <dd className="m-0 text-sm" data-testid="nursing-break-note">
                  {NURSING_BREAK_NOTE}
                </dd>
              </div>
            ) : null}
            {request.status === "cancelled" && request.cancelReason ? (
              <div className="flex flex-col gap-0.5 sm:col-span-2">
                <dt className="type-label text-fg-muted">Cancelled</dt>
                <dd className="m-0 text-sm">{request.cancelReason}</dd>
              </div>
            ) : null}
          </dl>
          <div className="flex flex-col">
            <StepLine
              label="Line manager"
              decision={request.lineManagerStep}
              waiting={
                request.status === "pending_line_manager"
                  ? request.hasLineManager
                    ? `Waiting for ${request.lineManagerName ?? "the line manager"}`
                    : "No line manager set: an owner, admin or ops manager decides"
                  : "Not decided"
              }
            />
            {extraStep ? (
              <StepLine label="Extra approval" decision={extraStep} waiting="Not decided" />
            ) : null}
            <StepLine
              label="HR"
              decision={request.hrStep}
              waiting={
                extraStep?.decision === "declined"
                  ? "Not decided"
                  : request.status === "pending_hr"
                    ? "Waiting for HR"
                    : "After the line manager"
              }
            />
          </div>
        </section>

        <div className="flex flex-col gap-4">
          {barred ? (
            <p
              data-testid="approval-barred"
              className="m-0 rounded-lg bg-surface px-3 py-2.5 text-sm font-medium"
            >
              {BARRED_APPROVAL_TEXT}
            </p>
          ) : null}
          {request.canDecideStep1 ? (
            <section
              aria-labelledby="decide1"
              className="flex flex-col gap-3 rounded-xl border border-foreground p-5"
            >
              <h2 id="decide1" className="m-0 type-h3">
                Your decision
              </h2>
              <p className="m-0 text-sm text-fg-muted">
                You decide first. HR decides after you; the balance drops when HR approves.
              </p>
              <DecideLeaveForm
                step="line_manager"
                approveWaits={barred}
                requestId={request.id}
                needsCertificate={request.needsCertificate}
                certificateSeen={request.certificateSeen}
              />
            </section>
          ) : null}
          {extraWaiting ? (
            <p
              data-testid="extra-waiting"
              className="m-0 rounded-lg bg-surface px-3 py-2.5 text-sm font-medium"
            >
              HR can approve after {extraWaiting} has approved.
            </p>
          ) : null}
          {request.canDecideStep2 ? (
            <section
              aria-labelledby="decide2"
              className="flex flex-col gap-3 rounded-xl border border-foreground p-5"
            >
              <h2 id="decide2" className="m-0 type-h3">
                HR decision
              </h2>
              {preview ? (
                <div
                  data-testid="hr-preview"
                  className="flex flex-col gap-2 rounded-lg bg-surface px-3 py-2.5 text-sm"
                >
                  <p className="m-0 font-medium">{preview.summary}</p>
                  {preview.changes.map((c) => (
                    <p key={c.label} className="m-0 text-fg-muted">
                      {c.label}: {c.before ? `${c.before} → ` : ""}
                      {c.after}
                    </p>
                  ))}
                </div>
              ) : null}
              <DecideLeaveForm
                step="hr"
                approveWaits={barred || extraWaiting !== undefined}
                requestId={request.id}
                needsCertificate={request.needsCertificate}
                certificateSeen={request.certificateSeen}
              />
            </section>
          ) : null}
          {request.canCancel ? (
            <section
              aria-labelledby="cancel"
              className="flex flex-col gap-3 rounded-xl border border-line p-5"
            >
              <h2 id="cancel" className="m-0 type-h3">
                Cancel
              </h2>
              <CancelLeaveForm requestId={request.id} approved={request.status === "approved"} />
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}

export default function Page({ params }: PageProps<"/app/leave/[requestId]">) {
  return (
    <RouteGate href="/app/leave/[id]">
      <RequestPage params={params} />
    </RouteGate>
  );
}
