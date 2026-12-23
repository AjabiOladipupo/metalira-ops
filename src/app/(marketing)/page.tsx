import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

import { LiraAvatar } from "@/components/lira-avatar";
import { FrameSidebar, FrameTopBar } from "@/components/marketing/landing/app-frame";
import acTechnician from "@/components/marketing/landing/photos/ac-technician.jpg";
import teamYard from "@/components/marketing/landing/photos/team-yard.jpg";
import { InvoicePaper, PayslipPaper } from "@/components/marketing/landing/documents";
import { Glyph } from "@/components/marketing/landing/glyph";
import { NigeriaMap } from "@/components/marketing/landing/nigeria-map";
import { OneShift } from "@/components/marketing/landing/one-shift";
import { ORGANISATION_PICTURES } from "@/components/marketing/landing/organisation-pictures";
import { Organisations } from "@/components/marketing/landing/organisations";
import { PhoneHome, PhoneSaved } from "@/components/marketing/landing/phones";
import { ProductTabs, type ProductTab } from "@/components/marketing/landing/product-tabs";
import {
  AttendanceScreen,
  HomeScreen,
  InvoicesScreen,
  PayrollScreen,
  ProfitScreen,
  RotaScreen,
  SiteBars,
  TimesheetsScreen,
} from "@/components/marketing/landing/screens";
import { ShiftCount } from "@/components/marketing/landing/shift-count";
import { StaffList } from "@/components/marketing/landing/staff-list";
import { LIRA } from "@/components/marketing/lira";
import { LIRA_DEMOS } from "@/components/marketing/lira-demo";
import { LiraShowcase } from "@/components/marketing/lira-showcase";
import { Container, CtaLink } from "@/components/marketing/primitives";
import { StickyStart } from "@/components/marketing/sticky-start";

export const metadata: Metadata = {
  title: { absolute: "Metalira Ops · Your people, pay and business in one place" },
  description:
    "A workforce and business operations platform for Nigerian organisations. Staff records, attendance, leave and payroll in one record, with contracts, invoices, payments and margins if you bill clients.",
  alternates: { canonical: "/" },
};

/** The product picture's tabs, and the item of the app's menu each one lights. */
const SCREENS: readonly ProductTab[] = [
  { id: "rota", label: "Rota", section: "rota" },
  { id: "clock-in", label: "Clock-in", section: "rota" },
  { id: "timesheets", label: "Timesheets", section: "rota" },
  { id: "payroll", label: "Payroll", section: "pay" },
  { id: "invoices", label: "Invoices", section: "billing" },
  { id: "profit", label: "Profit by site", section: "money" },
  { id: "home", label: "Home", section: "home" },
];

/**
 * Who the platform is for (slice LP.3, owner 21 Dec 2026: any organisation, not only shift-based
 * ones). Each line says only what is live today. Schools, clinics and hospitals are not target
 * organisations and are never named (tests/unit/marketing-copy.test.ts).
 */
const ORGANISATIONS = [
  {
    title: "Charities and NGOs",
    body: "Records for programme and field staff, leave with two-step approval, and monthly payroll with payslips.",
  },
  {
    title: "Shops and retail",
    body: "A rota for each branch, clock-in on the worker's own phone, and payroll for everyone together.",
  },
  {
    title: "Factories and warehouses",
    body: "Day and night shifts, overtime your line managers approve, and pay for monthly, daily and hourly workers.",
  },
  {
    title: "Offices and professional firms",
    body: "Staff files, leave and payroll. If you bill clients, contracts and invoices with VAT and WHT worked out.",
  },
  {
    title: "Security, cleaning and facilities",
    body: "Rotas against each contract's headcount, clock-in at client sites, and invoices from approved hours.",
  },
  {
    title: "Staffing and field teams",
    body: "Each person mapped to a client, a site and a line manager, so their hours reach the right invoice.",
  },
];

/** What a careful owner asks first. The numbers are an order to read in, not steps. */
const TRUST = [
  {
    title: "Your money stays yours",
    body: "Clients pay into your own business bank account. Payroll is a bank file you upload to your own bank. Metalira never holds or moves your money.",
  },
  {
    title: "Two people for every pay run",
    body: "Whoever prepares a pay run can't approve it. A change to a worker's bank details needs a second person too, and every step is on record.",
  },
  {
    title: "It works without network",
    body: "A clock-in saves on the worker's phone and sends when the network returns, with the time it was made.",
  },
  {
    title: "Your data is yours",
    body: "Download everything at any time. NIN, BVN and bank account numbers are encrypted, and masked for anyone who doesn't need them.",
  },
] as const;

/** Short answers, each grounded in what the product does today (docs/PRODUCT.md). */
const FAQ = [
  {
    q: "Do I need clients to use it?",
    a: "No. Many organisations only need staff records, attendance, leave and payroll. Clients, contracts and invoices are there for organisations that bill for their work.",
  },
  {
    q: "Can office staff and shift workers share one account?",
    a: "Yes. Head office, branches and client sites sit in one record. Each has its own location and rota, and everyone is paid in the same payroll.",
  },
  {
    q: "Who holds my money?",
    a: "You do. Clients pay invoices by transfer into your own business bank account, and payroll is a bank file you upload to your own bank. Metalira never holds or moves your money.",
  },
  {
    q: "Does the worker app work offline?",
    a: "Yes. Clock-ins are saved on the phone and sent when it reconnects. The app runs in the phone's browser, so there is nothing to download from an app store.",
  },
  {
    q: "Do my workers need an email address?",
    a: "No. You add them and give each one an invite. They set a PIN, then sign in with your company code, their staff ID and the PIN.",
  },
  {
    q: "Can I bring my staff from a spreadsheet?",
    a: "Yes. Fill our template with staff, departments and line managers, plus clients and sites if you have them, and upload it once.",
  },
  {
    q: "What does Lira do without me?",
    a: "Nothing. Lira is off until an owner turns it on, only does what your role allows, and shows every change as a card you confirm. It never approves its own work and never moves money.",
  },
  {
    q: "Can I take my data out?",
    a: "Yes. Download everything at any time. Personal data such as bank account numbers is encrypted and masked.",
  },
] as const;

const arrowLink =
  "group inline-flex min-h-11 items-center gap-2 text-[15px] font-medium text-foreground no-underline hover:text-signal";

function ArrowLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className={arrowLink}>
      {children}
      <Glyph
        name="arrow"
        className="text-signal transition-transform group-hover:translate-x-1 motion-reduce:transition-none"
      />
    </Link>
  );
}

/**
 * Public landing page. Slice LP.4 (owner, 23 Dec 2026: less "AI made", as a site he likes, in our
 * own colours): the real product, large and straight, under the headline; Nigeria drawn in the
 * dots of the brand mark; and a different layout for each section, with lines and space instead
 * of cards. Every heading and line of copy is server-rendered.
 */
export default function LandingPage() {
  return (
    <>
      <section aria-labelledby="hero-title" className="relative isolate overflow-x-clip">
        <Container className="relative pt-10 pb-8 sm:pt-16 lg:pt-20 lg:pb-16">
          <div className="relative flex max-w-[640px] flex-col gap-6">
            <h1 id="hero-title" className="type-hero m-0">
              Your people, pay and business <span className="text-signal">in one place.</span>
            </h1>
            <p className="m-0 max-w-[540px] text-[17px] leading-[1.55] text-pretty text-fg-muted sm:text-[19px]">
              Workforce and business operations for any organisation in Nigeria: staff records,
              attendance, leave and payroll, with contracts and invoices if you bill clients.
            </p>
            <div data-sticky-start-hide className="flex flex-wrap gap-2 pt-1 sm:gap-3">
              <CtaLink href="/sign-up" className="max-sm:px-4">
                Set up your organisation
              </CtaLink>
              <CtaLink href="#how-it-works" variant="outline" className="max-sm:px-4">
                How it works
              </CtaLink>
            </div>
            <p className="m-0 text-sm text-fg-muted">
              Free during the pilot. Import your staff from a spreadsheet.
            </p>
          </div>
          <div className="hero-map" aria-hidden="true">
            <NigeriaMap />
          </div>
        </Container>
        <div
          id="product"
          className="mx-auto w-full max-w-[1200px] scroll-mt-28 pb-16 sm:px-4 lg:px-6 lg:pb-28"
        >
          <ProductTabs
            label="Screens of Metalira Ops"
            tabs={SCREENS}
            sidebar={<FrameSidebar />}
            topBar={<FrameTopBar />}
            screens={[
              <RotaScreen key="rota" />,
              <AttendanceScreen key="clock-in" />,
              <TimesheetsScreen key="timesheets" />,
              <PayrollScreen key="payroll" />,
              <InvoicesScreen key="invoices" />,
              <ProfitScreen key="profit" />,
              <HomeScreen key="home" />,
            ]}
          />
          <p className="m-0 mt-5 px-4 text-[13px] text-fg-muted sm:px-0 lg:text-right">
            The app as it is today, with a made-up company in it.
          </p>
        </div>
      </section>

      <section aria-labelledby="what-title" className="border-t border-line">
        <Container className="pt-16 pb-14 lg:pt-28 lg:pb-0">
          <h2 id="what-title" className="type-section m-0 max-w-[760px]">
            People and pay first.{" "}
            <span className="text-signal">Clients and invoices when you bill.</span>
          </h2>
          <div className="mt-10 grid gap-14 lg:mt-16 lg:grid-cols-2 lg:gap-0 lg:divide-x lg:divide-line">
            <div className="flex flex-col lg:pr-12">
              <h3 className="m-0 font-display text-[24px] font-medium">People and pay</h3>
              <p className="m-0 mt-3 text-[17px] leading-[1.6] text-fg-muted">
                One record for each person: job, leave, rota, clock-ins and certificates. Payroll
                reads from it, works out 2026 PAYE, pension, NSITF and ITF, and gives you a bank
                file and a payslip for everyone.
              </p>
              <ArrowLink href="/for/hr">For HR</ArrowLink>
              <div className="mt-8 lg:mt-auto lg:pt-10">
                <PayslipPaper />
              </div>
            </div>
            <div className="flex flex-col lg:pl-12">
              <h3 className="m-0 font-display text-[24px] font-medium">Clients and invoices</h3>
              <p className="m-0 mt-3 text-[17px] leading-[1.6] text-fg-muted">
                Contracts keep their rates by date, so approved hours turn into an invoice with 7.5%
                VAT. Clients pay into your own bank account, and payments are matched from your bank
                statement.
              </p>
              <ArrowLink href="/for/finance">For finance</ArrowLink>
              <div className="mt-8 lg:mt-auto lg:pt-10">
                <InvoicePaper />
              </div>
            </div>
          </div>
        </Container>
        <div className="border-y border-line">
          <Container className="grid items-center gap-8 py-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-20 lg:py-20">
            <div>
              <h3 className="m-0 font-display text-[24px] font-medium">What each site earns</h3>
              <p className="m-0 mt-3 text-[17px] leading-[1.6] text-fg-muted">
                Use both and every hour is tied to a person, a client and a payment. You see what is
                left at each site after pay and costs, and which one is losing money.
              </p>
              <ArrowLink href="/for/owners">For owners</ArrowLink>
            </div>
            <div>
              <p className="sr-only">
                A chart of what four sites have left over in October 2026. Three make money and Tin
                Can Yard is losing money.
              </p>
              <div inert className="site-bars">
                <SiteBars />
              </div>
            </div>
          </Container>
        </div>
      </section>

      <section id="organisations" aria-labelledby="organisations-title" className="scroll-mt-24">
        <Container className="py-16 lg:py-28">
          <h2 id="organisations-title" className="type-section m-0 mb-10 max-w-[720px] lg:mb-14">
            Built for the way <span className="text-signal">your people work</span>
          </h2>
          <Organisations items={ORGANISATIONS} pictures={ORGANISATION_PICTURES} start={2} />
        </Container>
      </section>

      <section
        id="freelancers"
        aria-labelledby="freelancers-title"
        className="border-t border-line"
      >
        <Container className="flex flex-col gap-x-12 gap-y-3 py-9 lg:flex-row lg:items-center">
          <Image
            src={acTechnician}
            alt="A technician on a rooftop tests an air conditioning unit."
            placeholder="blur"
            sizes="(min-width: 1024px) 216px, calc(100vw - 32px)"
            className="mb-3 h-auto w-full shrink-0 rounded-xl lg:mb-0 lg:w-[216px]"
          />
          <h2
            id="freelancers-title"
            className="m-0 shrink-0 font-display text-[21px] leading-snug font-medium lg:max-w-[250px]"
          >
            Also open to freelancers and sole proprietors
          </h2>
          <p className="m-0 max-w-[460px] text-[16px] leading-[1.55] text-fg-muted">
            Say it is just you when you set up, and you start with clients, contracts, invoices and
            payments only. Turn on staff, rotas and payroll when you hire.
          </p>
          <span className="shrink-0 lg:ml-auto">
            <ArrowLink href="/for/freelancers">For freelancers</ArrowLink>
          </span>
        </Container>
      </section>

      <section
        id="how-it-works"
        aria-labelledby="how-title"
        className="scroll-mt-24 border-t border-line"
      >
        <Container className="py-16 lg:py-28">
          <h2 id="how-title" className="type-section m-0 mb-4 max-w-[760px]">
            From the rota to payday, <span className="text-signal">one record</span>
          </h2>
          <OneShift />
          <p className="m-0 mt-12 max-w-[720px] text-[17px] leading-[1.6] text-fg-muted lg:mt-20">
            <b className="font-semibold text-foreground">Setting up takes an afternoon.</b> Add your
            organisation, fill our spreadsheet with your staff, departments and line managers, and
            publish the first rota.
          </p>
          <div className="relative mt-14 lg:mt-20">
            <Image
              src={teamYard}
              alt="A supervisor with a tablet talks to eight workers in a yard before the shift."
              placeholder="blur"
              sizes="(min-width: 1200px) 1152px, calc(100vw - 32px)"
              className="aspect-[4/3] h-auto w-full rounded-xl object-cover sm:aspect-[21/9]"
            />
            <ShiftCount />
          </div>
        </Container>
      </section>

      <section
        id="worker-app"
        aria-labelledby="worker-title"
        className="scroll-mt-24 overflow-x-clip bg-surface"
      >
        <Container className="grid items-center gap-12 pt-16 lg:grid-cols-[290px_minmax(0,1fr)_290px] lg:gap-14 lg:pt-24">
          <PhoneHome className="worker-phone max-lg:hidden" />
          <div className="flex flex-col items-start gap-5 lg:items-center lg:text-center">
            <h2 id="worker-title" className="type-section m-0">
              Clock in from a cheap phone, <span className="text-signal">even with no data</span>
            </h2>
            <p className="m-0 max-w-[480px] text-[17px] leading-[1.6] text-fg-muted">
              It opens in the phone&apos;s browser, so there is nothing to download from an app
              store. Workers sign in with a company code, a staff ID and a PIN. Shifts, leave,
              payslips and messages are in the same place.
            </p>
            <ArrowLink href="/for/workers">For workers</ArrowLink>
          </div>
          <PhoneSaved className="worker-phone mx-auto lg:mx-0" />
        </Container>
      </section>

      <section
        id="lira"
        aria-labelledby="lira-title"
        className="dark lira-band scroll-mt-20 text-foreground"
      >
        <Container className="py-16 lg:py-28">
          <LiraShowcase demos={LIRA_DEMOS} avatar={<LiraAvatar size={40} className="size-full" />}>
            <div className="flex flex-col items-start gap-4">
              <h2 id="lira-title" className="type-hero m-0">
                Meet <span className="text-signal">Lira</span>
              </h2>
              <p className="m-0 max-w-[520px] text-[17px] leading-[1.6] text-fg-muted">
                {LIRA.intro}
              </p>
              <span className="flex items-center gap-2.5 text-[15px] font-medium">
                <span aria-hidden="true" className="h-2.5 w-7 rounded-full bg-signal" />
                {LIRA.status}
              </span>
            </div>
          </LiraShowcase>
          <div className="mt-14 border-t border-line pt-8 lg:mt-20">
            <h3 className="m-0 text-[17px] font-semibold">{LIRA.safetyTitle}</h3>
            <ul className="m-0 mt-5 grid list-none gap-x-10 gap-y-4 p-0 sm:grid-cols-2 lg:grid-cols-4">
              {LIRA.safety.map((line) => (
                <li key={line} className="text-[15px] leading-normal text-fg-muted">
                  {line}
                </li>
              ))}
            </ul>
          </div>
        </Container>
      </section>

      <section aria-labelledby="trust-title">
        <Container className="grid gap-10 py-16 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-20 lg:py-28">
          <div>
            <h2 id="trust-title" className="type-section m-0 lg:sticky lg:top-32">
              Your money and your data <span className="text-signal">stay with you</span>
            </h2>
          </div>
          <ol className="m-0 list-none p-0">
            {TRUST.map((item, i) => (
              <li
                key={item.title}
                className="grid grid-cols-[44px_minmax(0,1fr)] border-t border-line py-7 last:pb-0 lg:grid-cols-[84px_minmax(0,1fr)] lg:py-10"
              >
                <span
                  aria-hidden="true"
                  className="pt-1 font-display text-[17px] font-medium text-signal tabular-nums"
                >
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div>
                  <h3 className="m-0 font-display text-[22px] leading-snug font-medium lg:text-[26px]">
                    {item.title}
                  </h3>
                  <p className="m-0 mt-2.5 max-w-[500px] text-[17px] leading-[1.6] text-fg-muted">
                    {item.body}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </Container>
      </section>

      <section
        id="pilot"
        aria-labelledby="pilot-title"
        className="scroll-mt-24 border-t border-line"
      >
        <Container className="flex flex-col items-start gap-6 pt-16 pb-14 sm:items-center sm:text-center lg:pt-28 lg:pb-20">
          <h2 id="pilot-title" className="type-section m-0 max-w-[760px]">
            Pay for the people <span className="text-signal">who worked</span>
          </h2>
          <p className="m-0 max-w-[620px] text-[17px] leading-[1.6] text-fg-muted lg:text-[19px]">
            Pricing follows the number of people who clocked in, had a timesheet or were paid that
            month. Free during the pilot. That covers every part of the product, the worker app for
            everyone on your list, and guided setup with your own data.
          </p>
        </Container>
      </section>

      <section id="faq" aria-labelledby="faq-title" className="scroll-mt-24">
        <Container className="pb-16 lg:pb-28">
          <h2
            id="faq-title"
            className="mx-auto mt-0 mb-5 max-w-[820px] font-display text-[24px] font-medium"
          >
            Before you set up
          </h2>
          <div className="mx-auto max-w-[820px] border-t border-line">
            {FAQ.map((item) => (
              <details key={item.q} className="group border-b border-line">
                <summary className="flex min-h-[60px] cursor-pointer list-none items-center justify-between gap-6 py-3 text-[17px] font-medium hover:text-signal [&::-webkit-details-marker]:hidden">
                  {item.q}
                  <Glyph
                    name="down"
                    className="size-5 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
                  />
                </summary>
                <p className="m-0 max-w-[700px] pb-6 text-[16px] leading-[1.6] text-fg-muted">
                  {item.a}
                </p>
              </details>
            ))}
          </div>
        </Container>
      </section>

      <section
        aria-labelledby="final-cta"
        className="relative overflow-hidden border-t border-line"
      >
        <Container className="flex flex-col items-start gap-9 pt-20 sm:max-lg:pb-14 lg:py-36">
          <h2 id="final-cta" className="type-hero m-0 max-w-[600px]">
            Bring last month&apos;s staff list.{" "}
            <span className="text-signal">Leave with your first payroll.</span>
          </h2>
          <CtaLink href="/sign-up">Set up your organisation</CtaLink>
        </Container>
        {/* Its spacer, on phones, is the room between the button and the sheet. */}
        <StickyStart />
        <StaffList />
      </section>
    </>
  );
}
