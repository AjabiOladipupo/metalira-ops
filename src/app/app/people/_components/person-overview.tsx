import Link from "next/link";
import { Suspense } from "react";

import { billingOff, hasAnyPack, hasOnlyPacks, projectsOff } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { DEFAULT_PROBATION_NOTICE_DAYS } from "@/lib/offboarding/presets";
import {
  EMPLOYMENT_TYPE_LABELS,
  WORKER_CATEGORY_LABELS,
  WORKER_CATEGORY_NOTE,
  mappingHref,
} from "@/lib/people";
import { pageSay } from "@/server/identity/company-words";
import { loadChangeRequests } from "@/server/people/change-requests";
import { probationNoticeDaysOn } from "@/server/people/offboarding";
import {
  PROBATION_DECIDERS,
  PROBATION_NOTE_READERS,
  PROBATION_READERS,
  loadWorkerProbation,
} from "@/server/people/probation";
import { isStaffIdCorrector, loadStaffIdCorrections } from "@/server/people/staff-id-corrections";

import { ChecklistsSection } from "./checklists-section";
import { ChangeRequestCard } from "./change-request-card";
import { DetailsSection } from "./details-section";
import { DetailList, Section } from "./display";
import { EquipmentSection } from "./equipment-section";
import { OwnFieldsSection } from "./own-fields-section";
import type { PersonTabProps } from "./person-tab";
import { ProbationPanel } from "./probation-panel";
import { StaffIdCorrectionCard } from "./staff-id-correction-card";
import { StaffIdCorrectionForm } from "./staff-id-forms";
import { StillHeld } from "./still-held";

/** Overview: what is waiting about this person, then who they are, where and with whom they work. */
export async function PersonOverview({ ctx, worker, viewer }: PersonTabProps) {
  const say = await pageSay();
  const { supabase, organisationId, access, canEdit, today } = ctx;
  const active = worker.status === "active";
  const own = viewer.ownWorkerIds.includes(worker.id);
  // Slice 12.0: people map to projects of their site's client, so both parts must be on.
  const showProjects = !billingOff(access) && !projectsOff(access);
  const [changeRequests, corrections, probation, offboarding] = await Promise.all([
    canEdit ? loadChangeRequests(supabase, organisationId, worker.id) : Promise.resolve([]),
    isStaffIdCorrector(access)
      ? loadStaffIdCorrections(supabase, organisationId, { workerId: worker.id, limit: 10 })
      : Promise.resolve([]),
    // Slice L2.18: owner, admin and HR read probations (the database's own read policy); the
    // decisions' notes only for owner and HR (security review L3).
    hasAnyPack(access, PROBATION_READERS)
      ? loadWorkerProbation(
          supabase,
          organisationId,
          worker.id,
          today,
          hasAnyPack(access, PROBATION_NOTE_READERS),
        )
      : Promise.resolve(null),
    // Slice L2.14: preset A's notice during probation, for those who end employment.
    canEdit
      ? probationNoticeDaysOn(supabase, organisationId, today)
      : Promise.resolve({ policyId: null, days: DEFAULT_PROBATION_NOTICE_DAYS }),
  ]);
  const staffIdViewer = {
    userId: ctx.userId,
    canDecide: isStaffIdCorrector(access),
    ownWorkerIds: viewer.ownWorkerIds,
  };
  const pendingCorrection = corrections.some((c) => c.status === "pending");
  return (
    <>
      {/* Slice 2.3: what is left to do as they join or leave. */}
      <Suspense fallback={null}>
        <ChecklistsSection
          ctx={ctx}
          workerId={worker.id}
          workerActive={active}
          startDate={worker.startDate}
          endDate={worker.endDate}
        />
      </Suspense>

      {/* Slice 11.11: the employee fills in their own details; what is missing starts ticked. */}
      <Suspense fallback={<span aria-hidden className="block h-24 rounded-xl bg-surface" />}>
        <DetailsSection
          ctx={ctx}
          workerId={worker.id}
          hasEmail={Boolean(worker.email)}
          active={active}
          self={own}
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

      {probation ? (
        <ProbationPanel
          probation={probation}
          today={today}
          probationNoticeDays={offboarding.days}
          canDecide={hasAnyPack(access, PROBATION_DECIDERS)}
          self={own}
          stillHeld={
            <Suspense fallback={null}>
              <StillHeld
                supabase={supabase}
                organisationId={organisationId}
                people={[{ id: worker.id }]}
              />
            </Suspense>
          }
        />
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
          <Link href={mappingHref(worker.id, worker.missing)} className="w-fit text-sm">
            {say("Change department, line manager or {site}")}
          </Link>
        ) : null}
        {worker.category ? (
          <p className="m-0 text-sm text-fg-muted">Category: {WORKER_CATEGORY_NOTE}</p>
        ) : null}
      </Section>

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

      {/* Slice 2.4: what the company gave them, once it keeps the register. */}
      <Suspense fallback={null}>
        <EquipmentSection ctx={ctx} workerId={worker.id} name={worker.name} />
      </Suspense>

      {/* Slice 2.5: the company's own fields, once it has any. */}
      <Suspense fallback={null}>
        <OwnFieldsSection ctx={ctx} workerId={worker.id} own={own} />
      </Suspense>

      {/* A line manager's own read has no next of kin (slice 4.0). */}
      {hasOnlyPacks(access, ["line_manager"]) ? null : (
        <Section id="next-of-kin" title="Next of kin">
          <DetailList
            items={[
              { label: "Name", value: worker.nextOfKinName },
              { label: "Phone", value: worker.nextOfKinPhone },
            ]}
          />
        </Section>
      )}
    </>
  );
}
