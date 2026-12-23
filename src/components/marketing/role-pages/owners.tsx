import { AppWindow } from "../landing/app-frame";
import { PayTurn, WhoDidWhat } from "../landing/role-screens";
import { ProfitScreen, TodayRows } from "../landing/screens";
import { Container } from "../primitives";
import { Change, LiraLine, RoleButtons, RoleClose, RoleHeadline, RoleLead } from "../role-parts";
import type { Role } from "../roles";

/** For owners: what each site leaves over, open on the first screen, then what needs them today. */
export function OwnersPage({ role }: { role: Role }) {
  return (
    <>
      <section aria-labelledby="role-title" className="hero-bleed">
        <div className="flex flex-col gap-6">
          <RoleHeadline role={role} />
          <RoleLead role={role} />
          <RoleButtons />
        </div>
        <AppWindow section="money" menu={false} className="hero-bleed-window">
          <ProfitScreen />
        </AppWindow>
      </section>

      <section aria-labelledby="today-title" className="border-t border-line bg-surface">
        <Container className="grid gap-10 py-16 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)] lg:gap-20 lg:py-24">
          <div>
            <h2 id="today-title" className="type-section m-0">
              One list of <span className="text-signal">what needs you</span>
            </h2>
            <p className="m-0 mt-4 text-[17px] leading-[1.6] text-fg-muted">
              Home lists what is waiting for you, and nothing else. When the list is empty, you are
              done.
            </p>
          </div>
          <div className="@container">
            <p className="sr-only">
              Home&apos;s list: payroll to approve, timesheets, leave, payments to match, an overdue
              invoice and work ready to bill, each with one button.
            </p>
            <div inert className="today-list">
              <TodayRows />
            </div>
          </div>
        </Container>
      </section>

      <section aria-labelledby="changes-title">
        <Container className="py-16 lg:py-28">
          <h2 id="changes-title" className="type-section m-0 mb-10 max-w-[640px] lg:mb-16">
            The questions you <span className="text-signal">stop asking</span>
          </h2>
          {role.blocks.map((block) => (
            <Change key={block.problem} block={block} className="change-row" />
          ))}
        </Container>
      </section>

      <section aria-labelledby="approve-title" className="border-t border-line">
        <Container className="flex flex-col gap-10 py-16 lg:gap-14 lg:py-24">
          <h2 id="approve-title" className="type-section m-0 max-w-[720px]">
            Nobody is paid until <span className="text-signal">a second person says so</span>
          </h2>
          <PayTurn />
          <WhoDidWhat />
        </Container>
      </section>

      <LiraLine role="owners" dark />
      <RoleClose role={role} />
    </>
  );
}
