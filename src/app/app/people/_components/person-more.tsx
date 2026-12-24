import Link from "next/link";
import { Suspense } from "react";

import { hasAnyPack } from "@/lib/access";
import { HISTORY_PATH, historyHref } from "@/lib/change-history/filters";
import { addDays } from "@/lib/dates";
import { canAccessHref } from "@/lib/nav";
import { DEFAULT_PROBATION_NOTICE_DAYS } from "@/lib/offboarding/presets";
import { personHref } from "@/lib/person-tabs";
import { DEFAULT_REPLY_DAYS, replyByRange, summariseQueries } from "@/lib/queries";
import { probationNoticeDaysOn } from "@/server/people/offboarding";
import type { WorkerProfile } from "@/server/people/people-data";
import { PROBATION_READERS, loadWorkerProbation } from "@/server/people/probation";
import { HR_FILE_READERS, loadWorkerQueries, type QueryView } from "@/server/people/queries";
import {
  NEW_PIN_ROLES,
  SIGN_IN_UNLOCKERS,
  loadSignInCredential,
} from "@/server/people/sign-in-status";

import { DataRequestSection } from "./data-request-section";
import { Section } from "./display";
import { EndEmploymentForm } from "./end-employment-form";
import { HrFileQueries } from "./hr-file";
import type { PersonTabProps } from "./person-tab";
import { SignInPanel } from "./sign-in-panel";
import { StillHeld } from "./still-held";

/** The HR file (slice 4.6, owner decision 10): queries with their replies. */
function HrFileSection({
  worker,
  queries,
  today,
  viewerUserId,
  self,
}: {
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
    </Section>
  );
}

/** More: the HR file, phone sign-in, a copy of their data and ending employment. */
export async function PersonMore({ ctx, worker, viewer }: PersonTabProps) {
  const { supabase, organisationId, access, canEdit, today } = ctx;
  const active = worker.status === "active";
  const own = viewer.ownWorkerIds.includes(worker.id);
  const ending = canEdit && active;
  const [credential, queries, probation, offboarding] = await Promise.all([
    hasAnyPack(access, SIGN_IN_UNLOCKERS)
      ? loadSignInCredential(supabase, organisationId, worker.id)
      : Promise.resolve(null),
    // RLS gives a line manager only their current reportees' queries and the ones they raised.
    hasAnyPack(access, HR_FILE_READERS)
      ? loadWorkerQueries(supabase, organisationId, worker.id)
      : Promise.resolve(null),
    // Only whether a decision is still open: the notes stay on Overview, for those who read them.
    ending && hasAnyPack(access, PROBATION_READERS)
      ? loadWorkerProbation(supabase, organisationId, worker.id, today, false)
      : Promise.resolve(null),
    ending
      ? probationNoticeDaysOn(supabase, organisationId, today)
      : Promise.resolve({ policyId: null, days: DEFAULT_PROBATION_NOTICE_DAYS }),
  ]);
  return (
    <>
      {queries ? (
        <HrFileSection
          worker={worker}
          queries={queries}
          today={today}
          viewerUserId={ctx.userId}
          self={own}
        />
      ) : null}

      {hasAnyPack(access, SIGN_IN_UNLOCKERS) ? (
        <Section
          id="sign-in"
          title="Phone sign-in"
          description="Company code, staff ID and a 6-digit PIN."
        >
          <SignInPanel
            workerId={worker.id}
            credential={credential}
            canUnlock={active && hasAnyPack(access, SIGN_IN_UNLOCKERS)}
            canSendInvite={active && hasAnyPack(access, NEW_PIN_ROLES)}
            now={new Date()}
          />
        </Section>
      ) : null}

      <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
        <DataRequestSection ctx={ctx} workerId={worker.id} />
      </Suspense>

      {canAccessHref(access, HISTORY_PATH) ? (
        <Section
          id="history"
          title="Change history"
          description="Who changed this record, when and why."
        >
          <Link
            href={historyHref({ person: worker.id })}
            className="inline-flex min-h-11 items-center"
          >
            History
          </Link>
        </Section>
      ) : null}

      {canEdit && active && probation && !probation.decision ? (
        // Security review M1: an undecided probation ends through its own decision (MLOB7).
        <Section id="end" title="End employment">
          <p className="m-0 text-sm">
            They are on probation with no decision yet. End their employment under{" "}
            <Link href={personHref(worker.id, "probation")} className="underline">
              Probation
            </Link>
            , so the decision is recorded.
          </p>
        </Section>
      ) : canEdit && active ? (
        <Section
          id="end"
          title="End employment"
          description="Closes their assignments on the last working day. The record and pay history stay."
        >
          <Suspense fallback={null}>
            <StillHeld
              supabase={supabase}
              organisationId={organisationId}
              people={[{ id: worker.id }]}
            />
          </Suspense>
          <EndEmploymentForm
            workerId={worker.id}
            today={today}
            startDate={worker.startDate}
            probationNoticeDays={offboarding.days}
          />
        </Section>
      ) : null}
    </>
  );
}
