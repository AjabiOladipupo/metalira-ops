import { APP_NAME } from "@/lib/app";
import { EmailHeading, EmailLayout, EmailText } from "../layout";

export type GoogleLinkedEmailProps = {
  /** Null when the value looks like a web address: generic wording is used instead. */
  organisationName: string | null;
  /** The manager's name, or null (then their address alone). */
  managerName: string | null;
  /** The manager login's address (the Google account uses the same address). */
  managerEmail: string;
  /** Absolute base URL of the app, without a trailing slash. */
  appUrl: string;
};

export const googleLinkedSubject = (organisationName: string | null) =>
  organisationName
    ? `A manager at ${organisationName} can now sign in with Google`
    : "A manager can now sign in with Google";

/**
 * Slice GS.1 (independent security review M1): sent to every owner of each company the login
 * manages, once, when a Google account is first linked to a manager login. Names and the address
 * only.
 */
export function GoogleLinkedEmail({
  organisationName,
  managerName,
  managerEmail,
  appUrl,
}: GoogleLinkedEmailProps) {
  const company = organisationName ?? "your company";
  const who = managerName ? `${managerName} (${managerEmail})` : managerEmail;
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${who} linked a Google account and can now sign in to ${company} with Google.`}
      reason={`You received this email because you are an owner at ${company} on ${APP_NAME}.`}
    >
      <EmailHeading>A manager can now sign in with Google</EmailHeading>
      <EmailText>
        {who} signed in with Google for the first time, so their {APP_NAME} login at {company} can
        now be opened with that Google account.
      </EmailText>
      <EmailText>
        If you didn&apos;t expect this, ask them. Steps that move money or close the company still
        ask for their password.
      </EmailText>
    </EmailLayout>
  );
}

export default GoogleLinkedEmail;
