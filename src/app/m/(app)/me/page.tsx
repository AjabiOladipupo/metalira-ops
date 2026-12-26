import { workerPageMessages } from "@/server/identity/company-words";
import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { cache, Suspense } from "react";

import { Illustration } from "@/components/illustration";
import { ProfilePhotoEditor } from "@/components/profile-photo";
import { Status, type StatusTone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { WorkerAvatar } from "@/components/worker-avatar";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import { maskAccount } from "@/lib/mask";
import { workerMessages } from "@/lib/messages/worker";
import { withoutOverhead } from "@/lib/office-sites";
import { ownFieldText } from "@/lib/own-fields";
import { myProfileSections, type ProfileSection } from "@/lib/worker-profile";
import type { WorkerChangeRequestStatus } from "@/lib/worker-requests";
import { workerPageAlerts } from "@/server/alerts/page";
import { signOutWorker } from "@/server/identity/worker-actions";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { getStaffParts } from "@/server/identity/staff-parts";
import type { BankChangeStatus } from "@/server/people/bank-changes";
import { loadExpenseState } from "@/server/people/expenses";
import { loadMyOwnFields } from "@/server/people/own-fields";
import { loadMyPhotoForPage } from "@/server/people/profile-photo-page";
import {
  readWorkerPhotoNoticeAction,
  removeWorkerOwnPhotoAction,
  saveWorkerPhotoAction,
} from "@/server/people/profile-photo-actions";
import { loadMyProfile, type MyBankChange, type MyChangeRequest } from "@/server/people/my-profile";
import { isQueryOpen } from "@/lib/queries";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadMyQueries } from "@/server/people/queries";
import { loadMyDataRequest } from "@/server/data-export/requests";
import { workerLiraMessages } from "@/lib/messages/worker-lira";
import { workerPageBrief } from "@/server/brief/page";
import { loadWorkerLiraOwnState } from "@/server/lira/worker/status";

import { WorkerSignOutForm } from "../../_components/offline/sign-out-form";
import { WorkerTopBar } from "../../_components/worker-top-bar";
import { DataRequestForm } from "./data-request-form";
import { MeTabs } from "./me-tabs";

export const metadata: Metadata = { title: "Me" };

/** The Lagos calendar day of a moment, as "14 Nov 2026". */
const sentDate = (at: string) => formatDate(lagosToday(new Date(at)));

async function Rows({ section }: { section: ProfileSection }) {
  const copy = (await workerPageMessages()).me;
  return (
    <section aria-labelledby={`me-${section.id}`} className="flex flex-col">
      <h2 id={`me-${section.id}`} className="m-0 mb-0.5 type-label text-fg-muted">
        {section.title}
      </h2>
      <dl className="m-0">
        {section.rows.map((row) => (
          <div
            key={row.label}
            className="flex justify-between gap-3 border-b border-line py-2.5 text-[15px]"
          >
            <dt className="shrink-0 text-fg-muted">{row.label}</dt>
            <dd
              className={
                row.value
                  ? "m-0 min-w-0 text-right font-medium break-words"
                  : "m-0 text-right text-fg-muted"
              }
              data-testid={row.testId}
            >
              {row.value ?? copy.notSet}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const BANK_TONE: Record<BankChangeStatus, StatusTone | null> = {
  pending: "pending",
  approved: "partial",
  applied: "done",
  rejected: null,
  cancelled: null,
};

function bankStatusText(change: MyBankChange): string {
  if (change.status === "approved") {
    return workerMessages.me.bankStatus.approved(
      change.appliesAfter ? formatDateTime(change.appliesAfter) : sentDate(change.createdAt),
    );
  }
  return workerMessages.me.bankStatus[change.status];
}

const REQUEST_TONE: Record<WorkerChangeRequestStatus, StatusTone | null> = {
  open: "pending",
  done: "done",
  declined: null,
};

function StatusLine({ tone, text }: { tone: StatusTone | null; text: string }) {
  return tone ? (
    <Status tone={tone} className="whitespace-normal">
      {text}
    </Status>
  ) : (
    <span className="text-sm text-fg-muted">{text}</span>
  );
}

async function Requests({
  bankChanges,
  requests,
}: {
  bankChanges: MyBankChange[];
  requests: MyChangeRequest[];
}) {
  const copy = (await workerPageMessages()).me;
  const topics = (await workerPageMessages()).change.topics;
  if (bankChanges.length === 0 && requests.length === 0) {
    return (
      <section
        aria-labelledby="me-requests"
        data-testid="my-requests-empty"
        className="flex items-center gap-3 rounded-xl border border-dashed border-line px-4 py-3"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 id="me-requests" className="m-0 type-label text-fg-muted">
            {copy.requests}
          </h2>
          <p className="m-0 text-sm text-fg-muted">{copy.noRequests}</p>
        </div>
        <Illustration name="worker-profile" size="worker" decorative />
      </section>
    );
  }
  return (
    <section aria-labelledby="me-requests" className="flex flex-col gap-2">
      <h2 id="me-requests" className="m-0 type-label text-fg-muted">
        {copy.requests}
      </h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {bankChanges.map((change) => (
          <li
            key={change.id}
            data-testid="my-bank-change"
            data-status={change.status}
            className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3"
          >
            <span className="text-[15px] font-medium break-words">
              {copy.bankRequest(change.bankName, maskAccount(change.last4))}
            </span>
            <StatusLine tone={BANK_TONE[change.status]} text={bankStatusText(change)} />
            <span className="text-xs text-fg-muted">{copy.sentOn(sentDate(change.createdAt))}</span>
          </li>
        ))}
        {requests.map((request) => (
          <li
            key={request.id}
            data-testid="my-change-request"
            data-status={request.status}
            className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3"
          >
            <span className="text-[15px] font-medium">{topics[request.topic]}</span>
            <span className="text-sm break-words whitespace-pre-line">{request.details}</span>
            <StatusLine
              tone={REQUEST_TONE[request.status]}
              text={copy.requestStatus[request.status]}
            />
            {request.resolutionNote ? (
              <span className="text-sm break-words text-fg-muted">
                {copy.hrNote(request.resolutionNote)}
              </span>
            ) : null}
            <span className="text-xs text-fg-muted">
              {copy.sentOn(sentDate(request.createdAt))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The signed-in worker and their profile, read once per request for the header and panel. */
const loadMe = cache(async () => {
  const session = await requireWorkerPageSession();
  return { session, me: await loadMyProfile(session) };
});

/** Avatar, name and "job title · staff ID". */
async function MeHeader() {
  const copy = (await workerPageMessages()).me;
  const { session, me } = await loadMe();
  if (!me) {
    return (
      <p className="m-0 px-4 text-[15px] text-fg-muted">
        {(await workerPageMessages()).home.unlinked}
      </p>
    );
  }
  const { profile } = me;
  return (
    <div className="flex items-center gap-3.5 px-4 pt-2 pb-3">
      <WorkerAvatar
        workerId={session.workerId}
        name={profile.name}
        photo={(await loadMyPhotoForPage(session.organisationId)).url}
        size={56}
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-display text-[22px] leading-tight font-bold break-words">
          {profile.name}
        </span>
        <span className="text-sm text-fg-muted">
          {profile.jobTitle ? (
            <>
              {profile.jobTitle}
              {workerMessages.separator}
              <span className="whitespace-nowrap">{profile.staffId}</span>
            </>
          ) : (
            <span className="whitespace-nowrap">{copy.staffIdOnly(profile.staffId)}</span>
          )}
        </span>
      </span>
    </div>
  );
}

/** The Profile tab's rows, requests, "Request a change" and sign out. */
async function ProfilePanel() {
  const messages = await workerPageMessages();
  const copy = messages.me;
  const { session, me } = await loadMe();
  if (!me) return null;
  const { profile } = me;
  const sections = myProfileSections(
    {
      departmentName: profile.departmentName,
      lineManager: { isSet: me.hasLineManager, name: profile.lineManagerName },
      // The office's name alone: "overhead" is a word for managers (12.8).
      siteNames: profile.siteNames.map(withoutOverhead),
      projectNames: session.projectsEnabled ? profile.projectNames : null,
      startDate: profile.startDate,
      employmentType: profile.employmentType,
      bankName: profile.bankName,
      bankAccountLast4: profile.bankAccountLast4,
      pfaName: profile.pfaName,
      rsaPinOnFile: profile.rsaPinOnFile,
      rsaPinLast4: profile.rsaPinLast4,
      taxState: profile.taxState,
      annualRentDeclared: profile.annualRentDeclared,
      ninOnFile: profile.ninOnFile,
      phone: profile.phone,
      nextOfKinName: profile.nextOfKinName,
      nextOfKinPhone: profile.nextOfKinPhone,
    },
    messages,
  );

  return (
    <>
      {sections.map((section) => (
        <Rows key={section.id} section={section} />
      ))}
      <Suspense fallback={null}>
        <OwnFields organisationId={session.organisationId} />
      </Suspense>
      <span id="picture" className="-mb-4 block scroll-mt-4" />
      <MyPicture organisationId={session.organisationId} workerId={session.workerId} />
      <Requests bankChanges={me.bankChanges} requests={me.requests} />
      {session.projectsEnabled ? (
        <Link
          href="/m/tasks"
          data-testid="me-tasks-link"
          className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[15px] font-semibold">Tasks</span>
            <span className="text-sm text-fg-muted">
              Project tasks that are yours, and marking them done
            </span>
          </span>
          <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
        </Link>
      ) : null}
      <Link
        href="/m/me/id-card"
        data-testid="me-id-card-link"
        className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[15px] font-semibold">My ID card</span>
          <span className="text-sm text-fg-muted">
            Show it on your phone, with or without network
          </span>
        </span>
        <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
      </Link>
      <MeDocumentsLink organisationId={session.organisationId} />
      <MeLettersLink organisationId={session.organisationId} />
      <MeEquipmentLink organisationId={session.organisationId} />
      <MeTrainingLink organisationId={session.organisationId} />
      <MeSurveysLink organisationId={session.organisationId} />
      <MeGoalsLink organisationId={session.organisationId} />
      <MeReviewsLink organisationId={session.organisationId} />
      <ExpensesLink organisationId={session.organisationId} />
      <Link
        href="/m/me/certificates"
        data-testid="me-certificates-link"
        className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[15px] font-semibold">Certificates</span>
          <span className="text-sm text-fg-muted">Your licences and training, and renewals</span>
        </span>
        <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
      </Link>
      <MeLiraLink />
      <MeBriefLink />
      <MeAlertsLink />
      <Link
        href="/m/me/consent"
        data-testid="me-consent-link"
        className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[15px] font-semibold">{workerMessages.consent.meLink}</span>
          <span className="text-sm text-fg-muted">{workerMessages.consent.meLinkHint}</span>
        </span>
        <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
      </Link>
      <MyDataRequest />
      <Button asChild variant="outline" className="h-[52px] rounded-xl text-base">
        <Link href="/m/me/change">{copy.requestChange}</Link>
      </Button>
      <p className="m-0 text-[13px] text-fg-muted">{copy.bankNote}</p>
      <WorkerSignOutForm
        action={signOutWorker}
        label={copy.signOut}
        className="pt-2"
        buttonClassName="h-11 w-full rounded-lg"
      />
    </>
  );
}

/**
 * Slice 2.5: what the company's own fields say about them, read only. HR-only fields never reach the
 * worker app (private.my_person_fields).
 */
async function OwnFields({ organisationId }: { organisationId: string }) {
  const fields = await loadMyOwnFields(await createServerSupabase(), organisationId);
  if (fields.length === 0) return null;
  return (
    <Rows
      section={{
        id: "own",
        title: "More details",
        rows: fields.map((f, i) => ({
          label: f.name,
          value: ownFieldText(f.kind, f.value),
          testId: `me-own-${i}`,
        })),
      }}
    />
  );
}

/** "Profile picture": the worker's or supervisor's own, optional. */
async function MyPicture({
  organisationId,
  workerId,
}: {
  organisationId: string;
  workerId: string;
}) {
  const photo = await loadMyPhotoForPage(organisationId);
  return (
    <section
      aria-labelledby="me-picture"
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id="me-picture" className="m-0 text-[15px] font-semibold">
          Profile picture
        </h2>
        <p className="m-0 text-sm text-fg-muted">
          Optional. Your managers see it next to your name.
        </p>
      </div>
      <ProfilePhotoEditor
        url={photo.url}
        noticeRead={photo.noticeRead}
        removed={
          photo.removedByCompany
            ? { on: sentDate(photo.removedByCompany.at), reason: photo.removedByCompany.reason }
            : null
        }
        fallback={<WorkerAvatar workerId={workerId} name="" size={80} />}
        actions={{
          readNotice: readWorkerPhotoNoticeAction,
          save: saveWorkerPhotoAction,
          remove: removeWorkerOwnPhotoAction,
        }}
      />
    </section>
  );
}

/**
 * Me -> Lira (slice 9.6): for every worker login (review L6), so the worker can switch Lira off for
 * themselves at any time, and read the notice once it is available.
 */
async function MeLiraLink() {
  const own = await loadWorkerLiraOwnState().catch(() => null);
  if (!own) return null;
  return (
    <Link
      href="/m/me/lira"
      data-testid="me-lira-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">{workerLiraMessages.meLink}</span>
        <span className="text-sm text-fg-muted">{workerLiraMessages.meLinkHint}</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> My documents (slice 2.1), while the company has Documents on. */
async function MeDocumentsLink({ organisationId }: { organisationId: string }) {
  if (!(await getStaffParts(organisationId)).documents) return null;
  return (
    <Link
      href="/m/me/documents"
      data-testid="me-documents-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">My documents</span>
        <span className="text-sm text-fg-muted">Your papers, and what your company asks for</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> My letters (slice 2.2a), while the company has Letters on. */
async function MeLettersLink({ organisationId }: { organisationId: string }) {
  if (!(await getStaffParts(organisationId)).letters) return null;
  return (
    <Link
      href="/m/letters"
      data-testid="me-letters-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">My letters</span>
        <span className="text-sm text-fg-muted">Contracts to sign and policies to read</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> Expenses (slice 3.2), while the company takes claims or the person has some. */
async function ExpensesLink({ organisationId }: { organisationId: string }) {
  const state = await loadExpenseState(await createServerSupabase(), organisationId);
  if (!state?.enabled && !state?.hasOwnClaims) return null;
  return (
    <Link
      href="/m/expenses"
      data-testid="me-expenses-link"
      className="flex min-h-14 items-center justify-between gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline"
    >
      <span className="flex flex-col">
        <span className="text-[15px] font-semibold">Expenses</span>
        <span className="text-sm text-fg-muted">Send a receipt and see where it is</span>
      </span>
      <ChevronRight aria-hidden className="size-5 text-fg-muted" />
    </Link>
  );
}

/** Me -> Surveys (slice 5.5), while the company has Surveys on. */
async function MeSurveysLink({ organisationId }: { organisationId: string }) {
  if (!(await getStaffParts(organisationId)).surveys) return null;
  return (
    <Link
      href="/m/me/surveys"
      data-testid="me-surveys-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">Surveys</span>
        <span className="text-sm text-fg-muted">Answered without your name</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> My equipment (slice 2.4), while the company has Equipment on. */
async function MeEquipmentLink({ organisationId }: { organisationId: string }) {
  if (!(await getStaffParts(organisationId)).equipment) return null;
  return (
    <Link
      href="/m/me/equipment"
      data-testid="me-equipment-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">My equipment</span>
        <span className="text-sm text-fg-muted">What your company gave you</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> My training (slice 5.2), while the company has Training on. */
async function MeTrainingLink({ organisationId }: { organisationId: string }) {
  if (!(await getStaffParts(organisationId)).training) return null;
  return (
    <Link
      href="/m/me/training"
      data-testid="me-training-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">My training</span>
        <span className="text-sm text-fg-muted">Your courses and when they are due</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> My goals (slice 5.1a), while the company has Goals on. */
async function MeGoalsLink({ organisationId }: { organisationId: string }) {
  if (!(await getStaffParts(organisationId)).goals) return null;
  return (
    <Link
      href="/m/me/goals"
      data-testid="me-goals-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">My goals</span>
        <span className="text-sm text-fg-muted">What you are working towards</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> My reviews (slice 5.1b), while the company has Review rounds on. */
async function MeReviewsLink({ organisationId }: { organisationId: string }) {
  if (!(await getStaffParts(organisationId)).reviews) return null;
  return (
    <Link
      href="/m/me/reviews"
      data-testid="me-reviews-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">My reviews</span>
        <span className="text-sm text-fg-muted">Your self-review and sign-off</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> Morning brief (slice ML.1), while the company has it on: where a person stops their own. */
async function MeBriefLink() {
  const mine = await workerPageBrief();
  if (mine?.state.state !== "on") return null;
  return (
    <Link
      href="/m/brief"
      data-testid="me-brief-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">Morning brief</span>
        <span className="text-sm text-fg-muted">
          {mine.state.stopped
            ? "Stopped. Start it again here."
            : `Ready at ${mine.state.time} on the days you work. Stop it here.`}
        </span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Me -> Phone alerts (slices 14.5 and ML.2), while there is something to be told about. */
async function MeAlertsLink() {
  if (!(await workerPageAlerts())) return null;
  return (
    <Link
      href="/m/me/alerts"
      data-testid="me-alerts-link"
      className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">Phone alerts</span>
        <span className="text-sm text-fg-muted">Know when the app has something for you</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** "Your data" (slice 9.2): the latest request's status and the button to ask for a copy. */
async function MyDataRequest() {
  const session = await requireWorkerPageSession();
  const request = await loadMyDataRequest(await createServerSupabase(), session.workerId);
  const status = !request
    ? null
    : request.status === "open"
      ? `You asked on ${sentDate(request.requestedAt)}. HR is preparing your copy.`
      : `Your copy was made on ${sentDate(request.fulfilledAt ?? request.requestedAt)}. Ask HR for it.`;
  return <DataRequestForm status={status} />;
}

/** The Queries tab: the empty state, or the open count with a link to /m/queries (slice 4.6). */
async function QueriesPanel() {
  const copy = (await workerPageMessages()).me;
  const session = await requireWorkerPageSession();
  const queries = await loadMyQueries({
    supabase: await createServerSupabase(),
    organisationId: session.organisationId,
    workerId: session.workerId,
  });
  if (queries.length === 0) {
    return (
      <p
        data-testid="me-queries-empty"
        className="m-0 rounded-xl border border-dashed border-line px-4 py-3 text-[15px] text-fg-muted"
      >
        {copy.queriesEmpty}
      </p>
    );
  }
  const open = queries.filter((q) => isQueryOpen(q.status)).length;
  return (
    <Link
      href="/m/queries"
      data-testid="me-queries-link"
      className="flex items-center gap-3 rounded-xl border-[1.5px] border-foreground px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-semibold">
          {open > 0 ? workerMessages.queries.meLink(open) : workerMessages.queries.title}
        </span>
        <span className="text-sm text-fg-muted">{workerMessages.queries.meLinkHint}</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/**
 * Me, from the WkProfile board (slice 1.10): work, pay and pension, identity and contact, all
 * read with the worker's own session and shown masked. The Queries tab links to /m/queries
 * (slice 4.6). The tab bar is static, so it is part of the prerendered shell; only
 * the header and the profile panel wait for the session.
 */
export default function MePage() {
  const copy = workerMessages.me;
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m", label: workerMessages.back.home }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">{copy.title}</h1>
        </WorkerTopBar>
      </div>
      <Suspense
        fallback={
          <div aria-hidden className="flex items-center gap-3.5 px-4 pt-2 pb-3">
            <span className="size-14 rounded-full bg-surface" />
            <span className="h-6 w-44 rounded bg-surface" />
          </div>
        }
      >
        <MeHeader />
      </Suspense>
      <MeTabs
        queries={
          <Suspense
            fallback={<span aria-hidden className="block h-16 w-full rounded bg-surface" />}
          >
            <QueriesPanel />
          </Suspense>
        }
      >
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <ProfilePanel />
        </Suspense>
      </MeTabs>
    </main>
  );
}
