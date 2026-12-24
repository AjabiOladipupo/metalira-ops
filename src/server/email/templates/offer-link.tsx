import { APP_NAME } from "@/lib/app";
import { formatDate, lagosToday } from "@/lib/dates";
import { OFFER_LINK_DAYS } from "@/lib/offers";

import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type OfferLinkEmailProps = {
  organisationName: string;
  senderName: string;
  /** The address it goes to, which the page asks for. */
  email: string;
  url: string;
  expiresAt: string;
  appUrl: string;
  /** Where to report a fake offer; unset, the line is left out. */
  reportEmail?: string;
};

export function offerLinkSubject(organisationName: string): string {
  return `${organisationName} sent you a letter`;
}

/**
 * The one email with a job offer's link (slice 2.2b). It says who sent it and what the page asks for, so the
 * person can tell it is real. Never what the letter is about, the job, the pay or their name; and nothing in it
 * answers the letter.
 */
export function OfferLinkEmail({
  organisationName,
  senderName,
  email,
  url,
  expiresAt,
  appUrl,
  reportEmail,
}: OfferLinkEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${senderName} at ${organisationName} sent you a letter to read.`}
      reason={`You received this email because ${organisationName} typed your address in ${APP_NAME}. Not for you? Ignore it: nobody can open the letter without your address.`}
    >
      <EmailHeading>{organisationName} sent you a letter</EmailHeading>
      <EmailText>
        {senderName} at {organisationName} sent it. Open it to read it, then answer it there.
      </EmailText>
      <EmailText>
        The page asks you to type this email address, {email}. It never asks for a password, a PIN,
        a bank account or money.
      </EmailText>
      <EmailButton href={url}>Read the letter</EmailButton>
      <EmailText muted>
        The link works until {formatDate(lagosToday(new Date(expiresAt)))}, {OFFER_LINK_DAYS} days
        from today. Don&apos;t forward it.
      </EmailText>
      {reportEmail ? (
        <EmailText muted>
          Think this is fake? Don&apos;t pay anybody. Tell Metalira: {reportEmail}
        </EmailText>
      ) : null}
    </EmailLayout>
  );
}

export default OfferLinkEmail;
