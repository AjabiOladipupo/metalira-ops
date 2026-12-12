import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailLink, EmailText } from "../layout";

/**
 * Emails about verifying the company's bank account (slice 9.5): to the people who can approve
 * when documents are sent, to the sender when someone decides, and, for an owner confirming alone,
 * to every owner with a cancel link and a reminder about a day before it counts. The account is
 * named by its bank and last four digits only; no document, name on a document or number is put in
 * an email. Names that are null were left out because they look like a web address.
 */

type Common = {
  organisationName: string | null;
  bankName: string | null;
  last4: string;
  appUrl: string;
};

const company = (name: string | null) => name ?? "your company";
const account = (bankName: string | null, last4: string) =>
  bankName ? `the ${bankName} account ending ${last4}` : `the account ending ${last4}`;

function PageLink({ appUrl, label }: { appUrl: string; label: string }) {
  const url = `${appUrl}/app/settings/bank-account/verification`;
  return (
    <>
      <EmailButton href={url}>{label}</EmailButton>
      <EmailText muted>
        If the button does not work, copy this link into your browser:{" "}
        <EmailLink href={url}>{url}</EmailLink>
      </EmailText>
    </>
  );
}

export const verificationSubmittedSubject = (organisationName: string | null) =>
  organisationName
    ? `${organisationName}: bank account documents to check`
    : "Bank account documents to check";

/** To each person who can approve, never the sender. */
export function VerificationSubmittedEmail({
  organisationName,
  bankName,
  last4,
  appUrl,
  submitterName,
}: Common & { submitterName: string | null }) {
  const who = submitterName ?? "Someone in your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${who} sent documents to verify ${account(bankName, last4)}.`}
      reason={`You received this email because you approve bank account verification for ${company(organisationName)} on ${APP_NAME}.`}
    >
      <EmailHeading>Documents to check before invoices show the account as verified</EmailHeading>
      <EmailText>
        {who} sent {company(organisationName)}&apos;s documents to verify {account(bankName, last4)}
        . Open them, check the name on them is the account&apos;s, then approve or reject. Someone
        other than {who} must decide.
      </EmailText>
      <PageLink appUrl={appUrl} label="Check the documents" />
    </EmailLayout>
  );
}

export const verificationDecidedSubject = (approved: boolean) =>
  approved ? "Your bank account is verified" : "Your bank account documents were rejected";

/** To the sender, once someone decides. */
export function VerificationDecidedEmail({
  organisationName,
  bankName,
  last4,
  appUrl,
  approved,
  deciderName,
}: Common & { approved: boolean; deciderName: string | null }) {
  const who = deciderName ?? "Someone in your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={
        approved
          ? `${account(bankName, last4)} is verified.`
          : `${who} rejected the documents for ${account(bankName, last4)}.`
      }
      reason={`You received this email because you sent documents to verify ${company(organisationName)}'s bank account on ${APP_NAME}.`}
    >
      <EmailHeading>{approved ? "Bank account verified" : "Documents rejected"}</EmailHeading>
      <EmailText>
        {approved
          ? `${who} checked the documents and approved. New invoices say the account name was checked against ${company(organisationName)}'s documents.`
          : `${who} rejected the documents for ${account(bankName, last4)}. The reason is on the page. Send them again once it's put right.`}
      </EmailText>
      <PageLink appUrl={appUrl} label="Open bank account verification" />
    </EmailLayout>
  );
}

export const verificationSoloSubject = (last4: string) =>
  `Your bank account ending ${last4} is to be marked verified in 7 days`;

/** To every owner, when an owner confirmed their own documents alone: the cancel link. */
export function VerificationSoloEmail({
  organisationName,
  bankName,
  last4,
  appUrl,
  countsAt,
  cancelUrl,
  reminder = false,
  newMember = false,
}: Common & { countsAt: string; cancelUrl: string; reminder?: boolean; newMember?: boolean }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${account(bankName, last4)} counts as verified from ${countsAt}. Not you? Cancel it.`}
      reason={`You received this email because you are an owner of ${company(organisationName)} on ${APP_NAME}.`}
    >
      <EmailHeading>
        {reminder
          ? "Your bank account is marked verified tomorrow"
          : "Your bank account was confirmed as verified"}
      </EmailHeading>
      <EmailText>
        {newMember
          ? `Someone new to ${company(organisationName)} (they joined, or became able to approve, less than 7 days ago) took part in verifying `
          : `An owner of ${company(organisationName)} confirmed their own documents for `}
        {account(bankName, last4)}
        {newMember ? "" : " with nobody else to check them"}. For your safety it counts as verified
        from {countsAt} Lagos time, and invoices posted from then say the account name was checked.
      </EmailText>
      <EmailText>
        Not you? Cancel it. The link works without signing in, once, until then. Cancelling also
        signs that owner out everywhere; then sign in again and choose a new password.
      </EmailText>
      <EmailButton href={cancelUrl}>Cancel this verification</EmailButton>
      <EmailText muted>
        If the button does not work, copy this link into your browser:{" "}
        <EmailLink href={cancelUrl}>{cancelUrl}</EmailLink>
      </EmailText>
    </EmailLayout>
  );
}
