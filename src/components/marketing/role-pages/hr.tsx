import { AppWindow } from "../landing/app-frame";
import {
  BankChange,
  CertificateDates,
  LeaveRequests,
  PersonScreen,
  ProbationDates,
} from "../landing/role-screens";
import { Container } from "../primitives";
import { Change, LiraLine, RoleButtons, RoleClose, RoleHeadline, RoleLead } from "../role-page";
import type { Role } from "../roles";

/** For HR: one person's record, open, then the dates and decisions that come out of it. */
export function HrPage({ role }: { role: Role }) {
  const [lists, invites, bank] = role.blocks;
  return (
    <>
      <section aria-labelledby="role-title" className="overflow-hidden">
        <Container className="grid gap-x-16 gap-y-8 pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.9fr)] lg:pt-16">
          <RoleHeadline role={role} className="lg:col-span-2" />
          <div className="flex flex-col gap-6">
            <RoleLead role={role} />
            <RoleButtons />
          </div>
          <AppWindow section="people" who="OA" menu={false} className="record-window">
            <PersonScreen />
          </AppWindow>
        </Container>
      </section>

      <section aria-label="Your staff list, once" className="border-t border-line">
        <Container className="grid gap-12 py-16 lg:grid-cols-2 lg:gap-0 lg:py-0">
          {lists ? <Change block={lists} className="lg:py-24 lg:pr-16" /> : null}
          {invites ? (
            <Change block={invites} className="lg:border-l lg:border-line lg:py-24 lg:pl-16" />
          ) : null}
        </Container>
      </section>

      <section aria-labelledby="leave-title" className="border-t border-line">
        <Container className="py-16 lg:py-28">
          <div className="mb-10 flex flex-col gap-4 lg:mb-14 lg:flex-row lg:items-end lg:justify-between lg:gap-16">
            <h2 id="leave-title" className="type-section m-0">
              Leave, <span className="text-signal">decided in order</span>
            </h2>
            <p className="m-0 max-w-[420px] text-[17px] leading-[1.6] text-fg-muted">
              The line manager first, then you. The balance drops when you approve.
            </p>
          </div>
          <LeaveRequests />
        </Container>
      </section>

      <section aria-labelledby="dates-title" className="bg-surface">
        <Container className="py-16 lg:py-28">
          <h2 id="dates-title" className="type-section m-0 mb-10 max-w-[620px] lg:mb-14">
            Dates that <span className="text-signal">remember themselves</span>
          </h2>
          <div className="grid gap-12 lg:grid-cols-2 lg:gap-20">
            <div>
              <h3 className="m-0 mb-4 text-[17px] font-semibold">Probation</h3>
              <ProbationDates />
            </div>
            <div>
              <h3 className="m-0 mb-4 text-[17px] font-semibold">Certificates</h3>
              <CertificateDates />
            </div>
          </div>
        </Container>
      </section>

      <section aria-label="Bank changes need two people">
        <Container className="grid items-center gap-10 py-16 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-20 lg:py-28">
          <div className="max-lg:order-2">
            <BankChange />
          </div>
          {bank ? <Change block={bank} /> : null}
        </Container>
      </section>

      <LiraLine role="hr" />
      <RoleClose role={role} wide />
    </>
  );
}
