import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type ProbationDueEmailProps = {
  organisationName: string | null;
  /** "Bisi Ade (EMP-7)". */
  employee: string;
  /** "4 Mar 2027". */
  endsOn: string;
  /** True when the end date has already passed. */
  overdue: boolean;
  /** "4 Mar 2027": the Labour Act s.7 written statement's date. */
  statementDue: string;
  /** Absolute URL of the employee's page. */
  employeeUrl: string;
  appUrl: string;
};

export const probationDueSubject = (employee: string, overdue: boolean) =>
  overdue ? `Probation decision overdue: ${employee}` : `Probation ends soon: ${employee}`;

/**
 * Reminds HR (else the owners) that an employee's probation ends within 14 days, or has ended
 * without a decision (slice L2.18). One email per probation. The name, staff ID and dates only:
 * never pay, contact details or personal numbers. The app never decides on its own, so the email
 * asks a person to confirm or end the employment on the employee's page.
 */
export function ProbationDueEmail({
  organisationName,
  employee,
  endsOn,
  overdue,
  statementDue,
  employeeUrl,
  appUrl,
}: ProbationDueEmailProps) {
  const company = organisationName ?? "your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={
        overdue
          ? `${employee}'s probation ended on ${endsOn} with no decision.`
          : `${employee}'s probation ends on ${endsOn}.`
      }
      reason={`You received this email because you manage people at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>{overdue ? "Probation decision overdue" : "Probation ends soon"}</EmailHeading>
      <EmailText>
        {overdue
          ? `${employee}'s probation ended on ${endsOn} and nobody has decided yet. They stay on probation until a person confirms them or ends the employment.`
          : `${employee}'s probation ends on ${endsOn}. Confirm them, or end the employment, from their page.`}
      </EmailText>
      <EmailText>
        If you haven&apos;t given them a written statement of their terms yet, it is due by{" "}
        {statementDue} (Labour Act s.7). Confirm the rules with an adviser.
      </EmailText>
      <EmailButton href={employeeUrl}>Open their page</EmailButton>
    </EmailLayout>
  );
}

export default ProbationDueEmail;
