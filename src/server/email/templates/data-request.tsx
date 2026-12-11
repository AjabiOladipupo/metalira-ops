import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type DataRequestEmailProps = {
  organisationName: string | null;
  /** "Bisi Ade (EMP-7)". */
  employee: string;
  /** "11 Dec 2026". */
  askedOn: string;
  /** Absolute URL of the employee's page, at the data request section. */
  employeeUrl: string;
  appUrl: string;
};

export const dataRequestSubject = (employee: string) => `Data request from ${employee}`;

/**
 * Tells HR (else the owners and super admins) that an employee asked for a copy of their data
 * from the worker app (slice 9.2, NDPA). The name, staff ID and date only. The copy is made on
 * the employee's page and handed to them.
 */
export function DataRequestEmail({
  organisationName,
  employee,
  askedOn,
  employeeUrl,
  appUrl,
}: DataRequestEmailProps) {
  const company = organisationName ?? "your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${employee} asked for a copy of their data on ${askedOn}.`}
      reason={`You received this email because you manage people at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>Data request</EmailHeading>
      <EmailText>
        {employee} asked for a copy of the personal data {company} holds about them, on {askedOn}.
      </EmailText>
      <EmailText>
        Make the copy from their page and give it to them. It holds their personal numbers in full,
        so hand it only to them. Check the deadline for answering with your adviser.
      </EmailText>
      <EmailButton href={employeeUrl}>Open their page</EmailButton>
    </EmailLayout>
  );
}

export default DataRequestEmail;
