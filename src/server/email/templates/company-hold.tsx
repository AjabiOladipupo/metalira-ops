import { APP_NAME } from "@/lib/app";
import { RETENTION_MONTHS } from "@/lib/data-export";
import { EmailHeading, EmailLayout, EmailText } from "../layout";

export type CompanyHoldKind = "suspended" | "banned" | "suspension_lifted" | "ban_lifted";

export type CompanyHoldEmailProps = {
  kind: CompanyHoldKind;
  /** Null when the value looks like a web address: generic wording is used instead. */
  organisationName: string | null;
  /** Absolute base URL of the app, without a trailing slash. */
  appUrl: string;
};

export function companyHoldSubject(kind: CompanyHoldKind, organisationName: string | null): string {
  const company = organisationName ?? "Your company";
  switch (kind) {
    case "suspended":
      return `${company}'s ${APP_NAME} account is paused`;
    case "banned":
      return `${company}'s ${APP_NAME} account is closed`;
    case "suspension_lifted":
      return `${company}'s ${APP_NAME} account is no longer paused`;
    case "ban_lifted":
      return `${company}'s ${APP_NAME} account is open again`;
  }
}

/**
 * Slice AP.3: to every owner of a company when Metalira support suspends or bans it, or lifts
 * either (owner decision 2, 13 Dec 2026). Never says why or who: the owner contacts support.
 */
export function CompanyHoldEmail({ kind, organisationName, appUrl }: CompanyHoldEmailProps) {
  const company = organisationName ?? "your company";
  const reason = `You received this email because you are an owner of ${company} on ${APP_NAME}.`;
  if (kind === "suspended") {
    return (
      <EmailLayout
        appUrl={appUrl}
        preview="New work is paused. Contact Metalira support."
        reason={reason}
      >
        <EmailHeading>Your account is paused</EmailHeading>
        <EmailText>
          Metalira support has paused {company}&apos;s account. Everyone can still sign in, read
          their records, clock in, approve what is waiting and export their data. New payroll runs,
          invoices, people, roster publishing, client emails and Lira are paused.
        </EmailText>
        <EmailText>Contact Metalira support to find out more.</EmailText>
      </EmailLayout>
    );
  }
  if (kind === "banned") {
    return (
      <EmailLayout appUrl={appUrl} preview="Nobody in the company can sign in." reason={reason}>
        <EmailHeading>Your account is closed</EmailHeading>
        <EmailText>
          Metalira support has closed {company}&apos;s account. Nobody in the company can sign in,
          on the manager app or the worker app.
        </EmailText>
        <EmailText>
          Your data is kept for {RETENTION_MONTHS} months, then deleted, as when an account is
          closed. If you think this is a mistake, contact Metalira support before then.
        </EmailText>
      </EmailLayout>
    );
  }
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={kind === "ban_lifted" ? "Everyone can sign in again." : "New work can start again."}
      reason={reason}
    >
      <EmailHeading>
        {kind === "ban_lifted" ? "Your account is open again" : "Your account is no longer paused"}
      </EmailHeading>
      <EmailText>
        {kind === "ban_lifted"
          ? `Metalira support has reopened ${company}'s account. Everyone can sign in again, and the data is no longer due for deletion.`
          : `Metalira support has lifted the pause on ${company}'s account. Everything works as before.`}
      </EmailText>
    </EmailLayout>
  );
}

export default CompanyHoldEmail;
