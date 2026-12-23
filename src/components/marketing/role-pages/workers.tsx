import Image from "next/image";

import { PhoneHome, PhoneLeave, PhonePayslip, PhoneSaved, PhoneShifts } from "../landing/phones";
import grounds from "../landing/photos/grounds.jpg";
import { Container, CtaLink } from "../primitives";
import { Change, RoleClose, RoleHeadline, RoleLead } from "../role-page";
import type { Role } from "../roles";

/** For workers: outdoors with a phone, then what the phone shows, one screen for each worry. */
export function WorkersPage({ role }: { role: Role }) {
  const phones = [
    <PhoneSaved key="saved" />,
    <PhoneShifts key="shifts" />,
    <PhonePayslip key="payslip" />,
  ];
  return (
    <>
      <section aria-labelledby="role-title">
        <Container className="worker-top pt-10 pb-16 lg:pt-14 lg:pb-24">
          <div className="flex flex-col items-start gap-6">
            <RoleHeadline role={role} />
            <RoleLead role={role} />
            <CtaLink href="/m/sign-in">Worker sign-in</CtaLink>
          </div>
          <div className="worker-photo">
            <Image
              src={grounds}
              alt="A gardener pushes a mower across the lawn outside an office building."
              placeholder="blur"
              priority
              sizes="(min-width: 1024px) 600px, calc(100vw - 32px)"
              className="h-full w-full rounded-xl object-cover lg:object-[38%_50%]"
            />
            <PhoneHome className="worker-photo-phone" />
          </div>
        </Container>
      </section>

      <section aria-labelledby="changes-title" className="border-t border-line">
        <Container className="pt-16 pb-16 lg:pt-28 lg:pb-0">
          <h2 id="changes-title" className="type-section m-0 mb-12 max-w-[640px] lg:mb-20">
            Your day, <span className="text-signal">in your pocket</span>
          </h2>
          <ul className="m-0 grid list-none gap-16 p-0 lg:grid-cols-3 lg:gap-12">
            {role.blocks.map((block, i) => (
              <li
                key={block.problem}
                className="flex flex-col gap-8 max-lg:items-center lg:justify-between lg:gap-12"
              >
                <Change block={block} className="self-start [&_h3]:lg:text-[22px]" />
                <div className="worker-phone max-lg:flex max-lg:w-full max-lg:justify-center max-lg:border-b max-lg:border-line">
                  {phones[i]}
                </div>
              </li>
            ))}
          </ul>
        </Container>
      </section>

      <section aria-labelledby="leave-title" className="overflow-hidden bg-surface">
        <Container className="grid items-end gap-12 pt-16 lg:grid-cols-[minmax(0,1fr)_290px_minmax(0,1fr)] lg:gap-16 lg:pt-24">
          <h2 id="leave-title" className="type-section m-0 lg:self-center lg:pb-24">
            Ask for leave, <span className="text-signal">and see who has it</span>
          </h2>
          <div className="worker-phone max-lg:order-3 max-lg:justify-self-center">
            <PhoneLeave />
          </div>
          <p className="m-0 max-w-[340px] text-[17px] leading-[1.6] text-fg-muted lg:self-center lg:pb-24">
            Your days left, your request, and whether it is with your line manager or with HR. If it
            changes, the app tells you.
          </p>
        </Container>
      </section>

      <RoleClose role={role}>
        <h2 id="role-cta" className="type-section m-0 max-w-[600px]">
          {role.cta}
        </h2>
        <p className="m-0 max-w-[520px] text-[17px] leading-[1.6] text-fg-muted">
          Your employer adds you to Metalira Ops and gives you an invite. Once you have set your PIN,
          sign in with your company code, staff ID and PIN.
        </p>
        <CtaLink href="/m/sign-in">Worker sign-in</CtaLink>
      </RoleClose>
    </>
  );
}
