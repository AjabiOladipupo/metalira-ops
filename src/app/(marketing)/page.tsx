import type { Metadata } from "next";

import { ClockInPhone } from "@/components/marketing/clock-in-phone";
import { MarketingEffects } from "@/components/marketing/effects";
import { FrameSidebar, FrameTopBar } from "@/components/marketing/landing/app-frame";
import { NigeriaMap } from "@/components/marketing/landing/nigeria-map";
import { ProductTabs, type ProductTab } from "@/components/marketing/landing/product-tabs";
import {
  AttendanceScreen,
  HomeScreen,
  InvoicesScreen,
  PayrollScreen,
  ProfitScreen,
  RotaScreen,
  TimesheetsScreen,
} from "@/components/marketing/landing/screens";
import { LIRA } from "@/components/marketing/lira";
import { LiraStaticCards } from "@/components/marketing/lira-demo";
import { LiraShowcase } from "@/components/marketing/lira-showcase";
import {
  Container,
  CtaLink,
  DotList,
  Section,
  SectionHeading,
  StatusChip,
} from "@/components/marketing/primitives";
import { StickyStart } from "@/components/marketing/sticky-start";
import { WeekStrip } from "@/components/marketing/week-strip";

export const metadata: Metadata = {
  title: { absolute: "Metalira Ops · Your people, pay and business in one place" },
  description:
    "A workforce and business operations platform for Nigerian organisations. Staff records, attendance, leave and payroll in one record, with contracts, invoices, payments and margins if you bill clients.",
  alternates: { canonical: "/" },
};

/** The product picture's tabs, and the item of the app's menu each one lights. */
const SCREENS: readonly ProductTab[] = [
  { id: "home", label: "Home", section: "home" },
  { id: "rota", label: "Rota", section: "rota" },
  { id: "clock-in", label: "Clock-in", section: "rota" },
  { id: "timesheets", label: "Timesheets", section: "rota" },
  { id: "payroll", label: "Payroll", section: "pay" },
  { id: "invoices", label: "Invoices", section: "billing" },
  { id: "profit", label: "Profit by site", section: "money" },
];

const WORKFORCE = [
  "Staff records with departments, line managers and certificates",
  "Leave, probation and employment dates in one place",
  "Rotas for your own branches or for client sites",
  "Clock-in with location and selfie, even offline",
  "Payroll with 2026 PAYE, pension, NSITF and ITF, plus bank files",
];

const BUSINESS = [
  "Clients, sites and contracts with rate cards",
  "Projects split into phases, sub-jobs, KPIs and review calls",
  "Invoices drafted from approved hours, with 7.5% VAT",
  "Clients pay by transfer into your business bank account",
  "Payments matched from your bank statement, receipts sent automatically",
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

const REVENUE = [
  "Labour cost as a share of billed revenue",
  "Margin per site, client and project",
  "Work done but not yet invoiced",
  "Cash collected against next payroll",
];

const PROMISES = [
  {
    title: "Works on cheap phones",
    body: "Clock-ins save on the phone and send when the network returns.",
  },
  {
    title: "You keep the money",
    body: "Clients pay into your own business bank account. Payroll is a bank file you upload to your own bank. Metalira never holds your money.",
  },
  {
    title: "Proof, not promises",
    body: "Upload PAYE and pension receipts so you can show what was paid.",
  },
  {
    title: "Your data, exportable",
    body: "Download everything at any time. Personal data is encrypted and masked.",
  },
];

const STEPS = [
  {
    title: "Add your organisation",
    body: "Name, logo, TIN and address. Add your business bank account if you send invoices.",
  },
  {
    title: "Import your people",
    body: "Fill our template with staff, departments and line managers. Upload it once.",
  },
  {
    title: "Clock in and approve",
    body: "Staff clock in on their phones; line managers approve hours and leave.",
  },
  {
    title: "Pay, and get paid",
    body: "Run payroll to a bank file. If you bill clients, send invoices from approved hours and match payments from your bank statement.",
  },
];

/** Slice 3.0: what a services business, freelancer or sole proprietor uses. */
const FREELANCERS = [
  "Clients, contracts and dated rate cards",
  "Invoices with 7.5% VAT and the WHT each client deducts",
  "Payments matched from your bank statement",
  "Turn on staff, rotas and payroll when you hire",
];

const PILOT = [
  "Workforce Ops, Business Ops and the Revenue Layer",
  "The worker app for every person on your list",
  "Guided setup with your own data",
];

/** What the worker app does on the phone (slice LP.1), beside the clock-in demo. */
const WORKER_APP = [
  "Clock in at a branch or site with location and a selfie",
  "No data? The clock-in waits on the phone and sends later",
  "Shifts, leave, payslips and messages in one place",
  "Sign in with a company code, staff ID and PIN, no email needed",
];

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

/**
 * Public landing page, built to docs/design/prototype/Landing.dc.html and redesigned in slice
 * LP.1 (owner, 16 Dec 2026): glass, shaded 3D figures, the cursor glow, the Lira showcase, the
 * week strip, the clock-in phone and the FAQ. Every heading and line of copy is server-rendered.
 */
export default function LandingPage() {
  return (
    <>
      <section aria-labelledby="hero-title" className="relative isolate overflow-x-clip">
        <Container className="relative pt-10 pb-24 sm:pt-16 lg:pt-20 lg:pb-16">
          <div className="hero-map" aria-hidden="true">
            <NigeriaMap />
          </div>
          <div className="relative flex max-w-[640px] flex-col gap-6">
            <h1 id="hero-title" className="m-0 type-hero">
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
            <p className="m-0 max-w-[150px] text-sm text-fg-muted sm:max-w-none">
              Free during the pilot. Import your staff from a spreadsheet.
            </p>
          </div>
        </Container>
        <div id="product" className="mx-auto w-full max-w-[1200px] scroll-mt-28 pb-16 sm:px-4 lg:px-6 lg:pb-28">
          <ProductTabs
            label="Screens of Metalira Ops"
            tabs={SCREENS}
            sidebar={<FrameSidebar />}
            topBar={<FrameTopBar />}
            screens={[
              <HomeScreen key="home" />,
              <RotaScreen key="rota" />,
              <AttendanceScreen key="clock-in" />,
              <TimesheetsScreen key="timesheets" />,
              <PayrollScreen key="payroll" />,
              <InvoicesScreen key="invoices" />,
              <ProfitScreen key="profit" />,
            ]}
          />
          <p className="m-0 mt-5 px-4 text-[13px] text-fg-muted sm:px-0 lg:text-right">
            The app as it is today, with a made-up company in it.
          </p>
        </div>
      </section>

      <Section id="what" tone="surface" aria-labelledby="product-title">
        <SectionHeading
          id="product-title"
          eyebrow="Product"
          title="People and pay first. Clients and invoices when you bill."
          intro="Use either tool alone. Use both and every hour worked is tied to a client, an invoice and a payment."
        />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <article data-tilt className="glass flex flex-col gap-3.5 rounded-xl p-6">
            <h3 className="m-0 font-display text-[25px] leading-tight font-bold">Workforce Ops</h3>
            <DotList items={WORKFORCE} />
          </article>
          <article data-tilt className="glass flex flex-col gap-3.5 rounded-xl p-6">
            <h3 className="m-0 font-display text-[25px] leading-tight font-bold">Business Ops</h3>
            <DotList items={BUSINESS} />
          </article>
          <article
            data-tilt
            className="shadow-float flex flex-col gap-3.5 rounded-xl bg-foreground p-6 text-background md:col-span-2 xl:col-span-1"
          >
            <h3 className="m-0 font-display text-[25px] leading-tight font-bold">Revenue Layer</h3>
            <p className="m-0 text-[15px] leading-[1.55] opacity-80">
              What you see when you use both tools.
            </p>
            <DotList items={REVENUE} hollow />
          </article>
        </div>
        <ul className="m-0 grid list-none gap-6 p-0 sm:grid-cols-2 lg:grid-cols-4 lg:gap-4">
          {PROMISES.map((promise) => (
            <li key={promise.title} className="flex flex-col gap-1.5">
              <span className="text-base font-semibold">{promise.title}</span>
              <span className="text-[15px] leading-normal text-fg-muted">{promise.body}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="organisations" aria-labelledby="organisations-title">
        <SectionHeading
          id="organisations-title"
          eyebrow="Any organisation"
          title="Built for the way your people work"
          intro="In an office, on a shop floor, in a factory or at a client's site, everyone sits in the same record."
        />
        <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3">
          {ORGANISATIONS.map((organisation) => (
            <li
              key={organisation.title}
              data-tilt
              className="glass flex flex-col gap-2.5 rounded-xl p-[22px]"
            >
              <h3 className="m-0 text-[17px] font-semibold">{organisation.title}</h3>
              <p className="m-0 text-[15px] leading-normal text-fg-muted">{organisation.body}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="week" aria-labelledby="week-title" className="pt-0 lg:pt-0">
        <SectionHeading
          id="week-title"
          eyebrow="How a week runs"
          title="From the rota to payday, one record"
          intro="Each step uses what the one before it recorded. Nobody types the same hours twice."
        />
        <WeekStrip />
      </Section>

      <Section id="worker-app" tone="surface" aria-labelledby="worker-title">
        <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)] lg:gap-16">
          <div className="flex flex-col gap-6">
            <SectionHeading
              id="worker-title"
              eyebrow="The worker app"
              title="Clock in from a cheap phone, even with no data"
              intro="Workers open the app at the branch, factory or site, tap Clock in and get on with the day. Their line manager sees it on the timesheet."
            />
            <DotList items={WORKER_APP} className="text-base" />
            <CtaLink href="/for/workers" variant="outline" className="self-start">
              For workers
            </CtaLink>
          </div>
          <ClockInPhone />
        </div>
      </Section>

      <Section id="freelancers" aria-labelledby="freelancers-title">
        <div
          data-tilt
          className="glass grid items-start gap-8 rounded-xl p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)] lg:gap-12 lg:p-10"
        >
          <div className="flex flex-col gap-5">
            <SectionHeading
              id="freelancers-title"
              eyebrow="Working on your own"
              title="Also open to freelancers and sole proprietors"
              intro="Tell us it is just you when you set up, and Metalira Ops starts with Business Ops only: no rotas, staff or payroll until you hire."
            />
            <CtaLink href="/for/freelancers" variant="outline" className="self-start">
              For freelancers
            </CtaLink>
          </div>
          <DotList items={FREELANCERS} className="text-base" />
        </div>
      </Section>

      <Section id="how-it-works" aria-labelledby="how-title" className="pt-0 lg:pt-0">
        <SectionHeading id="how-title" eyebrow="How it works" title="Running in an afternoon" />
        <ol className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((step, i) => (
            <li
              key={step.title}
              data-tilt
              className="glass flex flex-col gap-2.5 rounded-xl p-[22px]"
            >
              <span aria-hidden="true" className="type-kpi">
                {String(i + 1).padStart(2, "0")}
              </span>
              <span className="text-[17px] font-semibold">{step.title}</span>
              <span className="text-[15px] leading-normal text-fg-muted">{step.body}</span>
            </li>
          ))}
        </ol>
      </Section>

      <section
        id="lira"
        aria-labelledby="lira-title"
        className="relative isolate scroll-mt-20 overflow-x-clip bg-surface"
      >
        <div aria-hidden="true" className="dot-field absolute inset-0 -z-10" />
        <Container className="flex flex-col gap-8 py-14 lg:gap-10 lg:py-[72px]">
          <div className="flex max-w-[720px] flex-col gap-4">
            <StatusChip>{LIRA.status}</StatusChip>
            <h2 id="lira-title" className="m-0 type-mkt-h3 lg:type-mkt-h2">
              {LIRA.title}
            </h2>
            <p className="m-0 text-[17px] leading-[1.55] text-fg-muted">{LIRA.intro}</p>
          </div>
          <LiraShowcase />
          <LiraStaticCards />
          <div className="flex flex-col gap-3.5 border-t border-line pt-6">
            <h3 className="m-0 text-[17px] font-semibold">{LIRA.safetyTitle}</h3>
            <DotList items={LIRA.safety} className="grid gap-x-8 sm:grid-cols-2" />
          </div>
        </Container>
      </section>

      <Section id="pilot" aria-labelledby="pilot-title">
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)] lg:gap-12">
          <div className="flex flex-col gap-6">
            <SectionHeading
              id="pilot-title"
              eyebrow="Pilot"
              title="Pay for the people who worked"
              intro="Pricing follows the number of people who clocked in, had a timesheet or were paid that month. Free during the pilot."
            />
            <CtaLink href="/sign-up" className="self-start">
              Start setup
            </CtaLink>
          </div>
          <div data-tilt className="glass flex flex-col gap-4 rounded-xl p-6">
            <span className="type-label text-fg-muted">During the pilot</span>
            <DotList items={PILOT} />
          </div>
        </div>
      </Section>

      <Section id="faq" tone="surface" aria-labelledby="faq-title">
        <SectionHeading id="faq-title" eyebrow="Questions" title="Before you set up" />
        <div className="grid gap-3 lg:grid-cols-2">
          {FAQ.map((item) => (
            <details key={item.q} className="group glass self-start rounded-xl">
              <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-5 py-3 text-[17px] font-semibold [&::-webkit-details-marker]:hidden">
                {item.q}
                <span
                  aria-hidden="true"
                  className="relative size-4 shrink-0 transition-transform duration-200 group-open:rotate-45 motion-reduce:transition-none"
                >
                  <span className="absolute inset-x-0 top-1/2 h-[1.5px] -translate-y-1/2 bg-current" />
                  <span className="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-current" />
                </span>
              </summary>
              <p className="m-0 px-5 pb-5 text-[15px] leading-normal text-fg-muted">{item.a}</p>
            </details>
          ))}
        </div>
      </Section>

      <Section
        aria-labelledby="final-cta"
        className="lg:flex-row lg:items-center lg:justify-between"
      >
        <h2 id="final-cta" className="m-0 max-w-[640px] type-mkt-h3 lg:type-mkt-h2">
          Bring last month&apos;s staff list. Leave with your first payroll.
        </h2>
        <CtaLink href="/sign-up" className="self-start lg:self-auto">
          Set up your organisation
        </CtaLink>
      </Section>

      <StickyStart />
      <MarketingEffects />
    </>
  );
}
