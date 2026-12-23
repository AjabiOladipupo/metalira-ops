import { Status, StatusDot } from "@/components/status";
import { WorkerAvatar } from "@/components/worker-avatar";
import { expiryLabel } from "@/lib/certificates/expiry";
import { formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";
import {
  PROBATION_STATE_LABELS,
  probationCountdown,
  probationEndDate,
  probationState,
} from "@/lib/probation";
import { cn } from "@/lib/utils";

import { Paper, paperLabel } from "./documents";
import { INVOICES, outstanding, PAY_RUN, PAYSLIP, sum } from "./sample";
import { Btn, label, PageTitle, RunSteps, Screen, SectionTabs } from "./screens";

/**
 * Pieces of the app the role pages show and the landing doesn't (slice LP.5): each copies a real
 * page's words, order and number formats, with the landing's made-up company. Callers wrap a piece
 * in `inert` with a sentence for screen readers; the ones that stand alone do it themselves.
 */

const h = "font-display text-[19px] leading-tight font-medium";

/* ----------------------------------------------------------------- pay runs */

/** The turn box of a pay run (src/app/app/payroll/_components/run-top.tsx). */
export function PayTurn() {
  return (
    <div>
      <p className="sr-only">
        On the November 2026 run, the owner sees: Your turn, approve or return this run, with one
        button, Check and approve.
      </p>
      <div
        inert
        className="flex flex-col gap-4 rounded-xl border border-foreground bg-background p-5 sm:flex-row sm:items-center sm:justify-between lg:p-7"
      >
        <span className="flex flex-col gap-1.5">
          <span className="text-[14px] text-signal">November 2026: Main run</span>
          <span className="flex items-start gap-3 text-[18px] font-semibold lg:text-[20px]">
            <StatusDot tone="action" className="mt-2.5" />
            Your turn: approve or return this run
          </span>
          <span className="text-[15px]">
            {PAY_RUN.people} workers · net pay {formatNaira(PAY_RUN.net, { whole: true })}. Check it
            against the last run and the problems HR looked at.
          </span>
          <span className="text-[14px] text-fg-muted">By 25 Nov 2026, pay day.</span>
        </span>
        <Btn primary className="h-11 px-5 text-[14px]">
          Check and approve
        </Btn>
      </div>
    </div>
  );
}

/** Who does each step of a pay run, and who can't (docs: rule 10, two people). */
const STEPS = [
  { step: "Prepared", who: "Oluwaseun Adeyemi", role: "HR", when: "20 Nov, 10:12" },
  { step: "Approved", who: "Waiting for you", role: "Owner", when: "Never the person who prepared it" },
  { step: "Bank file", who: "Finance makes it", role: "You upload it to your bank", when: "After approval" },
  { step: "Released", who: "Someone who didn't prepare it or make the file", role: "Owner or Finance", when: "Then payslips open" },
] as const;

const FINANCE_STEPS = [
  { step: "Prepared", who: "Oluwaseun Adeyemi", role: "HR", when: "20 Nov, 10:12" },
  { step: "Approved", who: "Adaeze Okonkwo", role: "Owner", when: "23 Nov, 08:30" },
  { step: "Bank file", who: "You make it", role: "Upload it to your own bank", when: "Your turn" },
  {
    step: "Released",
    who: "Someone who didn't prepare it or make the file",
    role: "Owner or Finance",
    when: "Then payslips open",
  },
] as const;

/** `owner`: seen by the owner about to approve; otherwise by finance, with the run approved. */
export function WhoDidWhat({ owner = true }: { owner?: boolean }) {
  const at = owner ? 1 : 2;
  return (
    <ol className="m-0 grid list-none gap-6 p-0 sm:grid-cols-2 lg:grid-cols-4 lg:gap-0 lg:divide-x lg:divide-line">
      {(owner ? STEPS : FINANCE_STEPS).map((s, i) => (
        <li key={s.step} className="flex flex-col gap-1 lg:px-6 lg:first:pl-0 lg:last:pr-0">
          <span className="flex items-center gap-2.5 text-[15px] font-semibold">
            <StatusDot tone={i < at ? "done" : i === at ? "action" : "pending"} />
            {s.step}
          </span>
          <span className="mt-1 text-[16px]">{s.who}</span>
          <span className="text-[14px] text-fg-muted">{s.role}</span>
          <span className="text-[14px] text-fg-muted tabular-nums">{s.when}</span>
        </li>
      ))}
    </ol>
  );
}

/* --------------------------------------------------------------------- rota */

/** The Uncovered tray of the rota, with one place open (roster-board.tsx). */
export function UncoveredShift() {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-background p-4 text-[13px]">
      <span className="flex items-baseline justify-between">
        <span className={h}>Uncovered</span>
        <span className="font-semibold tabular-nums">2 open</span>
      </span>
      {(
        [
          ["Reception", "Thu 26 Nov · 08:00–17:00", "Bola Kareem", "Bola"],
          ["Night gate", "Sat 28 Nov · 19:00–07:00", "Tunde Akin", "Tunde"],
        ] as const
      ).map(([post, when, name, first]) => (
        <span key={post} className="flex flex-col gap-2 rounded-lg bg-surface p-3.5">
          <span className="text-[14px] font-semibold">{post}</span>
          <span className="text-fg-muted tabular-nums">{when}</span>
          <span>
            Suggested: <b>{name}</b> · Mapped here
          </span>
          <span className="flex flex-wrap gap-2">
            <Btn className="bg-background">Assign {first}</Btn>
            <Btn className="border-transparent">Someone else</Btn>
          </span>
        </span>
      ))}
    </div>
  );
}


/* ------------------------------------------------------------------- people */

const TODAY = "2026-11-23";

function Facts({ title, facts }: { title: string; facts: readonly (readonly [string, string])[] }) {
  return (
    <div className="flex flex-col gap-3.5 border-t border-line pt-5">
      <span className={h}>{title}</span>
      <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-4 @2xl:grid-cols-3">
        {facts.map(([k, v]) => (
          <div key={k} className="flex flex-col gap-0.5">
            <dt className={label}>{k}</dt>
            <dd className="m-0 text-[14px]">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A person's page, on Overview (src/app/app/people/[id]). */
export function PersonScreen() {
  const ends = probationEndDate("2026-09-28", 3);
  return (
    <Screen describe="Zainab Yusuf's record: receptionist, active, with tabs for pay and bank, time and leave, and documents. Below, her department, line manager, site, employment type and start date, and when her probation ends.">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-4">
          <WorkerAvatar workerId="halima-36" name="Zainab Yusuf" size={56} />
          <PageTitle title="Zainab Yusuf">Receptionist · PGS-0163</PageTitle>
        </span>
        <Btn className="@max-2xl:hidden">Edit details</Btn>
      </div>
      <span className="flex flex-wrap gap-x-6 gap-y-1">
        <Status tone="done" className="text-[13px]">
          Active
        </Status>
      </span>
      <SectionTabs
        items={["Overview", "Pay and bank", "Time and leave", "Documents", "More"]}
        current="Overview"
      />
      <div className="flex flex-col gap-6 [&>:first-child]:border-t-0 [&>:first-child]:pt-0">
        <Facts
          title="Job and mapping"
          facts={[
            ["Department", "Front desk"],
            ["Line manager", "Ada Obi"],
            ["Site", "Ikeja Retail Park"],
            ["Employment type", "Permanent"],
            ["Start date", formatDate("2026-09-28")],
          ]}
        />
        <Facts
          title="Probation"
          facts={[
            ["Status", "On probation"],
            ["Started", formatDate("2026-09-28")],
            ["Probation ends", `${formatDate(ends)} · ${probationCountdown(ends, TODAY)}`],
          ]}
        />
      </div>
    </Screen>
  );
}

const LEAVE = [
  ["Ada Okafor", "Front desk", "Annual leave", "26 Nov", "1 day", "Approved · Ada Obi", "Yours to decide", "Decide"],
  ["Tunde Akin", "Security", "Annual leave", "7–11 Dec", "5 days", "Approved · Emeka Eze", "Yours to decide", "Decide"],
  ["Ibrahim Musa", "Security", "Annual leave", "14–18 Dec", "5 days", "Waiting · Emeka Eze", "After line manager", "Open"],
  ["Grace Udo", "Stores", "Sick leave", "20 Nov", "1 day", "Approved · Ada Obi", "Approved · Oluwaseun Adeyemi", "Open"],
] as const;

/** The leave requests table: line manager first, then HR (src/app/app/leave). */
export function LeaveRequests() {
  return (
    <div className="@container">
      <p className="sr-only">
        Leave requests, each with its dates, its days and where it stands: the line manager decides
        first, then HR. Two are HR&apos;s to decide now.
      </p>
      <div inert>
        <table className="hidden w-full border-collapse text-left text-[14px] @3xl:table">
          <thead>
            <tr className="border-b border-foreground">
              {["Employee", "Type", "Dates", "Days", "Line manager", "HR", ""].map((t) => (
                <th key={t} className="py-3 pr-4 text-[13px] font-semibold">
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LEAVE.map(([name, department, type, dates, days, manager, hr, action]) => (
              <tr key={name} className="border-b border-line">
                <td className="py-4 pr-4">
                  <span className="block font-semibold">{name}</span>
                  <span className="text-[13px] text-fg-muted">{department}</span>
                </td>
                <td className="pr-4">{type}</td>
                <td className="pr-4 whitespace-nowrap tabular-nums">{dates}</td>
                <td className="pr-4 whitespace-nowrap tabular-nums">{days}</td>
                <td className="pr-4">
                  <Decision text={manager} />
                </td>
                <td className="pr-4">
                  <Decision text={hr} />
                </td>
                <td className="text-right">
                  <Btn primary={action === "Decide"}>{action}</Btn>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="m-0 list-none p-0 @3xl:hidden">
          {LEAVE.map(([name, , type, dates, days, manager, hr, action]) => (
            <li
              key={name}
              className="flex items-center justify-between gap-3 border-b border-line py-4 text-[13px] first:border-t first:border-t-foreground"
            >
              <span className="flex min-w-0 flex-col gap-1">
                <span className="text-[15px] font-semibold">{name}</span>
                <span className="tabular-nums">
                  {type} · {dates} · {days}
                </span>
                <Decision text={hr === "After line manager" ? manager : hr} />
              </span>
              <Btn primary={action === "Decide"}>{action}</Btn>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Decision({ text }: { text: string }) {
  const mine = text === "Yours to decide";
  return (
    <span className={cn("flex items-center gap-2 text-[13px]", mine && "font-semibold")}>
      <StatusDot tone={mine ? "action" : text.startsWith("Approved") ? "done" : "pending"} />
      {text}
    </span>
  );
}

const PROBATIONS = [
  ["Samuel Ajayi", "Security guard · PGS-0158", "2026-09-07"],
  ["Zainab Yusuf", "Receptionist · PGS-0163", "2026-09-28"],
  ["Bola Kareem", "Receptionist · PGS-0171", "2026-10-05"],
] as const;

/** Who is on probation, soonest first (src/app/app/people/probation). */
export function ProbationDates() {
  return (
    <DateRows
      describe="Probation: three people with their start dates and how many days are left."
      rows={PROBATIONS.map(([name, sub, start]) => {
        const ends = probationEndDate(start, 3);
        const state = probationState({ endsOn: ends, decision: null, workerActive: true }, TODAY);
        return {
          name,
          sub: `${sub} · started ${formatDate(start)}`,
          when: PROBATION_STATE_LABELS[state],
          tone: state === "due" ? ("action" as const) : ("pending" as const),
          note: `Ends ${formatDate(ends)} · ${probationCountdown(ends, TODAY)}`,
        };
      })}
    />
  );
}

const CERTIFICATES = [
  ["Emeka Nwosu", "Guard licence", "Apapa Warehouse", "2026-11-16"],
  ["Yusuf Lawal", "First aid", "Yaba office", "2026-12-04"],
  ["Kunle Bamidele", "Guard licence", "Lekki Estate", "2026-12-15"],
] as const;

/** Certificates that have run out or soon will (src/app/app/people/certificates). */
export function CertificateDates() {
  return (
    <DateRows
      describe="Certificates: one has expired and two expire soon, each with a Remind button."
      remind
      rows={CERTIFICATES.map(([name, type, site, expires]) => ({
        name,
        sub: `${type} · ${site}`,
        when: expiryLabel(expires, 30, TODAY),
        tone: expires < TODAY ? ("action" as const) : ("partial" as const),
      }))}
    />
  );
}

function DateRows({
  describe,
  rows,
  remind = false,
}: {
  describe: string;
  rows: readonly {
    name: string;
    sub: string;
    when: string;
    tone: "action" | "partial" | "pending";
    note?: string;
  }[];
  remind?: boolean;
}) {
  return (
    <>
      <p className="sr-only">{describe}</p>
      <ul inert className="m-0 list-none p-0">
        {rows.map((r) => (
          <li
            key={r.name}
            className="flex items-center justify-between gap-4 border-t border-line py-4"
          >
            <span className="flex min-w-0 flex-col gap-1">
              <span className="text-[15px] font-semibold">{r.name}</span>
              <span className="text-[13px] text-fg-muted">{r.sub}</span>
              <Status tone={r.tone} className="text-[13px]">
                {r.when}
              </Status>
              {r.note ? <span className="text-[13px] text-fg-muted">{r.note}</span> : null}
            </span>
            {remind ? <Btn>Remind</Btn> : null}
          </li>
        ))}
      </ul>
    </>
  );
}

/** A worker's bank change waiting for a second person (bank-change-card.tsx). */
export function BankChange() {
  return (
    <>
      <p className="sr-only">
        A bank change for Kunle Bamidele, raised from his phone, waiting for a second person:
        Approve or Reject.
      </p>
      <div inert className="flex flex-col gap-5 rounded-xl border border-foreground bg-background p-5 lg:p-7">
        <span className="flex flex-wrap items-start justify-between gap-2">
          <span className="flex flex-col">
            <span className="text-[17px] font-semibold">Kunle Bamidele</span>
            <span className="text-[13px] text-fg-muted">PGS-0126</span>
          </span>
          <Status tone="action" className="text-[13px]">
            Waiting for your approval
          </Status>
        </span>
        <dl className="m-0 grid gap-4 sm:grid-cols-3">
          {(
            [
              ["New account", "•••• 4417"],
              ["Replaces", "•••• 0932"],
              ["Raised by", "Kunle Bamidele, from their phone"],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="flex flex-col gap-1">
              <dt className={label}>{k}</dt>
              <dd className="m-0 text-[15px] tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        <span className="flex gap-2">
          <Btn primary>Approve</Btn>
          <Btn>Reject</Btn>
        </span>
      </div>
    </>
  );
}

/* ----------------------------------------------------------------- finance */

/** The Pay step of a run, with the bank file ready (payroll/_components/pay-step.tsx). */
export function BankFileScreen() {
  const net = formatNaira(PAY_RUN.net);
  return (
    <Screen
      describe={`The November 2026 pay run at the Pay step: the bank file is ready with ${PAY_RUN.people} workers, total ${net}, nobody left out. Finance downloads it and uploads it to the company's own bank, then someone who didn't prepare the run or make the file releases it.`}
    >
      <div className="flex flex-wrap items-end justify-between gap-2">
        <PageTitle title="Run November 2026 payroll">
          {PAY_RUN.people} workers · net pay {formatNaira(PAY_RUN.net, { whole: true })} · rule set
          NTA 2025 v1
        </PageTitle>
        <Status tone="done" className="text-[13px]">
          Approved
        </Status>
      </div>
      <div className="flex flex-col gap-1 rounded-xl border border-foreground px-4 py-3.5 text-[13px]">
        <span className="flex items-start gap-2.5 text-[16px] font-semibold">
          <StatusDot tone="action" className="mt-2" />
          Your turn: download the bank file and upload it to your bank
        </span>
        <span className="text-fg-muted">
          Then someone who didn&apos;t prepare the run or make the file releases it.
        </span>
      </div>
      <RunSteps at={3} />
      <div className="flex flex-col gap-1">
        <span className={h}>Bank file ready</span>
        <span className="text-[13px] text-fg-muted">
          Upload the file to the company&apos;s own bank as a bulk payment. Metalira never holds or
          moves the money.
        </span>
      </div>
      <div className="grid gap-2.5 @2xl:grid-cols-3">
        {(
          [
            ["Workers in the file", String(PAY_RUN.people)],
            ["Total", net],
            ["Left out", "0"],
          ] as const
        ).map(([k, v]) => (
          <span key={k} className="flex flex-col gap-1 rounded-xl border border-line p-4">
            <span className={label}>{k}</span>
            <span className="font-display text-[19px] font-medium tabular-nums">{v}</span>
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Btn primary>Download the file</Btn>
        <span className="text-[13px] text-fg-muted">
          The link works for 60 seconds. Every download is recorded.
        </span>
      </div>
      <div className="flex flex-col gap-1.5 rounded-xl border border-line p-4 text-[13px]">
        <span className={h}>After you upload it</span>
        <span className="text-fg-muted">
          Confirm the file went to the bank. This releases the run: workers can see their payslips,
          and the file can&apos;t be replaced.
        </span>
      </div>
    </Screen>
  );
}

const year = (kobo: Kobo) => kobo * 12n;
const GROSS = sum(PAYSLIP.earned.map(([, k]) => k));
const PENSION = PAYSLIP.takenOut[1][1];
const RENT = 36_000_000n;
const RELIEF = (RENT * 20n) / 100n;
const TAXABLE = year(GROSS) - year(PENSION) - RELIEF;
const BAND_FREE = 80_000_000n;
const TAX_YEAR = ((TAXABLE - BAND_FREE) * 15n) / 100n;

/** "How Ibrahim Musa's PAYE is worked out": the run page's own explanation, for PAYSLIP. */
export function PayeWorking() {
  const n = (kobo: Kobo) => formatNaira(kobo, { whole: true });
  const rows: readonly { name: string; value: string; strong?: boolean }[] = [
    { name: `Gross pay (${n(GROSS)} × 12)`, value: n(year(GROSS)) },
    { name: "Less employee pension 8%", value: `-${n(year(PENSION))}` },
    { name: `Less rent relief, 20% of ${n(RENT)} rent (cap ${n(50_000_000n)})`, value: `-${n(RELIEF)}` },
    { name: "Taxable income", value: n(TAXABLE), strong: true },
    { name: `First ${n(BAND_FREE)} at 0%`, value: n(0n) },
    { name: `Next ${n(TAXABLE - BAND_FREE)} at 15%`, value: n(TAX_YEAR) },
    { name: "Monthly PAYE", value: n(TAX_YEAR / 12n), strong: true },
  ];
  return (
    <>
      <p className="sr-only">
        How one worker&apos;s PAYE is worked out, line by line, from yearly gross pay to the month&apos;s
        tax of {n(TAX_YEAR / 12n)}.
      </p>
      <div inert>
        <span className="font-display text-[19px] font-medium lg:text-[22px]">
          How {PAYSLIP.name}&apos;s PAYE is worked out
        </span>
        <dl className="m-0 mt-4 text-[15px] lg:text-[16px]">
          {rows.map((r) => (
            <div
              key={r.name}
              className={cn(
                "flex justify-between gap-6 border-t py-3",
                r.strong ? "border-foreground font-semibold" : "border-line",
              )}
            >
              <dt>{r.name}</dt>
              <dd className="m-0 whitespace-nowrap tabular-nums">{r.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  );
}

const find = (number: string) => {
  const found = INVOICES.find((i) => i.number === number);
  if (!found) throw new Error(`No sample invoice ${number}`);
  return found;
};
/** An invoice's WHT at 2% of the work before 7.5% VAT. */
const whtOf = (total: Kobo) => (((total * 1000n) / 1075n) * 2n) / 100n;

/**
 * Three credits on the bank statement and the invoices they pay, with the app's own reasons
 * (src/lib/billing/matching.ts).
 */
export function MatchedPayments() {
  const full = find("INV-0419");
  const part = find("INV-0420");
  const late = find("INV-0417");
  const wht = whtOf(late.total);
  const rows = [
    {
      bank: "TRF/MARINA RETAIL/INV-0419",
      date: "17 Nov 2026",
      amount: full.total,
      invoice: full,
      reason: "Exact match",
      note: "Paid in full",
      waits: false,
    },
    {
      bank: "GREENFIELD ESTATES INV-0420",
      date: "19 Nov 2026",
      amount: part.paid,
      invoice: part,
      reason: "Part payment",
      note: `${formatNaira(outstanding(part))} stays outstanding`,
      waits: false,
    },
    {
      bank: "HARBOUR FREIGHT INV-0417",
      date: "23 Nov 2026",
      amount: late.total - wht,
      invoice: late,
      reason: "Suggested match",
      note: `After ${formatNaira(wht)} withholding tax`,
      waits: true,
    },
  ];
  return (
    <>
      <p className="sr-only">
        Three credits on a bank statement, each joined to the invoice it pays: one in full, one in
        part, and one short by the withholding tax, which waits for a person to accept it.
      </p>
      <div inert>
        <div className="match-row pb-3 text-[13px] font-semibold max-lg:hidden">
          <span>On your bank statement</span>
          <span />
          <span>In Metalira Ops</span>
        </div>
        {rows.map((r) => (
          <div key={r.bank} className="match-row border-t border-line py-5 lg:py-7">
            <span className="flex flex-col gap-1">
              <span className="font-mono text-[12px] break-words text-fg-muted">{r.bank}</span>
              <span className="font-display text-[21px] font-medium tabular-nums lg:text-[25px]">
                {formatNaira(r.amount)}
              </span>
              <span className="text-[13px] text-fg-muted">{r.date}</span>
            </span>
            <span className={cn("match-join", r.waits && "match-join-waits")}>
              <span className="bg-background px-3 text-[13px] font-medium">{r.reason}</span>
            </span>
            <span className="flex items-center justify-between gap-4">
              <span className="flex flex-col gap-1">
                <span className="text-[15px] font-semibold">
                  {r.invoice.number} · {r.invoice.client}
                </span>
                <span className="text-[14px] tabular-nums">{r.note}</span>
              </span>
              {r.waits ? <Btn primary>Accept match</Btn> : null}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

/* -------------------------------------------------------------- freelancers */

/** A one-person business and one invoice of it: work, 7.5% VAT, and the 2% its client keeps. */
const STUDIO = "Okoro Design Studio";
const JOB = 35_000_000n;
const SUPPORT = 15_000_000n;
const WORK = JOB + SUPPORT;
export const STUDIO_INVOICE = {
  vat: (WORK * 75n) / 1000n,
  wht: (WORK * 2n) / 100n,
  total: WORK + (WORK * 75n) / 1000n,
};

export function StudioInvoice() {
  const rows = [
    ["Brand design", "1 job", JOB],
    ["Website support", "1 month", SUPPORT],
  ] as const;
  return (
    <Paper
      company={STUDIO}
      mark={
        <span className="grid size-10 shrink-0 place-items-center rounded-full border-[7px] border-foreground" />
      }
      address="8 Allen Avenue, Ikeja, Lagos"
      describe={`A freelancer's invoice to Marina Retail: brand design and a month of website support, ${formatNaira(WORK)} plus 7.5% VAT, total due ${formatNaira(STUDIO_INVOICE.total)}, with the withholding tax the client may deduct.`}
      title="Invoice"
      sub="INV-0012 · 2 Nov 2026"
      line="Due 16 Nov 2026"
    >
      <span className="flex flex-col text-[13px]">
        <span className={paperLabel}>Bill to</span>
        <span className="mt-1 font-semibold">Marina Retail</span>
        <span className="text-fg-muted">22 Awolowo Road, Ikoyi, Lagos</span>
      </span>
      <div className="flex flex-col text-[13px]">
        <span className={cn(paperLabel, "flex justify-between border-b border-foreground pb-2")}>
          Description <span>Amount</span>
        </span>
        {rows.map(([name, unit, kobo]) => (
          <span key={name} className="flex justify-between gap-3 border-b border-line py-2.5">
            <span className="flex flex-col">
              {name}
              <span className="text-[12px] text-fg-muted">
                {unit} at {formatNaira(kobo)}
              </span>
            </span>
            <span className="tabular-nums">{formatNaira(kobo)}</span>
          </span>
        ))}
      </div>
      <dl className="m-0 flex flex-col gap-2 rounded-lg bg-surface p-4 text-[13px] sm:ml-auto sm:w-[300px]">
        <div className="flex justify-between">
          <dt>Subtotal</dt>
          <dd className="m-0 tabular-nums">{formatNaira(WORK)}</dd>
        </div>
        <div className="flex justify-between">
          <dt>VAT 7.5%</dt>
          <dd className="m-0 tabular-nums">{formatNaira(STUDIO_INVOICE.vat)}</dd>
        </div>
        <div className="flex justify-between border-t border-foreground pt-2 text-[15px] font-bold">
          <dt>Total due</dt>
          <dd className="m-0 tabular-nums">{formatNaira(STUDIO_INVOICE.total)}</dd>
        </div>
      </dl>
      <span className="text-[12px] text-fg-muted">
        If you deduct WHT: {formatNaira(STUDIO_INVOICE.wht)}; please send the credit note.
      </span>
    </Paper>
  );
}

/** Two versions of a contract's rate card (contracts/[contractId], Rate card tab). */
export function RateVersions() {
  const n = (kobo: Kobo) => formatNaira(kobo, { whole: true });
  const versions = [
    { dates: "From 1 Nov 2026", state: "In force", tone: "done", job: JOB, month: SUPPORT },
    {
      dates: "1 May 2026 to 31 Oct 2026",
      state: "Ended",
      tone: "partial",
      job: 30_000_000n,
      month: 12_000_000n,
    },
  ] as const;
  return (
    <>
      <p className="sr-only">
        A contract&apos;s rate card in two dated versions: the one in force from 1 November 2026, and
        the one that ended the day before.
      </p>
      <div inert className="flex flex-col gap-8">
        {versions.map((v) => (
          <div key={v.dates} className={cn(v.tone === "partial" && "text-fg-muted")}>
            <span className="flex items-baseline justify-between gap-3 border-b border-foreground pb-2.5">
              <span className="text-[15px] font-semibold">{v.dates}</span>
              <Status tone={v.tone} className="text-[13px]">
                {v.state}
              </Status>
            </span>
            {(
              [
                ["Brand design", `${n(v.job)} a job`],
                ["Website support", `${n(v.month)} a month`],
              ] as const
            ).map(([name, rate]) => (
              <span
                key={name}
                className="flex justify-between gap-3 border-b border-line py-3 text-[15px]"
              >
                <span>
                  {name}
                  <span className="block text-[13px] text-fg-muted">Services · 2%</span>
                </span>
                <span className="font-medium whitespace-nowrap tabular-nums">{rate}</span>
              </span>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

/** The sum behind a short payment, set large: invoiced, less WHT, received. */
export function ShortPayment() {
  const n = (kobo: Kobo) => formatNaira(kobo, { whole: true });
  const { total, wht } = STUDIO_INVOICE;
  const parts = [
    ["Invoiced", n(total)],
    ["Kept by the client as WHT, 2% of the work", `− ${n(wht)}`],
    ["Reaches your bank", n(total - wht)],
  ] as const;
  return (
    <>
      <p className="sr-only">
        An example: {n(total)} invoiced, less {n(wht)} withholding tax, leaves {n(total - wht)} in
        your bank.
      </p>
      <dl inert className="short-payment m-0">
        {parts.map(([name, value], i) => (
          <div key={name} className="flex flex-col-reverse gap-2">
            <dt className="text-[14px] text-fg-muted lg:text-[15px]">{name}</dt>
            <dd
              className={cn(
                "m-0 font-display text-[40px] leading-none font-medium tracking-[-0.03em] whitespace-nowrap tabular-nums lg:text-[56px]",
                i === 2 && "text-signal",
              )}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** That payment on Money in, matched and receipted (collections). */
export function StudioMatched() {
  const { total, wht } = STUDIO_INVOICE;
  return (
    <>
      <p className="sr-only">
        On Money in, the payment from Marina Retail is matched to INV-0012 after the withholding tax,
        and receipt RCT-0009 is emailed.
      </p>
      <div inert className="flex flex-col gap-4 rounded-xl border border-line bg-background p-5 lg:p-6">
        <span className="flex flex-wrap items-start justify-between gap-2">
          <span className="flex flex-col gap-1">
            <span className="text-[15px] font-semibold">MARINA RETAIL INV-0012</span>
            <span className="text-[13px] text-fg-muted">
              Imported 17 Nov 2026 · value date 16 Nov 2026
            </span>
          </span>
          <span className="font-display text-[22px] font-medium tabular-nums">
            {formatNaira(total - wht)}
          </span>
        </span>
        <span className="flex flex-col gap-1.5 border-t border-line pt-4 text-[14px]">
          <Status tone="done">Matched Marina Retail</Status>
          <span>Matches INV-0012 after {formatNaira(wht)} withholding tax.</span>
          <span className="text-fg-muted">Receipt RCT-0009 emailed</span>
        </span>
      </div>
    </>
  );
}
