import { APP_NAME } from "@/lib/app";

import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type AdminInviteEmailProps = {
  /** The role in plain words, e.g. "Support". */
  roleLabel: string;
  /** The join link, absolute, with the token in its path. */
  joinUrl: string;
  /** When the link stops working, already formatted in Lagos time. */
  expires: string;
  /** Absolute base URL of the app, without a trailing slash. */
  appUrl: string;
};

export const adminInviteSubject = `You're invited to the ${APP_NAME} admin portal`;

/**
 * Slice AP.1: the invite to Metalira's own admin portal (Metalira staff only). It names no customer
 * company and carries no personal data; the link works once, for this address, for 7 days.
 */
export function AdminInviteEmail({ roleLabel, joinUrl, expires, appUrl }: AdminInviteEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Join the ${APP_NAME} admin portal as ${roleLabel}. The link works until ${expires}.`}
      reason={`You received this email because a ${APP_NAME} admin added this address to the admin portal.`}
    >
      <EmailHeading>Join the admin portal</EmailHeading>
      <EmailText>
        A {APP_NAME} admin added you to the admin portal with the {roleLabel} role. The portal is
        for Metalira staff: it shows customer companies, never their people&apos;s personal data.
      </EmailText>
      <EmailText>
        Open the link, sign in with your password (or choose one if this address has no login yet),
        then set up a code from an authenticator app. You need that code every time you sign in.
      </EmailText>
      <EmailButton href={joinUrl}>Join the admin portal</EmailButton>
      <EmailText muted>
        The link works once, for this address only, until {expires}. If you didn&apos;t expect it,
        ignore this email: nothing changes until the link is used.
      </EmailText>
    </EmailLayout>
  );
}

export default AdminInviteEmail;
