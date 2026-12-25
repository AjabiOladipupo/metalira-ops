import { buildToday, type TodayFacts, type TodayKey, type TodayRow } from "@/lib/home/today";

/**
 * The morning email, "Today at <company>" (slice 11.14, docs/PHASE_11.md "11.14"): pure assembly,
 * no I/O. It is Home's "Needs you today" list (src/lib/home/today.ts: the same rows, wording and
 * buttons, built by the same `buildToday`) for the rows that can be counted without the billing
 * and payroll engines, plus three rows Home doesn't have because the emails this one replaces
 * carried them: certificates expiring, low stock and probations ending.
 *
 * Counts and a sentence each; never a name, a pay figure or a personal number. A person gets the
 * rows their role, areas and the company's modules allow (src/server/home/daily-digest.ts), and
 * nothing at zero.
 */

/** Home rows the morning email carries (the others need the billing or payroll engine). */
export const DIGEST_HOME_KEYS = [
  "pay_runs",
  "bank_changes",
  "company_bank",
  "timesheets",
  "leave",
  "certificates",
  "staff_documents",
  "letters",
  "equipment",
  "checklists",
  "hand_payments",
  "worker_invites",
  "manager_invites",
  "tasks",
  // Slice 4.5: the reminders the company switched on.
  "remind_rota",
  "remind_hours",
  "remind_leave",
  "remind_contracts",
  "remind_pay",
] as const satisfies readonly TodayKey[];

/** Rows only the morning email has: what the replaced certificate, low-stock and probation emails said. */
export const DIGEST_EXTRA_KEYS = ["cert_expiring", "low_stock", "probations"] as const;

export type DigestKey = (typeof DIGEST_HOME_KEYS)[number] | (typeof DIGEST_EXTRA_KEYS)[number];

/**
 * The emails the morning email replaces for a manager who has it on, and the row that carries
 * their news. A manager is spared an email only when the digest has the row for them; otherwise
 * the email goes as it did before. Leave: only the line manager's "a request needs your decision"
 * email (step 1). HR's step 2 is the second approval of a leave request, so it stays immediate
 * (docs/PHASE_11.md "11.14"), as does the ops manager's "shifts opened" leave-cover email.
 */
export const DIGEST_REPLACES = {
  leave_step1: "leave",
  task_overdue: "tasks",
  certificate_digest: "cert_expiring",
  low_stock_digest: "low_stock",
  probation_due: "probations",
} as const satisfies Record<string, DigestKey>;

export type ReplacedEmail = keyof typeof DIGEST_REPLACES;

/** What the person is sent for one row: its title, figure, sentence and button. */
export interface DigestRow {
  key: DigestKey;
  figure: string;
  title: string;
  sentence: string;
  action: { label: string; href: string };
}

export interface DigestFacts {
  /** Home's facts for the keys the person's plan includes (`undefined`: not theirs). */
  home: TodayFacts;
  /** Where the leave row's button goes: Leave, or My team for a line manager without Leave. */
  leaveHref?: string;
  certExpiring?: { expiring: number; expired: number } | null;
  lowStock?: number | null;
  probations?: number | null;
}

export interface DigestList {
  rows: DigestRow[];
  /** Rows whose count could not be read: never sent as zero. */
  unavailable: { key: DigestKey; title: string }[];
  total: number;
}

const n = (count: number) => count.toLocaleString("en-NG");
const plural = (count: number, one: string, many = `${one}s`) =>
  `${n(count)} ${count === 1 ? one : many}`;

/** Builds the person's rows in Home's order, with the three extras after Home's rows. */
export function buildDigest(facts: DigestFacts): DigestList {
  const today = buildToday(facts.home);
  const rows: DigestRow[] = today.rows.flatMap((r: TodayRow) => {
    if (!(DIGEST_HOME_KEYS as readonly string[]).includes(r.key)) return [];
    const key = r.key as (typeof DIGEST_HOME_KEYS)[number];
    return [
      {
        key,
        figure: r.figure,
        title: r.title,
        sentence: r.sentence,
        action:
          key === "leave" && facts.leaveHref ? { ...r.action, href: facts.leaveHref } : r.action,
      },
    ];
  });
  const unavailable: DigestList["unavailable"] = today.unavailable.flatMap((u) =>
    (DIGEST_HOME_KEYS as readonly string[]).includes(u.key)
      ? [{ key: u.key as DigestKey, title: u.title }]
      : [],
  );

  const cert = facts.certExpiring;
  if (cert === null) unavailable.push({ key: "cert_expiring", title: "Certificates to renew" });
  else if (cert && cert.expiring + cert.expired > 0) {
    const parts = [
      cert.expired > 0 ? `${n(cert.expired)} expired` : null,
      cert.expiring > 0 ? `${n(cert.expiring)} expiring soon` : null,
    ].filter((p): p is string => p !== null);
    rows.push({
      key: "cert_expiring",
      figure: n(cert.expiring + cert.expired),
      title: "Certificates to renew",
      sentence: `${parts.join(", ")}. A missing or expired certificate shows on the rota as a warning; it never blocks a shift.`,
      action: { label: "See who and remind them", href: "/app/people/certificates" },
    });
  }

  const low = facts.lowStock;
  if (low === null) unavailable.push({ key: "low_stock", title: "Low stock" });
  else if (low !== undefined && low > 0) {
    rows.push({
      key: "low_stock",
      figure: n(low),
      title: "Low stock",
      sentence: `${plural(low, "item")} at or below the reorder level.`,
      action: { label: "See the stores", href: "/app/stores" },
    });
  }

  const probations = facts.probations;
  if (probations === null) unavailable.push({ key: "probations", title: "Probations" });
  else if (probations !== undefined && probations > 0) {
    rows.push({
      key: "probations",
      figure: n(probations),
      title: "Probations",
      sentence: `${plural(probations, "probation")} ending within 14 days or past ${probations === 1 ? "its" : "their"} end date, not decided yet.`,
      action: { label: "Decide probations", href: "/app/people/probation" },
    });
  }

  return { rows, unavailable, total: rows.length };
}

/** The longest subject the email sender accepts (src/server/email/send.ts). */
const SUBJECT_MAX = 200;

/**
 * The email's subject: "Today at Acme: 3 things need you", or without a company name. A name so
 * long the subject would pass the sender's limit is left out, so a long name never stops the
 * email (review L2).
 */
export function digestSubject(total: number, company: string | null): string {
  const things = `${n(total)} ${total === 1 ? "thing needs" : "things need"} you`;
  const subject = company ? `Today at ${company}: ${things}` : `Today: ${things}`;
  return subject.length <= SUBJECT_MAX ? subject : `Today: ${things}`;
}
