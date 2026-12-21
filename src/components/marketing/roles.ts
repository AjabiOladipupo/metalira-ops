import type { IllustrationName } from "@/components/illustration";

export type RoleSlug = "owners" | "hr" | "finance" | "operations" | "workers" | "freelancers";

export type Role = {
  slug: RoleSlug;
  href: `/for/${RoleSlug}`;
  /** Menu and footer link text. */
  nav: string;
  /** Eyebrow above the headline. */
  eyebrow: string;
  illustration: Extract<IllustrationName, `role-${string}`>;
  headline: string;
  subline: string;
  /** Page <title> and description. */
  title: string;
  description: string;
  /** Problem then outcome, three per role. */
  blocks: readonly { problem: string; outcome: string }[];
  /** "What you do in Metalira Ops". */
  tasks: readonly string[];
  /** The closing call to action's heading, when the staff-list line doesn't fit the reader. */
  cta?: string;
};

export const ROLES: readonly Role[] = [
  {
    slug: "owners",
    href: "/for/owners",
    nav: "For owners",
    eyebrow: "For owners and directors",
    illustration: "role-owner",
    headline: "Know what your people cost and what their work earns.",
    subline:
      "See who works for you, who is in today and what payroll comes to. If you bill clients, see the margin on each site and the work you have not billed yet.",
    title: "For owners",
    description:
      "Your people, attendance and payroll in one record, with margin per site and client, unbilled work and collections if you bill clients.",
    blocks: [
      {
        problem: "Staff records, leave and pay sit in different files, and nobody has the full picture.",
        outcome:
          "One record of your people, their attendance, leave and pay, open only to the managers you choose.",
      },
      {
        problem: "You find out a site lost money months later, when the accounts come in.",
        outcome:
          "Margin per site, client and project, worked out from approved hours, logged costs and payroll.",
      },
      {
        problem: "Payday comes before the client pays, and you only see the gap the day before.",
        outcome:
          "Cash collected sits next to the next payroll, so you see a shortfall weeks earlier.",
      },
    ],
    tasks: [
      "See who is at work today, by branch or site",
      "Approve payroll as one of two approvers",
      "Check margin by site, client, project and month",
      "Spot work that is done but not yet invoiced",
      "Compare cash collected with the next payroll",
      "Download everything at any time",
    ],
  },
  {
    slug: "hr",
    href: "/for/hr",
    nav: "For HR",
    eyebrow: "For HR",
    illustration: "role-hr",
    headline: "One record for every worker.",
    subline:
      "Staff records, line managers, leave, probation and payroll in one place, for head office, branches and client sites. Bank changes stay under two approvers.",
    title: "For HR",
    description:
      "Staff records, leave, probation, certificates and payroll for your whole organisation, with worker invites and bank-detail changes that need two approvers.",
    blocks: [
      {
        problem: "Your staff list lives in three spreadsheets and none of them agree.",
        outcome:
          "Import once from our template. Each person has a department, a line manager and a place of work, plus a client and projects if you have them.",
      },
      {
        problem: "New workers wait days before they can use any system.",
        outcome:
          "Send an invite by email, or print a sheet of invite QR codes for workers with no email. They sign in on their own phone.",
      },
      {
        problem: "One changed account number can send a salary to the wrong person.",
        outcome:
          "Every bank-detail change needs a second approver before payroll uses it, and both names stay on the record.",
      },
    ],
    tasks: [
      "Import and map your people from a spreadsheet",
      "Invite workers to the mobile app",
      "Approve leave after line managers",
      "Track probation dates and certificates that expire",
      "Prepare payroll and statutory schedules",
      "Approve bank-detail changes as one of two approvers",
    ],
  },
  {
    slug: "finance",
    href: "/for/finance",
    nav: "For finance",
    eyebrow: "For finance",
    illustration: "role-finance",
    headline: "Payroll you can explain, invoices you can trace.",
    subline:
      "Payroll built on approved timesheets, with every payslip worked out step by step. If you bill clients, invoices and bank-statement matching use the same record.",
    title: "For finance",
    description:
      "Payroll from approved timesheets with PAYE and pension worked out, invoices drafted from the same hours, and bank statements matched to invoices.",
    blocks: [
      {
        problem: "Payroll inputs arrive late, on paper, with overtime nobody can explain.",
        outcome:
          "Approved timesheets feed payroll, with PAYE, pension, NSITF and ITF worked out and an explanation for each worker.",
      },
      {
        problem: "Invoices are typed up from memory and miss shifts.",
        outcome:
          "Draft invoices come from approved hours at contract rates, with 7.5% VAT, ready to send.",
      },
      {
        problem: "Matching transfers to invoices takes days every month.",
        outcome:
          "Upload your bank statement and each credit is matched to an invoice, including part payments and amounts net of WHT. Receipts go out by email.",
      },
    ],
    tasks: [
      "Approve payroll and download the bank file for your bank",
      "Send invoices built from approved hours",
      "Upload bank statements and confirm matches",
      "Log costs against sites, clients, projects or overhead",
      "Upload PAYE and pension receipts",
    ],
  },
  {
    slug: "operations",
    href: "/for/operations",
    nav: "For operations",
    eyebrow: "For operations managers",
    illustration: "role-operations",
    headline: "Every shift covered, every clock-in seen.",
    subline:
      "Build rosters for your branches and client sites, watch clock-ins as they happen and fill uncovered shifts before anyone has to call you.",
    title: "For operations",
    description:
      "Rosters for your own branches and client sites, live attendance by location, and one tray for uncovered shifts.",
    blocks: [
      {
        problem: "Rosters live in a spreadsheet that does not know how many people each place needs.",
        outcome:
          "Rosters are built against the headcount for each branch or contract, so gaps show before you publish.",
      },
      {
        problem: "You learn someone did not turn up when a customer or client complains.",
        outcome:
          "Live attendance shows who has clocked in at each site, with the location checked against the site.",
      },
      {
        problem: "Uncovered shifts get lost between supervisors.",
        outcome:
          "Uncovered shifts sit in one tray until someone is assigned. Publishing a roster emails the workers.",
      },
    ],
    tasks: [
      "Build and publish rosters",
      "Set up clients, sites and contracts if you bill for your work",
      "Watch live attendance by branch or site",
      "Fill uncovered shifts",
      "Run projects with tasks, phases and deadlines",
    ],
  },
  {
    slug: "workers",
    href: "/for/workers",
    nav: "For workers",
    eyebrow: "For workers",
    illustration: "role-worker",
    headline: "Clock in from your phone, even with no data.",
    subline:
      "See your shifts, ask for leave and read your payslips in one app that works on a cheap Android phone.",
    title: "For workers",
    description:
      "Clock in on a cheap phone even offline, see your shifts, leave and payslips, and change your details safely.",
    blocks: [
      {
        problem: "No data at work means no record that you came in.",
        outcome: "Your clock-in saves on the phone and sends when the network returns.",
      },
      {
        problem: "You hear about shift changes late, and leave requests get lost.",
        outcome: "See your shifts, ask for leave and follow each approval in the app.",
      },
      {
        problem: "Payslips arrive late, and changing your bank account feels risky.",
        outcome:
          "Read every payslip in the app. Bank-detail changes need a second approver, so nobody can quietly redirect your pay.",
      },
    ],
    tasks: [
      "Clock in and out where you work",
      "See this week's shifts",
      "Ask for leave and see your balance",
      "Read your payslips",
      "Update your details and bank account safely",
    ],
  },
  {
    slug: "freelancers",
    href: "/for/freelancers",
    nav: "For freelancers",
    eyebrow: "For freelancers and sole proprietors",
    illustration: "role-freelancer",
    headline: "Invoice your clients and see who has paid.",
    subline:
      "Clients, contracts and rate cards in one place. Invoices show 7.5% VAT and the WHT your client deducts, and your bank statement shows which ones are paid. No staff or payroll needed.",
    title: "For freelancers",
    description:
      "Clients, contracts, dated rate cards, invoices with WHT and VAT, and payments matched from your bank statement, for freelancers and sole proprietors.",
    blocks: [
      {
        problem: "Each client's rate lives in a different email thread.",
        outcome:
          "Every client has a contract with a dated rate card, so a new rate starts on the day you agreed and earlier invoices keep the old one.",
      },
      {
        problem: "A client pays 2% or 5% less than the invoice and you can't tell why.",
        outcome:
          "Each invoice line carries its WHT rate, 2% on services and 5% on management fees, worked out before 7.5% VAT, so a short payment is explained.",
      },
      {
        problem: "You scroll through bank alerts to work out who has paid.",
        outcome:
          "Upload your bank statement and each credit is matched to an invoice, including part payments and amounts net of WHT. Receipts go out by email.",
      },
    ],
    tasks: [
      "Add clients and their billing contacts",
      "Agree contracts with dated rate cards",
      "Send invoices with 7.5% VAT and WHT shown",
      "Upload bank statements and confirm matches",
      "Turn on People and Payroll when you hire",
    ],
    cta: "Bring your client list. Leave with your first invoice.",
  },
];

export function roleBySlug(slug: RoleSlug): Role {
  const role = ROLES.find((r) => r.slug === slug);
  if (!role) throw new Error(`Unknown role ${slug}`);
  return role;
}
