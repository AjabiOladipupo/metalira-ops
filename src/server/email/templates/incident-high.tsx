import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type IncidentHighEmailProps = {
  organisationName: string | null;
  siteName: string | null;
  /** The company's kind name: "Security". */
  kindName: string | null;
  /** "4 Dec 2026, 22:30". */
  when: string;
  /** Absolute URL of the incident's page. */
  incidentUrl: string;
  appUrl: string;
};

export const incidentHighSubject = (siteName: string | null) =>
  `High-severity incident${siteName ? ` at ${siteName}` : ""}`;

/**
 * Tells the operations managers that a high-severity incident was logged (slice L2.17): one
 * email per incident. The site, the kind and the time only: never the report's own words, who
 * reported it or any personal number, so nothing a worker typed reaches an email from Metalira.
 */
export function IncidentHighEmail({
  organisationName,
  siteName,
  kindName,
  when,
  incidentUrl,
  appUrl,
}: IncidentHighEmailProps) {
  const company = organisationName ?? "your company";
  const site = siteName ?? "one of your sites";
  const kind = kindName ? `${kindName.toLowerCase()} ` : "";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`A high-severity ${kind}incident was logged at ${site}, ${when}.`}
      reason={`You received this email because you manage operations at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>High-severity incident</EmailHeading>
      <EmailText>
        A high-severity {kind}incident was logged at {site}, {when}.
      </EmailText>
      <EmailText>Open it to read the report, add notes and close it.</EmailText>
      <EmailButton href={incidentUrl}>Open the incident</EmailButton>
    </EmailLayout>
  );
}

export default IncidentHighEmail;
