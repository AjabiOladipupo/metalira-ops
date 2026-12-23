import { formatNaira } from "@/lib/money";

import { LIRA } from "./lira";

/**
 * The four sample conversations of the landing's Lira section (slices LP.1 and LP.4). Sample data
 * only: made-up names, sites and figures, never the real assistant. Money is kobo,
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
    done: string;
  };
};

// Hours and rates of the sample contract: the October invoice of the landing's product picture.
const DAY = { hours: 3_200n, rate: 230_000n };
const NIGHT = { hours: 2_016n, rate: 250_000n };
const amount = (shift: { hours: bigint; rate: bigint }) => shift.hours * shift.rate;
const SUBTOTAL = amount(DAY) + amount(NIGHT);
const VAT = (SUBTOTAL * 75n) / 1000n;
const naira = (kobo: bigint) => formatNaira(kobo, { whole: true });

const [attendance, payroll, invoice, roster] = LIRA.capabilities;

export const LIRA_DEMOS: readonly LiraDemo[] = [
  {
    title: attendance.title,
    question: attendance.request,
    answer: "3 of 14 people on today's rota at the Ikeja branch haven't clocked in.",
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
      done: "Submitted. Waiting for a second approver",
    },
  },
  {
    title: invoice.title,
    question: invoice.request,
    answer: "5,216 approved hours at Apapa Warehouse, at the contract's rate card:",
    rows: [
      { lead: "Day shifts", detail: `3,200 hours · ${naira(amount(DAY))}` },
      { lead: "Night shifts", detail: `2,016 hours · ${naira(amount(NIGHT))}` },
    ],
    card: {
      title: "Draft invoice for Coastline Foods",
      rows: [
        { label: "Subtotal", value: naira(SUBTOTAL) },
        { label: "VAT 7.5%", value: naira(VAT) },
        { label: "Total", value: naira(SUBTOTAL + VAT) },
      ],
      done: "Draft saved. You post it when ready",
    },
  },
  {
    title: roster.title,
    question: roster.request,
    answer: "4 posts are open tomorrow. These people are free and mapped to the site:",
    rows: [
      { lead: "Night gate", detail: "Musa Idris" },
      { lead: "Car park", detail: "Blessing Okon" },
      { lead: "Loading bay", detail: "Yusuf Lawal" },
      { lead: "Reception", detail: "Grace Udo" },
    ],
    card: {
      title: "Assign 4 shifts for tomorrow",
      rows: [
        { label: "Site", value: "Ikeja Retail Park" },
        { label: "Published", value: "Not yet, you publish the rota" },
      ],
      done: "4 shifts assigned",
    },
  },
];
