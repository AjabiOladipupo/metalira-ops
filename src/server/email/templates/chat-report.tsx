import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export const CHAT_REPORT_SUBJECT = "A chat message was reported";

/**
 * Tells owners and HR that a report waits (slice 14.6). Never who made it, about whom, why or the words:
 * an email can be read over a shoulder or forwarded.
 */
export function ChatReportEmail({
  organisationName,
  reportsUrl,
  appUrl,
}: {
  organisationName: string | null;
  reportsUrl: string;
  appUrl: string;
}) {
  const company = organisationName ?? "your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Someone at ${company} reported a chat message.`}
      reason={`You received this email because you look at chat reports at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>A chat message was reported</EmailHeading>
      <EmailText>Someone at {company} reported a message in team chat. It waits for you.</EmailText>
      <EmailText muted>
        Opening a report is recorded. Don’t tell the person it is about who made it.
      </EmailText>
      <EmailButton href={reportsUrl}>See chat reports</EmailButton>
    </EmailLayout>
  );
}

export default ChatReportEmail;
