import Image from "next/image";

import { FrameSidebar, FrameTopBar } from "../landing/app-frame";
import factoryFloor from "../landing/photos/factory-floor.jpg";
import { ProductTabs } from "../landing/product-tabs";
import { UncoveredShift } from "../landing/role-screens";
import {
  AttendanceScreen,
  Btn,
  LateRows,
  RotaScreen,
  TimesheetsScreen,
  WaitingDays,
} from "../landing/screens";
import { Container } from "../primitives";
import { Change, LiraLine, RoleButtons, RoleClose, RoleHeadline, RoleLead } from "../role-page";
import type { Role } from "../roles";

const SCREENS = [
  { id: "rota", label: "Rota", section: "rota" },
  { id: "live", label: "Live attendance", section: "rota" },
  { id: "timesheets", label: "Timesheets", section: "rota" },
] as const;

/** For operations: the rota across the page, then one shift's gap, lateness and hours in order. */
export function OperationsPage({ role }: { role: Role }) {
  const [gap, late, hours] = role.blocks;
  const moments = [
    {
      when: "Friday 16:40",
      title: "The gap",
      block: gap,
      describe:
        "Reception on Thursday has nobody. The app suggests Bola and offers to assign him or choose someone else.",
      piece: <UncoveredShift />,
    },
    {
      when: "Monday 07:22",
      title: "The late",
      block: late,
      describe: "Two people are 22 minutes late, each with buttons to call or send a replacement.",
      piece: <LateRows />,
    },
    {
      when: "Tuesday 09:05",
      title: "The hours",
      block: hours,
      describe:
        "Timesheet days waiting: two need a decision and the clean ones can be approved together.",
      piece: (
        <div className="flex flex-col gap-3">
          <Btn primary className="self-end">
            Approve 4 clean
          </Btn>
          <WaitingDays />
        </div>
      ),
    },
  ];
  return (
    <>
      <section aria-labelledby="role-title">
        <Container className="pt-10 lg:pt-16">
          <RoleHeadline role={role} />
          <div className="mt-6 flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between lg:gap-16">
            <RoleLead role={role} className="max-w-[620px]" />
            <RoleButtons className="shrink-0" />
          </div>
        </Container>
        <div className="mx-auto w-full max-w-[1200px] pt-10 pb-16 sm:px-4 lg:px-6 lg:pt-14 lg:pb-28">
          <ProductTabs
            label="Rota and attendance"
            tabs={SCREENS}
            sidebar={<FrameSidebar />}
            topBar={<FrameTopBar who="EE" />}
            screens={[
              <RotaScreen key="rota" />,
              <AttendanceScreen key="live" />,
              <TimesheetsScreen key="timesheets" />,
            ]}
          />
        </div>
      </section>

      <section aria-labelledby="changes-title" className="border-t border-line">
        <Container className="py-16 lg:py-28">
          <h2 id="changes-title" className="type-section m-0 mb-12 max-w-[680px] lg:mb-20">
            Three moments that <span className="text-signal">used to be phone calls</span>
          </h2>
          <ol className="moment-rail m-0 list-none p-0">
            {moments.map((m) => (
              <li key={m.when} className="grid gap-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)] lg:gap-14">
                <div>
                  <p className="m-0 mb-4 flex flex-wrap items-baseline gap-x-3 font-display text-[17px] font-medium text-signal tabular-nums">
                    {m.when}
                  </p>
                  {m.block ? <Change block={m.block} /> : null}
                </div>
                <div className="min-w-0 @container">
                  <p className="sr-only">{m.describe}</p>
                  <div inert className="piece">
                    {m.piece}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </Container>
      </section>

      <Container className="pb-16 lg:pb-24">
        <Image
          src={factoryFloor}
          alt="A supervisor with a clipboard talks through the job with a worker on a factory floor."
          placeholder="blur"
          sizes="(min-width: 1200px) 1152px, calc(100vw - 32px)"
          className="aspect-[4/3] h-auto w-full rounded-xl object-cover object-[50%_20%] sm:aspect-[21/9]"
        />
      </Container>

      <LiraLine role="operations" />
      <RoleClose role={role} wide />
    </>
  );
}
