/**
 * Copy for Lira, the operations assistant inside Metalira Ops. Lira is live (owner, 16 Dec 2026,
 * slice LP.1): present tense, no price, and no vendor or model named.
 * tests/unit/marketing-copy.test.ts checks every string here.
 */

export const LIRA = {
  status: "Available now",
  title: "Meet Lira",
  intro:
    "Lira is an assistant you chat with inside Metalira Ops. Ask in plain words and Lira does the admin work, then checks with you before anything changes.",
  /** The four abilities the landing's Lira showcase plays, in order (slice LP.1). */
  capabilities: [
    {
      title: "Today's attendance",
      request: "Who hasn't clocked in at the Ikeja branch today?",
      body: "Answers come from today's rosters and clock-ins, branch by branch or site by site, with a reminder ready to send.",
    },
    {
      title: "Payroll check",
      request: "Check November payroll before I submit it.",
      body: "Lira checks every payslip, names what looks wrong and submits only when you confirm.",
    },
    {
      title: "Invoice draft",
      request: "Draft the November invoice for Coastline Foods.",
      body: "Lira builds the draft from approved hours at contract rates and leaves it for you to post.",
    },
    {
      title: "Roster gaps",
      request: "Fill tomorrow's gaps at Ikeja Retail Park.",
      body: "Lira suggests people who are off that day and mapped to the site. You untick anyone you don't want.",
    },
  ],
  safetyTitle: "Lira checks with you first",
  safety: [
    "Lira only does what your role allows.",
    "It shows exactly what will change and waits for you to confirm.",
    "It never approves its own work. Approvals still need a second person.",
    "It never moves money. Payroll stays a bank file you upload to your own bank.",
  ],
} as const;

/** The Lira line on each manager role page. Workers do not use Lira on the marketing pages. */
export const LIRA_FOR_ROLE = {
  owners:
    "Ask “Who is on leave today?” or “How did each site do this month?” and Lira answers from your own records, with margins where you bill clients.",
  hr: "Hand Lira your staff spreadsheet and it lists everyone it will add, mapped to departments and line managers, for you to confirm.",
  finance:
    "Ask Lira to check the pay run, draft this month's invoices for you to post, and match bank-statement payments to invoices. It never moves money.",
  operations:
    "Ask “Who hasn't clocked in at the Ikeja branch today?” or “Which shifts are short this week?” and Lira answers from your rosters and clock-ins.",
  freelancers:
    "Ask “Which invoices are still unpaid?” and Lira answers from your bank statement matches, then drafts a reminder for you to send.",
} as const;

/** Every role page but /for/workers carries a Lira line. */
export type LiraRole = keyof typeof LIRA_FOR_ROLE;
