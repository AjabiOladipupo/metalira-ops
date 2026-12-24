import { APP_NAME } from "@/lib/app";

import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type LetterDeclinedEmailProps = {
  organisationName: string | null;
  /** Absolute URL of People > Letters, the ones people don't agree to. */
  lettersUrl: string;
  appUrl: string;
};

export function letterDeclinedSubject(): string {
  return "Somebody doesn't agree to a letter you sent";
}

/**
 * To whoever sent a letter, at once, when the person doesn't agree to it (slice 2.2a). It names neither the
 * person nor the letter, and never the reason: those are in the app.
 */
export function LetterDeclinedEmail({
  organisationName,
  lettersUrl,
  appUrl,
}: LetterDeclinedEmailProps) {
  const company = organisationName ?? "your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Open Letters to see who, and why."
      reason={`You received this email because you sent a letter for ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>Somebody doesn&apos;t agree to a letter</EmailHeading>
      <EmailText>
        They read it and said they don&apos;t agree. Open Letters to see who, and why.
      </EmailText>
      <EmailText muted>You can send a new letter that says something else.</EmailText>
      <EmailButton href={lettersUrl}>Open letters</EmailButton>
    </EmailLayout>
  );
}

export default LetterDeclinedEmail;
