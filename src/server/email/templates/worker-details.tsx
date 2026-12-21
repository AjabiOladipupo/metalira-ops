import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailLink, EmailText } from "../layout";

export type WorkerDetailsEmailProps = {
  /** The company, or null when its name can't safely go in an email (looks like a web address). */
  organisationName: string | null;
  /** Who asked, or null when there is no name to show. */
  askedBy: string | null;
  /** The employee's first name. */
  firstName: string;
  /** What is asked for, in plain words, for the middle of a sentence: "pension and bank account". */
  sections: string;
  /** What they type to open it: "your phone number" or "your staff ID". */
  checkPhrase: string;
  /** The single-use link (absolute). */
  url: string;
  /** "24 Nov 2026" */
  expiresOn: string;
  /** Absolute base URL of the app, without a trailing slash. Used for the logo. */
  appUrl: string;
};

export const workerDetailsSubject = (organisationName: string | null) =>
  organisationName
    ? `${organisationName} asks for a few details`
    : `Your employer asks for a few details on ${APP_NAME}`;

/**
 * Sent to an employee whose employer asked for their details from People (slice 11.11). The link
 * opens /onboard/details/<token>, where they fill in only what was asked for. It works once, for
 * 7 days, and asks them to type their phone number or staff ID first.
 */
export function WorkerDetailsEmail({
  organisationName,
  askedBy,
  firstName,
  sections,
  checkPhrase,
  url,
  expiresOn,
  appUrl,
}: WorkerDetailsEmailProps) {
  const company = organisationName ?? "your employer";
  const who = askedBy ?? (organisationName ? `Someone at ${organisationName}` : "Your employer");
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${who} asks you to fill in a few details by ${expiresOn}.`}
      reason={`You received this email because ${who} asked ${company} for your details on ${APP_NAME}. If you don't work there, ignore this email.`}
    >
      <EmailHeading>Hello {firstName}</EmailHeading>
      <EmailText>
        {who} asks you to fill in a few details for {company}: {sections}. It takes a few minutes on
        your phone. {company} checks what you send before it is used.
      </EmailText>
      <EmailButton href={url}>Fill in my details</EmailButton>
      <EmailText muted>
        The link works once, until {expiresOn}. You will be asked to type {checkPhrase} first. If
        the button does not work, copy this link into your browser:{" "}
        <EmailLink href={url}>{url}</EmailLink>
      </EmailText>
    </EmailLayout>
  );
}

export default WorkerDetailsEmail;
