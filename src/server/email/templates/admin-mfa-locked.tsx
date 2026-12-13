import { EmailHeading, EmailLayout, EmailText } from "../layout";

export type AdminMfaLockedEmailProps = {
  /** The admin login that was locked (admins are Metalira staff). */
  lockedEmail: string;
  /** When the code step opens again, already formatted in Lagos time. */
  until: string;
  appUrl: string;
};

export const adminMfaLockedSubject = "An admin portal login was locked after 5 wrong codes";

/**
 * Slice AP.1 (security review M2): sent to every owner admin when an admin login gets 5 wrong
 * authenticator codes in 15 minutes, at most once a login in 24 hours.
 */
export function AdminMfaLockedEmail({ lockedEmail, until, appUrl }: AdminMfaLockedEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`5 wrong codes for ${lockedEmail}: its code step is locked until ${until}.`}
      reason="You received this email because you are an owner admin of the Metalira admin portal."
    >
      <EmailHeading>An admin login is locked for 15 minutes</EmailHeading>
      <EmailText>
        Someone typed 5 wrong authenticator codes for {lockedEmail} in 15 minutes. Its code step is
        locked until {until}, and the app signed that login out everywhere.
      </EmailText>
      <EmailText>
        Whoever typed them knew the password. If it wasn&apos;t the admin, remove them in the portal
        (Admins), ask them to change their password, and add them again.
      </EmailText>
    </EmailLayout>
  );
}

export default AdminMfaLockedEmail;
