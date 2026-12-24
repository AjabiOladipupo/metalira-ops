import { Pencil } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Suspense } from "react";

import { BackLink } from "@/components/back-link";
import { RemovePhotoForm } from "@/components/profile-photo";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { WorkerAvatar } from "@/components/worker-avatar";
import { canSeeArea, hasAnyPack, hasOnlyPacks } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { mappingHref, notSetText } from "@/lib/people";
import { parsePersonTab, personTabsFor } from "@/lib/person-tabs";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay, titleInWords } from "@/server/identity/company-words";
import { sendAppliedBankChangeNotices } from "@/server/people/bank-change-notices";
import { applyDueBankChanges, loadBankChangeViewer } from "@/server/people/bank-changes";
import { peoplePageContext, type PeoplePageContext } from "@/server/people/page-context";
import { loadWorkerProfile, type WorkerProfile } from "@/server/people/people-data";
import { canSeePii } from "@/server/people/pii-access";
import { removeWorkerPhotoAction } from "@/server/people/profile-photo-actions";
import { PHOTO_REMOVERS, loadPeoplePhotos } from "@/server/people/profile-photos";

import { RouteGate } from "../../_shell/slots";
import { CertificatesSection } from "../_components/certificates-section";
import { DocumentsSection } from "../_components/documents-section";
import { LettersSection } from "../_components/letters-section";
import { IdCardSection } from "../_components/id-card-section";
import { leaveReadable } from "../_components/person-leave";
import { PersonMore } from "../_components/person-more";
import { PersonOverview } from "../_components/person-overview";
import { PersonPanels } from "../_components/person-panels";
import { PersonPay } from "../_components/person-pay";
import type { PersonTabProps } from "../_components/person-tab";
import { PersonTime } from "../_components/person-time";
import { PlacedLater } from "../_components/placed-later";

export const generateMetadata = titleInWords("{Employee}");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOADING = <span aria-hidden className="block h-24 rounded-xl bg-surface" />;

/** Who they are, whether they are placed, and what stops them being paid: above every tab. */
async function PersonHeader({
  worker,
  ctx,
  own,
  photo,
}: {
  worker: WorkerProfile;
  ctx: PeoplePageContext;
  /** The viewer's own employee record. */
  own: boolean;
  /** Their profile picture, a short-lived link. */
  photo: string | null;
}) {
  const say = await pageSay();
  const { canEdit, access } = ctx;
  const active = worker.status === "active";
  // Line managers see their own reportees (slice 1.11): job, contact and sign-in, no pay.
  const limited = hasOnlyPacks(access, ["line_manager"]);
  const notSet = worker.missing.length > 0 ? notSetText(worker.missing, say) : null;
  return (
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
            {photo && hasAnyPack(access, PHOTO_REMOVERS) && canSeeArea(access, "people") && !own ? (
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
        {notSet === null ? (
          <Status tone="done">Mapped</Status>
        ) : canEdit && active ? (
          // Slice 13.5: says what is missing, and opens the mapping panel at it.
          <Link
            href={mappingHref(worker.id, worker.missing)}
            className="-my-3 inline-flex min-h-11 items-center text-foreground"
            data-testid="not-set"
          >
            <Status tone="pending" className="font-semibold whitespace-normal">
              <span className="underline underline-offset-4">{notSet}</span>
            </Status>
          </Link>
        ) : (
          <Status tone="pending" className="font-semibold">
            {notSet}
          </Status>
        )}
        {worker.needsPayDetails && !limited ? (
          <Status tone="action">Needs pay details before payroll</Status>
        ) : null}
        {worker.supervisorClockIn ? <Status tone="pending">Supervisor clock-in</Status> : null}
      </div>
    </div>
  );
}

/** Documents: their papers (slice 2.1), letters (slice 2.2a), certificates and licences, then the ID card. */
function PersonDocuments({ ctx, worker }: PersonTabProps) {
  return (
    <>
      <Suspense fallback={LOADING}>
        <DocumentsSection ctx={ctx} workerId={worker.id} workerActive={worker.status !== "ended"} />
      </Suspense>
      <Suspense fallback={LOADING}>
        <LettersSection
          ctx={ctx}
          workerId={worker.id}
          workerActive={worker.status !== "ended"}
          startDate={worker.startDate}
        />
      </Suspense>
      <Suspense fallback={LOADING}>
        <CertificatesSection
          ctx={ctx}
          workerId={worker.id}
          workerActive={worker.status !== "ended"}
        />
      </Suspense>
      <Suspense fallback={null}>
        <IdCardSection ctx={ctx} workerId={worker.id} name={worker.name} />
      </Suspense>
    </>
  );
}

async function WorkerPage({ params, searchParams }: PageProps<"/app/people/[id]">) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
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
  const [viewer, photos, company, leave] = await Promise.all([
    loadBankChangeViewer(
      ctx.supabase,
      ctx.organisationId,
      ctx.userId,
      ctx.access,
      canSeePii(ctx.access, "bank_account"),
    ),
    loadPeoplePhotos(ctx.supabase, ctx.organisationId, { workerIds: [id] }),
    getActiveCompany(),
    leaveReadable(ctx, id),
  ]);
  const tabs = personTabsFor({
    access: ctx.access,
    shiftsOn: company?.modules.shifts !== false,
    active: worker.status === "active",
    leaveReadable: leave,
  });
  const tab = parsePersonTab(query.tab, tabs);
  const props = { ctx, worker, viewer };
  const panel = {
    overview: <PersonOverview {...props} />,
    pay: <PersonPay {...props} />,
    time: <PersonTime {...props} leaveReadable={leave} />,
    documents: <PersonDocuments {...props} />,
    more: <PersonMore {...props} />,
  }[tab];
  return (
    <>
      <PersonHeader
        worker={worker}
        ctx={ctx}
        own={viewer.ownWorkerIds.includes(worker.id)}
        photo={photos.workers.get(id) ?? null}
      />
      <PlacedLater worker={worker} reason={query.place} canEdit={ctx.canEdit} />
      <PersonPanels key={worker.id} workerId={worker.id} tabs={tabs} current={tab}>
        <Suspense fallback={LOADING}>{panel}</Suspense>
      </PersonPanels>
      <p className="m-0 text-xs text-fg-muted">
        You are viewing as {ctx.access.label}.{" "}
        {canSeePii(ctx.access, "bank_account") || canSeePii(ctx.access, "nin")
          ? "Showing personal data in full is recorded in the audit log."
          : "Personal data is masked for your role."}
      </p>
    </>
  );
}

export default function Page({ params, searchParams }: PageProps<"/app/people/[id]">) {
  return (
    <RouteGate href="/app/people/[id]">
      <WorkerPage params={params} searchParams={searchParams} />
    </RouteGate>
  );
}
