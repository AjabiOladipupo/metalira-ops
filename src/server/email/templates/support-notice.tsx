import { APP_NAME } from "@/lib/app";
import { EmailHeading, EmailLayout, EmailText } from "../layout";

export type SupportNoticeKind = "sign_in_unlocked" | "signed_out";

export type SupportNoticeEmailProps = {
  kind: SupportNoticeKind;
  /** Null when the value looks like a web address: generic wording is used instead. */
  organisationName: string | null;
  /** Absolute base URL of the app, without a trailing slash. */
  appUrl: string;
};

export function supportNoticeSubject(kind: SupportNoticeKind): string {
  return kind === "sign_in_unlocked"
    ? `Metalira support unlocked your ${APP_NAME} sign-in`
    : `Metalira support signed you out of ${APP_NAME}`;
}

/**
 * Slice AP.5 (security review M2, L7): to the login's own address when Metalira support lifts its
 * password sign-in lock or signs it out everywhere. Never names the admin or the reason.
 */
export function SupportNoticeEmail({ kind, organisationName, appUrl }: SupportNoticeEmailProps) {
  const company = organisationName ?? "your company";
  const reason = `You received this email because you sign in to ${company} on ${APP_NAME}.`;
  if (kind === "sign_in_unlocked") {
    return (
      <EmailLayout
        appUrl={appUrl}
        preview="You can sign in with your password again."
        reason={reason}
      >
        <EmailHeading>Your sign-in is unlocked</EmailHeading>
        <EmailText>
          Your sign-in was locked after 10 wrong passwords. Metalira support has unlocked it, so you
          can sign in with your password again.
        </EmailText>
        <EmailText>
          If this wasn&apos;t you, someone may be trying your password: change your password now,
          and tell your company&apos;s owner.
        </EmailText>
      </EmailLayout>
    );
  }
  return (
    <EmailLayout appUrl={appUrl} preview="Sign in again on each device." reason={reason}>
      <EmailHeading>You were signed out everywhere</EmailHeading>
      <EmailText>
        Metalira support has signed your login out on every device. Sign in again to carry on.
      </EmailText>
      <EmailText>
        If this wasn&apos;t you, change your password and tell your company&apos;s owner.
      </EmailText>
    </EmailLayout>
  );
}

export default SupportNoticeEmail;
