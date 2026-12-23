import { RateVersions, ShortPayment, StudioInvoice, StudioMatched } from "../landing/role-screens";
import { Container } from "../primitives";
import { Change, LiraLine, RoleButtons, RoleClose, RoleHeadline, RoleLead } from "../role-page";
import type { Role } from "../roles";

/** For freelancers: one invoice, from its rate to the day it is paid. */
export function FreelancersPage({ role }: { role: Role }) {
  const [rates, wht, bank] = role.blocks;
  return (
    <>
      <section aria-labelledby="role-title" className="overflow-hidden border-b border-line">
        <Container className="grid gap-12 pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)] lg:gap-20 lg:pt-20">
          <div className="flex flex-col items-start gap-6 lg:pb-24">
            <RoleHeadline role={role} />
            <RoleLead role={role} />
            <RoleButtons />
          </div>
          <div className="lg:self-end">
            <StudioInvoice />
          </div>
        </Container>
      </section>

      <section aria-label="Rates with dates">
        <Container className="grid gap-12 py-16 lg:grid-cols-2 lg:gap-24 lg:py-28">
          {rates ? <Change block={rates} /> : null}
          <RateVersions />
        </Container>
      </section>

      <section aria-label="Why a payment is short" className="border-t border-line">
        <Container className="py-16 lg:py-28">
          {wht ? <Change block={wht} className="mb-12 lg:mb-20 [&_h3]:max-w-[720px]" /> : null}
          <ShortPayment />
        </Container>
      </section>

      <section aria-label="Payments matched to invoices" className="border-t border-line">
        <Container className="grid items-center gap-12 py-16 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-24 lg:py-28">
          <div className="max-lg:order-2">
            <StudioMatched />
          </div>
          {bank ? <Change block={bank} /> : null}
        </Container>
      </section>

      <LiraLine role="freelancers" />
      <RoleClose role={role} />
    </>
  );
}
