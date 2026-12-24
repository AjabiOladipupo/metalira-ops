import { APP_NAME } from "@/lib/app";

import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type OfferAnsweredEmailProps = {
  organisationName: string | null;
  offersUrl: string;
  appUrl: string;
};

export function offerAnsweredSubject(): string {
  return "Somebody answered a job offer you sent";
}

/** To whoever sent a job offer, when it is answered (slice 2.2b). Neither who, nor what they said. */
export function OfferAnsweredEmail({
  organisationName,
  offersUrl,
  appUrl,
}: OfferAnsweredEmailProps) {
  const company = organisationName ?? "your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Open Offers to see who, and what they said."
      reason={`You received this email because you sent a job offer for ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>Somebody answered a job offer</EmailHeading>
      <EmailText>Open Offers to see who, and what they said.</EmailText>
      <EmailButton href={offersUrl}>Open offers</EmailButton>
    </EmailLayout>
  );
}

export default OfferAnsweredEmail;
