import { LogoMark } from "@/components/logo";
import { formatNaira } from "@/lib/money";
import { cn } from "@/lib/utils";

import { LIRA } from "./lira";

/**
 * The scripted conversations the landing's Lira showcase plays (slice LP.1). Sample data only:
 * made-up names, sites and figures. It is an animation, never the real assistant. Money is kobo,
 * formatted at the edge (whole naira, as in dashboards).
 */
export type LiraDemo = {
  title: string;
  question: string;
  answer: string;
  rows: readonly { lead: string; detail: string }[];
  card: {
    title: string;
    rows: readonly { label: string; value: string }[];
    action: string;
    done: string;
  };
};

const RATE_KOBO = 215_000n; // per hour, sample contract rate
const APAPA_HOURS = 720n;
const IKEJA_HOURS = 520n;
const SUBTOTAL = (APAPA_HOURS + IKEJA_HOURS) * RATE_KOBO;
const VAT = (SUBTOTAL * 75n) / 1000n;
const naira = (kobo: bigint) => formatNaira(kobo, { whole: true });

const [attendance, payroll, invoice, roster] = LIRA.capabilities;

export const LIRA_DEMOS: readonly LiraDemo[] = [
  {
    title: attendance.title,
    question: attendance.request,
    answer: "3 of 14 people on today's roster at the Ikeja branch haven't clocked in.",
    rows: [
      { lead: "Chinedu Okafor", detail: "Cashier · due 08:00" },
      { lead: "Aisha Bello", detail: "Stock room · due 08:00" },
      { lead: "Tunde Adeyemi", detail: "Security guard · due 07:00" },
    ],
    card: {
      title: "Send Chinedu Okafor a reminder",
      rows: [
        { label: "Shift", value: "Ikeja branch, 08:00" },
        { label: "Sent by", value: "Email and in-app inbox" },
      ],
      action: "Confirm",
      done: "Reminder sent",
    },
  },
  {
    title: payroll.title,
    question: payroll.request,
    answer: "142 payslips checked. 2 need a look before you submit:",
    rows: [
      { lead: "Ngozi Eze", detail: "Bank account shared with another worker" },
      { lead: "Emeka Nwosu", detail: "38% more than October, from overtime" },
      { lead: "Minimum wage", detail: "Every monthly worker is above it" },
    ],
    card: {
      title: "Submit November payroll for approval",
      rows: [
        { label: "Workers", value: "142" },
        { label: "Net pay", value: naira(1_846_230_000n) },
        { label: "Approves next", value: "A second person in Finance" },
      ],
      action: "Confirm",
      done: "Submitted. Waiting for a second approver",
    },
  },
  {
    title: invoice.title,
    question: invoice.request,
    answer: "1,240 approved hours at 2 sites, at the contract's rate card:",
    rows: [
      { lead: "Apapa Warehouse 3", detail: `720 hours · ${naira(APAPA_HOURS * RATE_KOBO)}` },
      { lead: "Ikeja Retail Park", detail: `520 hours · ${naira(IKEJA_HOURS * RATE_KOBO)}` },
    ],
    card: {
      title: "Draft invoice for Coastline Foods",
      rows: [
        { label: "Subtotal", value: naira(SUBTOTAL) },
        { label: "VAT 7.5%", value: naira(VAT) },
        { label: "Total", value: naira(SUBTOTAL + VAT) },
      ],
      action: "Create draft",
      done: "Draft saved. You post it when ready",
    },
  },
  {
    title: roster.title,
    question: roster.request,
    answer: "4 posts are open tomorrow. These people are free and mapped to the site:",
    rows: [
      { lead: "Night gate", detail: "Ibrahim Musa" },
      { lead: "Car park", detail: "Blessing Okon" },
      { lead: "Loading bay", detail: "Yusuf Lawal" },
      { lead: "Reception", detail: "Grace Udo" },
    ],
    card: {
      title: "Assign 4 shifts for tomorrow",
      rows: [
        { label: "Site", value: "Ikeja Retail Park" },
        { label: "Published", value: "Not yet, you publish the roster" },
      ],
      action: "Confirm",
      done: "4 shifts assigned",
    },
  },
];

export function LiraAvatar({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background",
        className,
      )}
    >
      <LogoMark size={16} />
    </span>
  );
}

export function QuestionBubble({ children }: { children: React.ReactNode }) {
  return (
    <div className="ml-auto max-w-[85%] rounded-xl rounded-br-[4px] bg-foreground px-3.5 py-2.5 text-[14px] leading-snug text-background">
      {children}
    </div>
  );
}

export function AnswerBlock({ demo, className }: { demo: LiraDemo; className?: string }) {
  return (
    <div className={cn("flex items-start gap-2.5", className)}>
      <LiraAvatar />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="m-0 text-[14px] leading-snug">{demo.answer}</p>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {demo.rows.map((row, i) => (
            <li
              key={row.lead}
              className="lira-in flex flex-wrap items-baseline gap-x-2 text-[13px] leading-snug"
              style={{ animationDelay: `${i * 140}ms` }}
            >
              <span className="font-semibold">{row.lead}</span>
              <span className="text-fg-muted">{row.detail}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The confirmation card: Lira shows what will change; a person clicks. */
export function ConfirmCard({
  demo,
  state,
  className,
}: {
  demo: LiraDemo;
  state: "waiting" | "pressed" | "done";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "ml-[42px] flex flex-col gap-2.5 rounded-xl border border-line bg-background p-3.5 shadow-soft",
        className,
      )}
    >
      <span className="text-[14px] font-semibold">{demo.card.title}</span>
      <dl className="m-0 flex flex-col gap-1">
        {demo.card.rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-3 text-[13px]">
            <dt className="text-fg-muted">{row.label}</dt>
            <dd className="m-0 text-right font-medium tabular-nums">{row.value}</dd>
          </div>
        ))}
      </dl>
      {state === "done" ? (
        <span className="lira-in inline-flex min-h-9 items-center gap-2 text-[13px] font-medium">
          <span aria-hidden="true" className="inline-block size-2 rounded-full bg-current" />
          {demo.card.done}
        </span>
      ) : (
        <span className="flex gap-2">
          <span
            className={cn(
              "inline-flex h-9 items-center rounded-lg bg-foreground px-3.5 text-[13px] font-semibold text-background transition-transform duration-150",
              state === "pressed" && "scale-95 opacity-80",
            )}
          >
            {demo.card.action}
          </span>
          <span className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-medium">
            Cancel
          </span>
        </span>
      )}
    </div>
  );
}

/** With reduced motion: each ability's final state, still. */
export function LiraStaticCards() {
  return (
    <ul className="lira-static m-0 list-none gap-4 p-0 md:grid-cols-2">
      {LIRA_DEMOS.map((demo) => (
        <li key={demo.title} className="glass flex flex-col gap-3 rounded-xl p-4">
          <span className="type-label text-fg-muted">{demo.title}</span>
          <QuestionBubble>{demo.question}</QuestionBubble>
          <AnswerBlock demo={demo} />
          <ConfirmCard demo={demo} state="done" />
        </li>
      ))}
    </ul>
  );
}
