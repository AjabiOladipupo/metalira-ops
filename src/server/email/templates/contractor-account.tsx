import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type ContractorAccountEmailProps = {
  event: "requested" | "approved";
  organisationName: string | null;
  contractorName: string;
  /** The member who entered or approved it. */
  actorName: string | null;
  last4: string;
  /** Absolute URL of the contractor's page. */
  contractorUrl: string;
  appUrl: string;
};

export const contractorAccountSubject = (event: "requested" | "approved", contractor: string) =>
  event === "requested"
    ? `A bank account for ${contractor} is waiting for approval`
    : `A bank account for ${contractor} was approved`;

/**
 * Tells owners and Finance that a contractor's bank account was entered or approved (slice 3.10).
 * Names and the last 4 digits only: no bank, no full number, no amounts.
 */
export function ContractorAccountEmail({
  event,
  organisationName,
  contractorName,
  actorName,
  last4,
  contractorUrl,
  appUrl,
}: ContractorAccountEmailProps) {
  const company = organisationName ?? "your company";
  const who = actorName ?? "Someone";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Account ending ${last4} for ${contractorName}.`}
      reason={`You received this email because you approve payments at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>
        {event === "requested" ? "Account waiting for approval" : "Account approved"}
      </EmailHeading>
      <EmailText>
        {who} {event === "requested" ? "entered" : "approved"} a bank account ending {last4} for{" "}
        {contractorName}.
      </EmailText>
      <EmailText>
        {event === "requested"
          ? "Check it with the contractor on a number you already have before you approve it."
          : "It can be paid 72 hours after approval. If this is wrong, stop it on the contractor's page."}
      </EmailText>
      <EmailButton href={contractorUrl}>Open the contractor</EmailButton>
    </EmailLayout>
  );
}

export default ContractorAccountEmail;
