import { APP_NAME } from "@/lib/app";
import { RETENTION_MONTHS } from "@/lib/data-export";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type CompanyClosureKind = "closed" | "reminder_14" | "reminder_1" | "reopened";

export type CompanyClosureEmailProps = {
  kind: CompanyClosureKind;
  organisationName: string | null;
  /** "11 Mar 2027": the day the company's data is due for deletion. */
  deletionDue: string;
  /** Absolute URL of Settings > Data and export. */
  dataUrl: string;
  appUrl: string;
};

export function companyClosureSubject(kind: CompanyClosureKind, company: string | null): string {
  const name = company ?? "Your company";
  switch (kind) {
    case "closed":
      return `${name}'s account is closed`;
    case "reminder_14":
      return `${name}'s data is due for deletion in 14 days`;
    case "reminder_1":
      return `${name}'s data is due for deletion tomorrow`;
    case "reopened":
      return `${name}'s account is open again`;
  }
}

/**
 * To every owner when the company's account is closed, 14 days and 1 day before its data is
 * due for deletion, and when it is reopened (slice 9.2; DR.1, owner, 18 Dec 2026: 12 months
 * after a company leaves). Dates and the company's name only. Download the full export before the date;
 * the company may have its own legal duty to keep payroll, tax and invoice records longer.
 */
export function CompanyClosureEmail({
  kind,
  organisationName,
  deletionDue,
  dataUrl,
  appUrl,
}: CompanyClosureEmailProps) {
  const company = organisationName ?? "your company";
  const reason = `You received this email because you are an owner of ${company} in ${APP_NAME}.`;
  if (kind === "reopened") {
    return (
      <EmailLayout appUrl={appUrl} preview={`${company}'s account is open again.`} reason={reason}>
        <EmailHeading>Account open again</EmailHeading>
        <EmailText>
          An owner reopened {company}&apos;s account. Its data is no longer due for deletion.
        </EmailText>
        <EmailText muted>
          If you didn&apos;t expect this, check Settings &gt; Team for who is an owner.
        </EmailText>
        <EmailButton href={dataUrl}>Open Data and export</EmailButton>
      </EmailLayout>
    );
  }
  const heading =
    kind === "closed"
      ? "Account closed"
      : kind === "reminder_14"
        ? "Data deleted in 14 days"
        : "Data deleted tomorrow";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${company}'s data is due for deletion on ${deletionDue}.`}
      reason={reason}
    >
      <EmailHeading>{heading}</EmailHeading>
      <EmailText>
        {kind === "closed"
          ? `An owner closed ${company}'s account. Its data is due for deletion on ${deletionDue}, ${RETENTION_MONTHS} months from today.`
          : `${company}'s account is closed. Its data is due for deletion on ${deletionDue}.`}
      </EmailText>
      <EmailText>
        Download the full data export before then. Your company may have to keep payroll, tax and
        invoice records for longer than {RETENTION_MONTHS} months: check with your accountant or
        lawyer.
      </EmailText>
      <EmailText muted>An owner can reopen the account until the deletion date.</EmailText>
      <EmailButton href={dataUrl}>Open Data and export</EmailButton>
    </EmailLayout>
  );
}

export default CompanyClosureEmail;
