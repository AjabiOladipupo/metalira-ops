import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailLink, EmailText } from "../layout";

/**
 * Emails about the company's own collection bank account (slice 2.3): to approvers when a
 * request is raised, and to every owner and finance user when it is approved and when clients'
 * invoices start to show it. The account is named by its bank and last four digits only. Names
 * that are null were left out because they look like a web address (`emailDisplayName`).
 */

type Common = {
  /** Null: the company's name looked like a web address, so generic wording is used. */
  organisationName: string | null;
  /** Null when left out, as above. */
  bankName: string | null;
  /** Last four digits of the account number. */
  last4: string;
  /** Absolute base URL of the app, without a trailing slash. */
  appUrl: string;
};

const company = (name: string | null) => name ?? "your company";
const account = (bankName: string | null, last4: string) =>
  bankName ? `the ${bankName} account ending ${last4}` : `the account ending ${last4}`;

function ReviewLink({ appUrl, label }: { appUrl: string; label: string }) {
  const url = `${appUrl}/app/settings/bank-account`;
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

export const companyBankRequestedSubject = (organisationName: string | null) =>
  organisationName
    ? `${organisationName}: a new bank account for client payments needs your approval`
    : "A new bank account for client payments needs your approval";

/** To each owner and finance user other than the requester. */
export function CompanyBankRequestedEmail({
  organisationName,
  requesterName,
  bankName,
  last4,
  appUrl,
}: Common & { requesterName: string | null }) {
  const who = requesterName ?? "Someone in your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${who} asked clients to pay into ${account(bankName, last4)}.`}
      reason={`You received this email because you approve bank account changes for ${company(organisationName)} on ${APP_NAME}.`}
    >
      <EmailHeading>A new collection account needs a second person</EmailHeading>
      <EmailText>
        {who} asked to make {account(bankName, last4)} the account clients pay{" "}
        {company(organisationName)}&apos;s invoices into.
      </EmailText>
      <EmailText>
        Nothing changes until an owner or finance user other than the requester approves it. After
        approval it waits 72 hours before invoices show it. If you don&apos;t recognise this
        request, reject it.
      </EmailText>
      <ReviewLink appUrl={appUrl} label="Review the request" />
    </EmailLayout>
  );
}

export const companyBankApprovedSubject = (last4: string, newMember = false) =>
  `New collection account ending ${last4} approved: in use in ${newMember ? "7 days" : "72 hours"}`;

/**
 * To every owner and finance user when a second person approves (owners of a change with a new
 * member get CompanyBankSoloEmail with the cancel link instead; finance users get this).
 */
export function CompanyBankApprovedEmail({
  organisationName,
  bankName,
  last4,
  appliesAt,
  appUrl,
  newMember = false,
}: Common & { appliesAt: string; newMember?: boolean }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Invoices show ${account(bankName, last4)} from ${appliesAt}.`}
      reason={`You received this email because you are an owner or finance user of ${company(organisationName)} on ${APP_NAME}.`}
    >
      <EmailHeading>A new collection account was approved</EmailHeading>
      <EmailText>
        {account(bankName, last4).replace(/^the/, "The")} was approved as the account clients pay{" "}
        {company(organisationName)}&apos;s invoices into. For your safety it takes effect on{" "}
        {appliesAt} Lagos time,{" "}
        {newMember
          ? "7 days after approval, because someone new asked for it or approved it (they joined, or became an owner or finance user, in the last 7 days)"
          : "72 hours after approval"}
        . Until then invoices show the current account.
      </EmailText>
      <EmailText>
        If nobody at your company asked for this, an owner or finance user can stop it before it
        takes effect.
      </EmailText>
      <ReviewLink appUrl={appUrl} label="See the change" />
    </EmailLayout>
  );
}

export const companyBankAppliedSubject = (last4: string) =>
  `Clients now pay into the account ending ${last4}`;

/** To every owner and finance user when the account takes effect (or the first one is added). */
export function CompanyBankAppliedEmail({
  organisationName,
  bankName,
  last4,
  appliedAt,
  appUrl,
}: Common & { appliedAt: string }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Invoices show ${account(bankName, last4)} from ${appliedAt}.`}
      reason={`You received this email because you are an owner or finance user of ${company(organisationName)} on ${APP_NAME}.`}
    >
      <EmailHeading>Your collection account has changed</EmailHeading>
      <EmailText>
        Since {appliedAt} Lagos time, invoices from {company(organisationName)} ask clients to pay
        into {account(bankName, last4)}.
      </EmailText>
      <EmailText>
        If nobody at your company asked for this, tell your clients not to pay into it and raise a
        change straight away.
      </EmailText>
      <ReviewLink appUrl={appUrl} label="See the account" />
    </EmailLayout>
  );
}

export const companyBankSoloSubject = (last4: string) =>
  `Your bank account on invoices changes to the account ending ${last4} in 7 days`;

/** Why the change waits 7 days, for the hold emails. */
function holdReason(newMember: boolean, organisationName: string | null) {
  return newMember
    ? `It was approved in ${company(organisationName)} by an owner or finance user, and someone new asked for it or approved it (they joined, or became an owner or finance user, in the last 7 days)`
    : "You confirmed it on your own as the only approver";
}

/**
 * To the owner when they changed the account alone as the company's only approver (FP.3). The
 * cancel link works without signing in, once, until the hold ends; it opens a page with a
 * confirm button, so a mail scanner that follows links cancels nothing.
 */
export function CompanyBankSoloEmail({
  organisationName,
  bankName,
  last4,
  appliesAt,
  cancelUrl,
  appUrl,
  newMember = false,
}: Common & { appliesAt: string; cancelUrl: string; newMember?: boolean }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Invoices show ${account(bankName, last4)} from ${appliesAt}. Not you? Cancel it.`}
      reason={`You received this email because you are the owner of ${company(organisationName)} on ${APP_NAME}.`}
    >
      <EmailHeading>Your bank account on invoices is changing</EmailHeading>
      <EmailText>
        {account(bankName, last4).replace(/^the/, "The")} is to become the account clients pay{" "}
        {company(organisationName)}&apos;s invoices into. {holdReason(newMember, organisationName)},
        so for your safety it takes effect on {appliesAt} Lagos time, 7 days from now. Until then
        invoices show the current account.
      </EmailText>
      <EmailText>
        Not you? Cancel the change. The link works without signing in, once, until the change takes
        effect. Cancelling also signs your account out everywhere; then sign in again and change
        your password.
      </EmailText>
      <EmailButton href={cancelUrl}>Cancel this change</EmailButton>
      <EmailText muted>
        If the button does not work, copy this link into your browser:{" "}
        <EmailLink href={cancelUrl}>{cancelUrl}</EmailLink>
      </EmailText>
    </EmailLayout>
  );
}

export const companyBankSoloReminderSubject = (last4: string) =>
  `Tomorrow: your bank account on invoices changes to the account ending ${last4}`;

/**
 * To the owner about a day before a solo change's 7-day hold ends (FP.3; owner decision, 3 Dec
 * 2026), with the same cancel link as the first email.
 */
export function CompanyBankSoloReminderEmail({
  organisationName,
  bankName,
  last4,
  appliesAt,
  cancelUrl,
  appUrl,
  newMember = false,
}: Common & { appliesAt: string; cancelUrl: string; newMember?: boolean }) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Invoices show ${account(bankName, last4)} from ${appliesAt}. Last chance to cancel.`}
      reason={`You received this email because you are the owner of ${company(organisationName)} on ${APP_NAME}.`}
    >
      <EmailHeading>Your bank account on invoices changes soon</EmailHeading>
      <EmailText>
        On {appliesAt} Lagos time, {company(organisationName)}&apos;s invoices start asking clients
        to pay into {account(bankName, last4)}.{" "}
        {newMember
          ? "It was approved 7 days ago, with someone who had just joined the company involved."
          : "It was confirmed on your own as the only approver, 7 days ago."}
      </EmailText>
      <EmailText>
        Not you? Cancel the change before then. The link works without signing in, once. Cancelling
        also signs your account out everywhere; then sign in again and change your password.
      </EmailText>
      <EmailButton href={cancelUrl}>Cancel this change</EmailButton>
      <EmailText muted>
        If the button does not work, copy this link into your browser:{" "}
        <EmailLink href={cancelUrl}>{cancelUrl}</EmailLink>
      </EmailText>
    </EmailLayout>
  );
}

export const companyBankApproverLeftSubject = (organisationName: string | null) =>
  organisationName
    ? `${organisationName}: you no longer approve its bank account changes`
    : "You no longer approve your company's bank account changes";

/**
 * To an owner or finance user who was removed, or given a role that doesn't approve, when the
 * company is left with one approver or none (FP.3, security review H2). If they didn't expect it,
 * someone may be preparing to change where clients pay.
 */
export function CompanyBankApproverLeftEmail({
  organisationName,
  removed,
  appUrl,
}: {
  organisationName: string | null;
  /** True when removed from the company; false when given another role. */
  removed: boolean;
  appUrl: string;
}) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="If you didn't expect this, tell the company's owner straight away."
      reason={`You received this email because you approved bank account changes for ${company(organisationName)} on ${APP_NAME}.`}
    >
      <EmailHeading>You no longer approve bank account changes</EmailHeading>
      <EmailText>
        {removed
          ? `You were removed from ${company(organisationName)} on ${APP_NAME}.`
          : `Your role at ${company(organisationName)} on ${APP_NAME} changed, and it no longer approves changes to the bank account clients pay into.`}{" "}
        Nobody else there can approve those changes now.
      </EmailText>
      <EmailText>
        If you didn&apos;t expect this, tell the company&apos;s owner straight away, by phone or in
        person: someone may be trying to change where clients pay. For the next 30 days, a change to
        that account still needs a second approver.
      </EmailText>
    </EmailLayout>
  );
}
