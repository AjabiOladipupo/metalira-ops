import { APP_NAME } from "@/lib/app";
import { digestSubject } from "@/lib/daily-digest";
import { EmailButton, EmailHeading, EmailLayout, EmailLink, EmailText } from "../layout";

export type DailyDigestEmailProps = {
  organisationName: string | null;
  /** The rows the person's Home list would show for them today, numbers first. */
  rows: { figure: string; title: string; sentence: string; href: string; label: string }[];
  /** Absolute URL of Home. */
  homeUrl: string;
  /** Absolute URL of Settings > Your account (with this company's id), where the email is switched off. */
  settingsUrl: string;
  appUrl: string;
  /** False when the company has Clients and billing off (slice 12.0): nothing about invoices. */
  billing?: boolean;
};

export { digestSubject as dailyDigestSubject };

/**
 * The manager's morning email, "Today at <company>" (slice 11.14): the same list as Home's
 * "Needs you today" for them, as counts and links. No names, no pay figures, no personal numbers,
 * no files: every row opens the screen that has the detail.
 */
export function DailyDigestEmail({
  organisationName,
  rows,
  homeUrl,
  settingsUrl,
  appUrl,
  billing = true,
}: DailyDigestEmailProps) {
  const company = organisationName ?? "your company";
  const summary = `${rows.length} ${rows.length === 1 ? "thing needs" : "things need"} you today.`;
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={summary}
      reason={`You received this email because you manage ${company} in ${APP_NAME}. You can switch it off in Settings > Your account.`}
    >
      <EmailHeading>Today at {company}</EmailHeading>
      <EmailText>{summary}</EmailText>
      {rows.map((row) => (
        <EmailText key={row.title}>
          <strong>
            {row.figure} {row.title}
          </strong>
          <br />
          {row.sentence} <EmailLink href={row.href}>{row.label}</EmailLink>
        </EmailText>
      ))}
      <EmailButton href={homeUrl}>Open Home</EmailButton>
      <EmailText muted>
        {billing
          ? "Home also shows payroll due, payments to match, overdue invoices and work ready to bill, when they apply to you."
          : "Home also shows payroll due, when it applies to you."}{" "}
        <EmailLink href={settingsUrl}>Stop this email for {company}</EmailLink>
      </EmailText>
    </EmailLayout>
  );
}

export default DailyDigestEmail;
