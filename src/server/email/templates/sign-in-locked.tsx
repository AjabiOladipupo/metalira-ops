import { APP_NAME } from "@/lib/app";
import { EmailHeading, EmailLayout, EmailText } from "../layout";

export type SignInLockedEmailProps = {
  /** Null when the value looks like a web address: generic wording is used instead. */
  organisationName: string | null;
  /** Wrong passwords that started the lock. */
  failures: number;
  /** How long the lock lasts, in minutes. */
  minutes: number;
  /** When password sign-in opens again, already formatted in Lagos time. */
  until: string;
  /** Absolute base URL of the app, without a trailing slash. */
  appUrl: string;
};

export const signInLockedSubject = (organisationName: string | null) =>
  organisationName
    ? `A manager login at ${organisationName} was locked after many wrong passwords`
    : "A manager login was locked after many wrong passwords";

/**
 * Slice 9.0 (security review M2): sent once per lock to every owner of the companies the login
 * belongs to. It never names the address, the login's email or the password typed.
 */
export function SignInLockedEmail({
  organisationName,
  failures,
  minutes,
  until,
  appUrl,
}: SignInLockedEmailProps) {
  const company = organisationName ?? "your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${failures} wrong passwords in ${minutes} minutes: password sign-in for one of your manager logins is locked until ${until}.`}
      reason={`You received this email because you are an owner at ${company} on ${APP_NAME}.`}
    >
      <EmailHeading>A manager login is locked for {minutes} minutes</EmailHeading>
      <EmailText>
        Someone typed {failures} wrong passwords for one of {company}&apos;s manager logins in the
        last {minutes} minutes. That can be someone guessing a password, so password sign-in for
        that login is locked until {until}.
      </EmailText>
      <EmailText>
        The lock ends by itself in {minutes} minutes, and people already signed in are not affected.
        The person who owns the login can still sign in with an emailed link.
      </EmailText>
      <EmailText>
        If that person is an owner: signing in with an emailed link pauses changing the company bank
        account on your own for 14 days. A change can still be made with a second approver.
      </EmailText>
      <EmailText>
        If nobody on your team was struggling to sign in, check the audit log and ask your managers
        to change their passwords.
      </EmailText>
    </EmailLayout>
  );
}

export default SignInLockedEmail;
