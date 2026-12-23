import { pageSay } from "@/server/identity/company-words";
import { titleInWords } from "@/server/identity/company-words";
import { Pencil } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Suspense } from "react";

import {
  canSeeArea,
  billingOff,
  hasOnlyPacks,
  hasAnyPack,
  projectsOff,
  type Access,
} from "@/lib/access";
import { BackLink } from "@/components/back-link";
import { DataTable, type Column } from "@/components/data-table";
import { NameCheckStatus, TestLookupBadge } from "@/components/name-check";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { WorkerAvatar } from "@/components/worker-avatar";
import { matchPersonName } from "@/lib/bank-name-match";
import { bankFromName } from "@/lib/banks";
import { addDays, firstOfNextMonth, formatDate, formatDateTime } from "@/lib/dates";
import { DEFAULT_REPLY_DAYS, replyByRange, summariseQueries } from "@/lib/queries";
import { maskAccount, maskRsaPin, ninStatus } from "@/lib/mask";
import { formatNaira, koboToMajorString, type Kobo } from "@/lib/money";
import {
  EMPLOYMENT_TYPE_LABELS,
  WORKER_CATEGORY_LABELS,
  WORKER_CATEGORY_NOTE,
  PAY_PERIOD,
  PAY_TYPE_LABELS,
  currentPayVersion,
  payHeadline,
  payVersionState,
} from "@/lib/people";
import type { SignInCredential } from "@/lib/pin-lockout";
import { type ManagerRole, type Role } from "@/lib/roles";
import { loadPayRateEarliestStart } from "@/server/payroll/run-data";
import { sendAppliedBankChangeNotices } from "@/server/people/bank-change-notices";
import {
  applyDueBankChanges,
  canViewBankChanges,
  loadBankChangeViewer,
  loadBankChanges,
  type BankChangeView,
  type BankChangeViewer,
} from "@/server/people/bank-changes";
import { loadChangeRequests, type ChangeRequestView } from "@/server/people/change-requests";
import type { PayRateVersion } from "@/server/people/pay-rates";
import { loadWorkerProfile, type WorkerProfile } from "@/server/people/people-data";
import { HR_FILE_READERS, loadWorkerQueries, type QueryView } from "@/server/people/queries";
import { peoplePageContext, type PeoplePageContext } from "@/server/people/page-context";
import {
  PROBATION_DECIDERS,
  PROBATION_NOTE_READERS,
  PROBATION_READERS,
  loadWorkerProbation,
} from "@/server/people/probation";
import { canSeePii } from "@/server/people/pii-access";
import {
  NEW_PIN_ROLES,
  SIGN_IN_UNLOCKERS,
  loadSignInCredential,
} from "@/server/people/sign-in-status";
import {
  isStaffIdCorrector,
  loadStaffIdCorrections,
  type StaffIdCorrectionView,
} from "@/server/people/staff-id-corrections";

import { RemovePhotoForm } from "@/components/profile-photo";
import { removeWorkerPhotoAction } from "@/server/people/profile-photo-actions";
import { PHOTO_REMOVERS, loadPeoplePhotos } from "@/server/people/profile-photos";
import { RouteGate } from "../../_shell/slots";
import { BankChangeCard } from "../_components/bank-change-card";
import { BankChangeRequestForm, CheckBankDetails } from "../_components/bank-change-forms";
import { CancelPayButton } from "../_components/cancel-pay-button";
import { ChangeRequestCard } from "../_components/change-request-card";
import { DetailList, NotSet, Section } from "../_components/display";
import { PayExclusionSection } from "../_components/pay-exclusion-section";
import { TaxReliefsSection } from "../_components/tax-reliefs";
import { EndEmploymentForm } from "../_components/end-employment-form";
import { DEFAULT_PROBATION_NOTICE_DAYS } from "@/lib/offboarding/presets";
import { probationNoticeDaysOn } from "@/server/people/offboarding";
import { HrFileQueries } from "../_components/hr-file";
import { AttendanceSection } from "../_components/attendance-section";
import { CertificatesSection } from "../_components/certificates-section";
import { IdCardSection } from "../_components/id-card-section";
import { DetailsSection } from "../_components/details-section";
import { ClockLinkSection } from "../_components/clock-link-section";
import { RotationSection } from "../_components/rotation-section";
import { DataRequestSection } from "../_components/data-request-section";
import { HrFileLeave } from "../_components/hr-file-leave";
import { PayChangeForm } from "../_components/pay-change-form";
import { ProbationPanel } from "../_components/probation-panel";
import { RevealValue } from "../_components/reveal-value";
import { SignInPanel } from "../_components/sign-in-panel";
import { StaffIdCorrectionCard, type StaffIdViewer } from "../_components/staff-id-correction-card";
import { StaffIdCorrectionForm } from "../_components/staff-id-forms";

export const generateMetadata = titleInWords("{Employee}");

/** Roles that see the worker's phone sign-in status (RLS narrows line managers to reportees). */
const SIGN_IN_VIEWERS: readonly ManagerRole[] = SIGN_IN_UNLOCKERS;

const has = (roles: readonly Role[], who: Access | Role) => hasAnyPack(who, roles);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function money(kobo: Kobo | null): string | null {
  return kobo === null ? null : formatNaira(kobo);
}

function payBreakdown(rate: PayRateVersion): string {
  if (rate.payType !== "monthly")
    return `${formatNaira(payHeadline(rate))} ${PAY_PERIOD[rate.payType]}`;
  const parts = [`${formatNaira(rate.basic ?? 0n)} basic`];
  if (rate.housing) parts.push(`${formatNaira(rate.housing)} housing`);
  if (rate.transport) parts.push(`${formatNaira(rate.transport)} transport`);
  if (rate.otherAllowances) parts.push(`${formatNaira(rate.otherAllowances)} other`);
  return parts.join(" + ");
}

function PayHistory({
  versions,
  today,
  canEdit,
}: {
  versions: PayRateVersion[];
  today: string;
  canEdit: boolean;
}) {
  const latestId = versions.at(-1)?.id;
  const columns: Column<PayRateVersion>[] = [
    { key: "from", header: "From", cell: (v) => formatDate(v.effectiveFrom) },
    {
      key: "to",
      header: "To",
      cell: (v) => (v.effectiveTo ? formatDate(v.effectiveTo) : <NotSet>Open</NotSet>),
    },
    { key: "type", header: "Pay type", cell: (v) => PAY_TYPE_LABELS[v.payType] },
    {
      key: "amount",
      header: "Amount",
      kind: "money",
      cell: (v) => `${formatNaira(payHeadline(v))} ${PAY_PERIOD[v.payType]}`,
    },
    {
      key: "detail",
      header: "Made up of",
      className: "min-w-56 whitespace-normal",
      cell: (v) => payBreakdown(v),
    },
    {
      key: "state",
      header: "Status",
      cell: (v) => {
        const state = payVersionState(v, today);
        if (state === "current") return <Status tone="done">Current</Status>;
        if (state === "scheduled") {
          return (
            <span className="inline-flex flex-wrap items-center gap-2">
              <Status tone="pending">Scheduled</Status>
              {canEdit && v.id === latestId ? (
                <CancelPayButton
                  payRateId={v.id}
                  label={`Cancel pay change from ${formatDate(v.effectiveFrom)}`}
                />
              ) : null}
            </span>
          );
        }
        return <span className="text-fg-muted">Ended</span>;
      },
    },
  ];
  return (
    <DataTable
      caption="Pay history"
      columns={columns}
      rows={[...versions].reverse()}
      getRowId={(v) => v.id}
      className="pay-history"
    />
  );
}

function amountsForForm(rate: PayRateVersion | null): Partial<Record<string, string>> {
  if (!rate) return {};
  const str = (kobo: Kobo | null) => (kobo === null ? undefined : koboToMajorString(kobo));
  return {
    basic: str(rate.basic),
    housing: str(rate.housing),
    transport: str(rate.transport),
    otherAllowances: str(rate.otherAllowances),
    dailyRate: str(rate.dailyRate),
    hourlyRate: str(rate.hourlyRate),
  };
}

async function Profile({
  worker,
  ctx,
  bankChanges,
  viewer,
  changeRequests,
  credential,
  corrections,
  staffIdViewer,
  queries,
  payFloor,
  probation,
  probationNoticeDays,
  photo,
}: {
  worker: WorkerProfile;
  ctx: Awaited<ReturnType<typeof peoplePageContext>>;
  /** This worker's bank-detail changes, newest first (empty for roles that can't see them). */
  bankChanges: BankChangeView[];
  viewer: BankChangeViewer;
  /** Changes the employee asked for from the worker app (empty for roles that can't see them). */
  changeRequests: ChangeRequestView[];
  /** The worker's phone login, for roles that see it (null otherwise or when none). */
  credential: SignInCredential | null;
  /** Staff ID corrections for this worker, newest first (owner, admin and hr only). */
  corrections: StaffIdCorrectionView[];
  staffIdViewer: StaffIdViewer;
  /** The HR file's queries, or null for roles that don't see the HR file. */
  queries: QueryView[] | null;
  /** The earliest start for a new pay version (decision 17), or null for "today". */
  payFloor: string | null;
  /** Slice L2.18: their probation, for owner, admin and HR; null when none. */
  probation: Awaited<ReturnType<typeof loadWorkerProbation>>;
  /** Slice L2.14: the company's notice during probation (offboarding preset A's first band). */
  probationNoticeDays: number;
  /** Their profile picture, a short-lived link. */
  photo: string | null;
}) {
  const say = await pageSay();
  const { today, canEdit, canSeePay, canEditPay, access } = ctx;
  const active = worker.status === "active";
  // Line managers see their own reportees (slice 1.11): job, contact and sign-in, no pay.
  const limited = hasOnlyPacks(access, ["line_manager"]);
  // Slice 12.0: people map to projects of their site's client, so both parts must be on.
  const showProjects = !billingOff(access) && !projectsOff(access);
  const pendingCorrection = corrections.find((c) => c.status === "pending") ?? null;
  const current = currentPayVersion(worker.payRates, today);
  const latest = worker.payRates.at(-1) ?? null;
  // A new version starts after the latest one, and never before the floor: today until payroll
  // posts, then back to the day after the latest posted pay period (Phase 1 decision 17).
  const floor = payFloor ?? today;
  const minFrom =
    latest && latest.effectiveFrom >= floor ? addDays(latest.effectiveFrom, 1) : floor;
  const nextMonth = firstOfNextMonth(today);
  const defaultFrom = nextMonth > minFrom ? nextMonth : minFrom;

  return (
    <>
      <div className="flex flex-col gap-4">
        {limited ? null : <BackLink href="/app/people" label="People" className="-my-2" />}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-start gap-4 sm:items-center">
            <WorkerAvatar workerId={worker.id} name={worker.name} photo={photo} size={56} />
            <div className="flex min-w-0 flex-col gap-1">
              <h1 className="m-0 type-h1 break-words">{worker.name}</h1>
              <p className="m-0 type-body-lg text-fg-muted" data-testid="worker-staff-id">
                {worker.jobTitle ? `${worker.jobTitle} · ` : ""}
                {worker.staffId}
              </p>
              {/* Somebody else's picture: removed with a reason they see, never added. */}
              {photo &&
              has(PHOTO_REMOVERS, access) &&
              canSeeArea(access, "people") &&
              !staffIdViewer.ownWorkerIds.includes(worker.id) ? (
                <RemovePhotoForm
                  field="workerId"
                  id={worker.id}
                  name={worker.name}
                  action={removeWorkerPhotoAction}
                />
              ) : null}
            </div>
          </div>
          {canEdit && active ? (
            <Button asChild variant="outline" className="h-10 rounded-lg">
              <Link href={`/app/people/${worker.id}/edit`}>
                <Pencil strokeWidth={1.75} aria-hidden />
                Edit details
              </Link>
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {active ? (
            <Status tone="done">Active</Status>
          ) : (
            <Status tone="pending">
              Left on {worker.endDate ? formatDate(worker.endDate) : "an earlier date"}
            </Status>
          )}
          {worker.mapped ? (
            <Status tone="done">Mapped</Status>
          ) : (
            <Status tone="pending" className="font-semibold">
              Not mapped yet
            </Status>
          )}
          {worker.needsPayDetails && !limited ? (
            <Status tone="action">Needs pay details before payroll</Status>
          ) : null}
          {worker.supervisorClockIn ? <Status tone="pending">Supervisor clock-in</Status> : null}
        </div>
      </div>

      {/* Slice 11.11: the employee fills in their own details; what is missing starts ticked. */}
      <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
        <DetailsSection
          ctx={ctx}
          workerId={worker.id}
          hasEmail={Boolean(worker.email)}
          active={active}
          self={staffIdViewer.ownWorkerIds.includes(worker.id)}
        />
      </Suspense>

      {changeRequests.length > 0 ? (
        <Section
          id="change-requests"
          title={say("Requests from the {employee}")}
          description="Sent from the worker app. Change the record yourself, then mark the request done or decline it."
        >
          {changeRequests.map((request) => (
            <ChangeRequestCard key={request.id} request={request} canResolve={canEdit} />
          ))}
        </Section>
      ) : null}

      <Section id="job" title="Job and mapping">
        <DetailList
          items={[
            { label: "Department", value: worker.departmentName },
            // Slice 12.6: only when it sits under another department.
            ...(worker.departmentParent
              ? [{ label: "Under", value: worker.departmentParent }]
              : []),
            { label: "Line manager", value: worker.lineManagerName },
            { label: say("{Site}"), value: worker.siteNames.join(", ") },
            ...(showProjects ? [{ label: "Projects", value: worker.projectNames.join(", ") }] : []),
            { label: "Employment type", value: EMPLOYMENT_TYPE_LABELS[worker.employmentType] },
            ...(worker.category
              ? [{ label: "Category", value: WORKER_CATEGORY_LABELS[worker.category] }]
              : []),
            { label: "Start date", value: formatDate(worker.startDate) },
            ...(worker.endDate ? [{ label: "End date", value: formatDate(worker.endDate) }] : []),
          ]}
        />
        {canEdit && active ? (
          <Link href={`/app/people?map=${worker.id}`} className="w-fit text-sm">
            {say("Change department, line manager or {site}")}
          </Link>
        ) : null}
        {worker.category ? (
          <p className="m-0 text-sm text-fg-muted">Category: {WORKER_CATEGORY_NOTE}</p>
        ) : null}
      </Section>

      <Suspense fallback={null}>
        <IdCardSection ctx={ctx} workerId={worker.id} name={worker.name} />
      </Suspense>

      <Section id="contact" title="Identity and contact">
        <DetailList
          items={[
            { label: "Staff ID", value: worker.staffId, testId: "staff-id" },
            { label: "Phone", value: worker.phone },
            { label: "Email", value: worker.email },
          ]}
        />
        {corrections.map((correction) => (
          <StaffIdCorrectionCard
            key={correction.id}
            correction={correction}
            viewer={staffIdViewer}
            showWorker={false}
          />
        ))}
        {canEdit && active && !pendingCorrection ? (
          <StaffIdCorrectionForm workerId={worker.id} currentStaffId={worker.staffId} />
        ) : null}
      </Section>

      {probation ? (
        <ProbationPanel
          probation={probation}
          today={today}
          probationNoticeDays={probationNoticeDays}
          canDecide={has(PROBATION_DECIDERS, access)}
          self={staffIdViewer.ownWorkerIds.includes(worker.id)}
        />
      ) : null}

      {has(SIGN_IN_VIEWERS, access) ? (
        <Section
          id="sign-in"
          title="Phone sign-in"
          description="Company code, staff ID and a 6-digit PIN."
        >
          <SignInPanel
            workerId={worker.id}
            credential={credential}
            canUnlock={active && has(SIGN_IN_UNLOCKERS, access)}
            canSendInvite={active && has(NEW_PIN_ROLES, access)}
            now={new Date()}
          />
        </Section>
      ) : null}

      <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
        <ClockLinkSection ctx={ctx} workerId={worker.id} firstName={worker.firstName} />
      </Suspense>

      <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
        <AttendanceSection
          ctx={ctx}
          workerId={worker.id}
          name={worker.name}
          own={staffIdViewer.ownWorkerIds.includes(worker.id)}
          workerActive={worker.status !== "ended"}
        />
      </Suspense>

      <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
        <CertificatesSection
          ctx={ctx}
          workerId={worker.id}
          workerActive={worker.status !== "ended"}
        />
      </Suspense>

      <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
        <RotationSection
          ctx={ctx}
          workerId={worker.id}
          workerActive={worker.status !== "ended"}
          self={staffIdViewer.ownWorkerIds.includes(worker.id)}
        />
      </Suspense>

      <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
        <DataRequestSection ctx={ctx} workerId={worker.id} />
      </Suspense>

      {queries ? (
        <HrFileSection
          worker={worker}
          queries={queries}
          today={today}
          viewerUserId={ctx.userId}
          self={staffIdViewer.ownWorkerIds.includes(worker.id)}
          supabase={ctx.supabase}
          organisationId={ctx.organisationId}
          leaveShown={canSeeArea(access, "leave")}
        />
      ) : null}

      {limited ? null : (
        <>
          {/* Owner decision, 23 Nov 2026: pay amounts for owner, hr and finance only. */}
          {canSeePay ? (
            <Section
              id="pay"
              title="Pay"
              description="Each change is a dated version. Versions already in force are never edited."
            >
              {worker.payRates.length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">
                  {say("No pay on record yet. Payroll skips this {employee} until pay is added.")}
                </p>
              ) : (
                <>
                  <DetailList
                    items={[
                      {
                        label: "Current pay",
                        value: current
                          ? `${formatNaira(payHeadline(current))} ${PAY_PERIOD[current.payType]}`
                          : "None in force today",
                        testId: "current-pay",
                      },
                      {
                        label: "Pay type",
                        value: current ? PAY_TYPE_LABELS[current.payType] : null,
                      },
                      {
                        label: "In force since",
                        value: current ? formatDate(current.effectiveFrom) : null,
                      },
                    ]}
                  />
                  <PayHistory
                    versions={worker.payRates}
                    today={today}
                    canEdit={canEditPay && active}
                  />
                </>
              )}
              {canEditPay && active ? (
                <PayChangeForm
                  workerId={worker.id}
                  defaultPayType={(current ?? latest)?.payType ?? "monthly"}
                  defaultAmounts={amountsForForm(current ?? latest)}
                  defaultFrom={
                    worker.payRates.length === 0 && worker.startDate > today
                      ? worker.startDate
                      : defaultFrom
                  }
                  minFrom={worker.payRates.length === 0 ? worker.startDate : minFrom}
                />
              ) : null}
            </Section>
          ) : null}

          {/* Slice 12.4: whether pay runs include them (owner, hr, finance with Payroll shown). */}
          {canSeePay ? (
            <Suspense
              fallback={<p className="m-0 text-sm text-fg-muted">Loading pay run details…</p>}
            >
              <PayExclusionSection
                ctx={ctx}
                workerId={worker.id}
                own={staffIdViewer.ownWorkerIds.includes(worker.id)}
                leftBefore={worker.endDate}
              />
            </Suspense>
          ) : null}

          {/* Slice 5.9a: opening balance, reliefs with proof, NHF number (owner, hr, finance). */}
          {canSeePay ? (
            <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading tax records…</p>}>
              <TaxReliefsSection workerId={worker.id} ctx={ctx} active={active} />
            </Suspense>
          ) : null}

          <Section
            id="bank"
            title="Bank details"
            description="Changes need a second person to approve, then wait 72 hours before payouts use them."
            actions={
              canViewBankChanges(access) ? (
                <Link href="/app/people/approvals" className="text-sm">
                  All bank changes
                </Link>
              ) : null
            }
          >
            <DetailList
              items={[
                { label: "Bank", value: worker.bankName },
                { label: "Account name", value: worker.accountName },
                {
                  label: "Account number",
                  value: worker.bankAccountLast4 ? (
                    <RevealValue
                      workerId={worker.id}
                      field="bank_account"
                      masked={maskAccount(worker.bankAccountLast4)}
                      canReveal={canSeePii(access, "bank_account")}
                      testId="bank-account"
                    />
                  ) : null,
                },
                ...(worker.bankAccountLast4
                  ? [
                      {
                        label: "Account name check",
                        value: <BankCheckSummary worker={worker} />,
                      },
                    ]
                  : []),
              ]}
            />
            {canEdit && active && worker.bankAccountLast4 ? (
              <CheckBankDetails
                workerId={worker.id}
                defaultBankCode={worker.bankCode ?? bankFromName(worker.bankName)?.code ?? ""}
                bankFixed={worker.bankCode !== null}
              />
            ) : null}
            {bankChanges.map((change) => (
              <BankChangeCard key={change.id} change={change} viewer={viewer} showWorker={false} />
            ))}
            {canEdit && active ? (
              bankChanges.some((c) => c.status === "pending" || c.status === "approved") ? (
                <p className="m-0 text-sm text-fg-muted">
                  A new change can be raised once this one is applied, rejected or withdrawn.
                </p>
              ) : (
                <BankChangeRequestForm workerId={worker.id} />
              )
            ) : null}
          </Section>

          <Section id="tax-pension" title="Tax and pension">
            <DetailList
              items={[
                {
                  label: "NIN",
                  value: worker.ninOnFile ? (
                    <span className="inline-flex flex-wrap items-center gap-x-3">
                      <span>{ninStatus(true)}</span>
                      {canSeePii(access, "nin") ? (
                        <RevealValue
                          workerId={worker.id}
                          field="nin"
                          masked=""
                          canReveal
                          testId="nin"
                        />
                      ) : null}
                    </span>
                  ) : (
                    ninStatus(false)
                  ),
                },
                { label: "TIN", value: worker.tin },
                { label: "Tax state", value: worker.taxState },
                { label: "Pension fund (PFA)", value: worker.pfaName },
                {
                  label: "RSA PIN",
                  value: worker.rsaPinOnFile ? (
                    <RevealValue
                      workerId={worker.id}
                      field="rsa_pin"
                      masked={maskRsaPin(worker.rsaPinLast4) || "On file"}
                      canReveal={canSeePii(access, "rsa_pin")}
                      testId="rsa-pin"
                    />
                  ) : null,
                },
                { label: "National Housing Fund", value: worker.nhfOptIn ? "Contributes" : "No" },
                { label: "Annual rent declared", value: money(worker.annualRentDeclared) },
              ]}
            />
          </Section>

          <Section id="next-of-kin" title="Next of kin">
            <DetailList
              items={[
                { label: "Name", value: worker.nextOfKinName },
                { label: "Phone", value: worker.nextOfKinPhone },
              ]}
            />
          </Section>
        </>
      )}

      {canEdit && active && probation && !probation.decision ? (
        // Security review M1: an undecided probation ends through its own decision (MLOB7).
        <Section id="end" title="End employment">
          <p className="m-0 text-sm">
            They are on probation with no decision yet. End their employment under{" "}
            <a href="#probation" className="underline">
              Probation
            </a>
            , so the decision is recorded.
          </p>
        </Section>
      ) : canEdit && active ? (
        <Section
          id="end"
          title="End employment"
          description="Closes their assignments on the last working day. The record and pay history stay."
        >
          <EndEmploymentForm
            workerId={worker.id}
            today={today}
            startDate={worker.startDate}
            probationNoticeDays={probationNoticeDays}
          />
        </Section>
      ) : null}

      <p className="m-0 text-xs text-fg-muted">
        You are viewing as {access.label}.{" "}
        {canSeePii(access, "bank_account") || canSeePii(access, "nin")
          ? "Showing personal data in full is recorded in the audit log."
          : "Personal data is masked for your role."}
      </p>
    </>
  );
}

async function WorkerPage({ params }: { params: PageProps<"/app/people/[id]">["params"] }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const ctx = await peoplePageContext();
  // A change whose 72-hour hold has ended takes effect before the bank details are shown.
  await applyDueBankChanges(ctx.supabase, ctx.organisationId);
  // And the worker hears about it now, not at the next daily cron run.
  after(() => sendAppliedBankChangeNotices(ctx.organisationId));
  // A line manager loads only what their page shows: no bank, tax, pension or next of kin.
  const worker = await loadWorkerProfile(ctx.supabase, ctx.organisationId, id, ctx.today, {
    viewer: hasOnlyPacks(ctx.access, ["line_manager"]) ? "line_manager" : "manager",
    seePay: ctx.canSeePay,
  });
  if (!worker) notFound();
  const [bankChanges, viewer, changeRequests, credential, corrections] = await Promise.all([
    canViewBankChanges(ctx.access)
      ? loadBankChanges(ctx.supabase, ctx.organisationId, { workerId: id, limit: 5 })
      : Promise.resolve([]),
    loadBankChangeViewer(
      ctx.supabase,
      ctx.organisationId,
      ctx.userId,
      ctx.access,
      canSeePii(ctx.access, "bank_account"),
    ),
    ctx.canEdit ? loadChangeRequests(ctx.supabase, ctx.organisationId, id) : Promise.resolve([]),
    has(SIGN_IN_VIEWERS, ctx.access)
      ? loadSignInCredential(ctx.supabase, ctx.organisationId, id)
      : Promise.resolve(null),
    isStaffIdCorrector(ctx.access)
      ? loadStaffIdCorrections(ctx.supabase, ctx.organisationId, { workerId: id, limit: 10 })
      : Promise.resolve([]),
  ]);
  // The HR file (slice 4.6): RLS gives a line manager only their current reportees' queries
  // and the ones they raised.
  const [queries, payFloor, probation, offboarding] = await Promise.all([
    has(HR_FILE_READERS, ctx.access)
      ? loadWorkerQueries(ctx.supabase, ctx.organisationId, id)
      : Promise.resolve(null),
    ctx.canEditPay
      ? loadPayRateEarliestStart(ctx.supabase, ctx.organisationId)
      : Promise.resolve(null),
    // Slice L2.18: owner, admin and HR read probations (the database's own read policy); the
    // decisions' notes only for owner and HR (security review L3).
    has(PROBATION_READERS, ctx.access)
      ? loadWorkerProbation(
          ctx.supabase,
          ctx.organisationId,
          id,
          ctx.today,
          has(PROBATION_NOTE_READERS, ctx.access),
        )
      : Promise.resolve(null),
    // Slice L2.14: preset A's notice during probation, for those who end employment.
    ctx.canEdit
      ? probationNoticeDaysOn(ctx.supabase, ctx.organisationId, ctx.today)
      : Promise.resolve({ policyId: null, days: DEFAULT_PROBATION_NOTICE_DAYS }),
  ]);
  const photo =
    (await loadPeoplePhotos(ctx.supabase, ctx.organisationId, { workerIds: [id] })).workers.get(
      id,
    ) ?? null;
  return (
    <Profile
      photo={photo}
      worker={worker}
      ctx={ctx}
      bankChanges={bankChanges}
      viewer={viewer}
      changeRequests={changeRequests}
      credential={credential}
      corrections={corrections}
      staffIdViewer={{
        userId: ctx.userId,
        canDecide: isStaffIdCorrector(ctx.access),
        ownWorkerIds: viewer.ownWorkerIds,
      }}
      queries={queries}
      payFloor={payFloor}
      probation={probation}
      probationNoticeDays={offboarding.days}
    />
  );
}

/**
 * The HR file (slice 4.6, owner decision 10): queries with their replies, leave history and
 * balance (slice 4.4), and timesheet exception counts with slices 4.2 and 4.3, in the
 * placeholders below. A section of the person page, not a sub-route, so line managers keep
 * exactly the two People routes they may open (tests/unit/nav.test.ts).
 */

function HrFileSection({
  worker,
  queries,
  today,
  viewerUserId,
  self,
  supabase,
  organisationId,
  leaveShown,
}: {
  supabase: PeoplePageContext["supabase"];
  organisationId: string;
  leaveShown: boolean;
  worker: WorkerProfile;
  queries: QueryView[];
  today: string;
  viewerUserId: string;
  /** The viewer's own worker record: no raising or closing queries about yourself. */
  self: boolean;
}) {
  const counts = summariseQueries(queries, today);
  const range = replyByRange(today);
  const parts = [`${counts.total} ${counts.total === 1 ? "query" : "queries"}`];
  if (counts.open > 0) parts.push(`${counts.open} open`);
  if (counts.overdue > 0) parts.push(`${counts.overdue} overdue`);
  return (
    <Section
      id="hr-file"
      title="HR file"
      description={`${parts.join(" · ")}. Kept for the record: queries are never deleted, only closed or withdrawn.`}
    >
      <HrFileQueries
        queries={queries}
        today={today}
        viewerUserId={viewerUserId}
        canRaise={!self && worker.status === "active"}
        canAct={!self}
        workerId={worker.id}
        workerName={worker.name}
        replyBy={{ ...range, default: addDays(today, DEFAULT_REPLY_DAYS) }}
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-3">
        <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
          <HrFileLeave
            supabase={supabase}
            organisationId={organisationId}
            workerId={worker.id}
            today={today}
            leaveShown={leaveShown}
          />
        </Suspense>
      </div>
    </Section>
  );
}

/** The last bank check of the details on file, compared with the employee's name now. */
function BankCheckSummary({ worker }: { worker: WorkerProfile }) {
  if (!worker.bankCheck) {
    return (
      <span className="flex flex-col gap-1">
        <NameCheckStatus status="not_checked" />
        <span className="text-xs text-fg-muted">
          Saved without a check with the bank (for example, imported).
        </span>
      </span>
    );
  }
  const check = matchPersonName(worker.bankCheck.accountName, worker);
  return (
    <span className="flex flex-col gap-1" data-testid="worker-bank-check">
      <span className="flex flex-wrap items-center gap-2">
        <NameCheckStatus status={check.result} />
        {worker.bankCheck.test ? <TestLookupBadge /> : null}
      </span>
      <span className="text-xs text-fg-muted">
        The bank gave {worker.bankCheck.accountName} on {formatDateTime(worker.bankCheck.at)}.
      </span>
    </span>
  );
}

export default function Page({ params }: PageProps<"/app/people/[id]">) {
  return (
    <RouteGate href="/app/people/[id]">
      <WorkerPage params={params} />
    </RouteGate>
  );
}
