import { AppWindow } from "../landing/app-frame";
import { InvoicePaper } from "../landing/documents";
import { BankFileScreen, MatchedPayments, PayeWorking, WhoDidWhat } from "../landing/role-screens";
import { Container } from "../primitives";
import { Change, LiraLine, RoleButtons, RoleClose, RoleHeadline, RoleLead } from "../role-page";
import type { Role } from "../roles";

/** For finance: the pay run down to its bank file, then the working, the invoice and the bank. */
export function FinancePage({ role }: { role: Role }) {
  const [payroll, invoices, bank] = role.blocks;
  return (
    <>
      <section aria-labelledby="role-title" className="finance-top">
        <Container className="pt-10 lg:pt-20">
          <RoleHeadline role={role} className="mx-auto max-w-[900px] lg:text-center [&_a]:lg:mx-auto" />
          <RoleLead role={role} className="mx-auto mt-6 max-w-[660px] lg:text-center" />
          <RoleButtons className="mt-8 lg:justify-center" />
          <AppWindow section="pay" who="NB" className="mt-12 lg:mt-16">
            <BankFileScreen />
          </AppWindow>
        </Container>
      </section>

      <section aria-labelledby="hands-title">
        <Container className="py-16 lg:pt-28 lg:pb-24">
          <h2 id="hands-title" className="type-section m-0 mb-10 max-w-[640px] lg:mb-14">
            Four steps, <span className="text-signal">never one pair of hands</span>
          </h2>
          <WhoDidWhat owner={false} />
        </Container>
      </section>

      <section aria-label="Payroll with its working" className="border-t border-line">
        <Container className="grid gap-12 py-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] lg:gap-24 lg:py-28">
          {payroll ? <Change block={payroll} className="lg:sticky lg:top-28 lg:self-start" /> : null}
          <PayeWorking />
        </Container>
      </section>

      <section aria-label="Invoices from approved hours" className="overflow-hidden bg-surface">
        <Container className="grid gap-12 pt-16 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:gap-24 lg:pt-24">
          <div className="max-lg:order-2">
            <InvoicePaper />
          </div>
          {invoices ? <Change block={invoices} className="lg:self-center lg:pb-24" /> : null}
        </Container>
      </section>

      <section aria-label="Payments matched to invoices">
        <Container className="py-16 lg:py-28">
          {bank ? <Change block={bank} className="mb-12 lg:mb-16 [&_h3]:max-w-[760px]" /> : null}
          <MatchedPayments />
        </Container>
      </section>

      <LiraLine role="finance" dark />
      <RoleClose role={role} />
    </>
  );
}
