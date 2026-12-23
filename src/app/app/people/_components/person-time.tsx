import { Suspense } from "react";

import { AttendanceSection } from "./attendance-section";
import { ClockLinkSection } from "./clock-link-section";
import { PersonLeave } from "./person-leave";
import type { PersonTabProps } from "./person-tab";
import { RotationSection } from "./rotation-section";

const LOADING = <span aria-hidden className="block h-24 rounded-xl bg-surface" />;

/** Time and leave: leave, whether they clock in, a manager's own clock-in, and their rotation. */
export function PersonTime({
  ctx,
  worker,
  viewer,
  leaveReadable,
}: PersonTabProps & { leaveReadable: boolean }) {
  const active = worker.status !== "ended";
  const own = viewer.ownWorkerIds.includes(worker.id);
  return (
    <>
      {leaveReadable ? (
        <Suspense fallback={LOADING}>
          <PersonLeave ctx={ctx} workerId={worker.id} />
        </Suspense>
      ) : null}
      <Suspense fallback={LOADING}>
        <AttendanceSection
          ctx={ctx}
          workerId={worker.id}
          name={worker.name}
          own={own}
          workerActive={active}
        />
      </Suspense>
      <Suspense fallback={LOADING}>
        <ClockLinkSection ctx={ctx} workerId={worker.id} firstName={worker.firstName} />
      </Suspense>
      <Suspense fallback={LOADING}>
        <RotationSection ctx={ctx} workerId={worker.id} workerActive={active} self={own} />
      </Suspense>
    </>
  );
}
