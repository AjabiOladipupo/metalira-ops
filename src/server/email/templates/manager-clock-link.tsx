import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type ManagerClockLinkEmailProps = {
  organisationName: string | null;
  /** The manager the email goes to. */
  managerName: string | null;
  /** Who started the link (owner, super admin, HR or admin). */
  requestedByName: string | null;
  /** "14 Dec 2026". */
  expiresOn: string;
  /** Absolute URL of the link screen in the manager app (sign-in first when signed out). */
  linkUrl: string;
  appUrl: string;
};

export const managerClockLinkSubject = (organisationName: string | null) =>
  `Clock in with your manager login${organisationName ? ` at ${organisationName}` : ""}`;

/**
 * Slice MC.1: tells a manager that HR (or an owner, super admin or admin) asked to link their
 * manager login to their own employee record, so they clock in from the manager app. Names only;
 * no staff ID, no personal numbers. The button opens the signed-in link screen: nothing changes
 * until the manager accepts there.
 */
export function ManagerClockLinkEmail({
  organisationName,
  managerName,
  requestedByName,
  expiresOn,
  linkUrl,
  appUrl,
}: ManagerClockLinkEmailProps) {
  const company = organisationName ?? "your company";
  const who = requestedByName ?? "Someone on your team";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${who} asked to let you clock in with your manager login.`}
      reason={`You received this email because you have a manager login at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>Clock in with your manager login</EmailHeading>
      <EmailText>
        {managerName ? `${managerName}, ` : ""}
        {who} asked to link your manager login to your own employee record at {company}.
      </EmailText>
      <EmailText>
        Once you accept, you see your own shifts and clock in and out from My time. Your role and
        what you can do stay the same.
      </EmailText>
      <EmailText>Accept by {expiresOn}. If you weren&apos;t expecting this, decline it.</EmailText>
      <EmailButton href={linkUrl}>Review the link</EmailButton>
    </EmailLayout>
  );
}

export default ManagerClockLinkEmail;

export type ManagerClockLinkOwnerEmailProps = {
  organisationName: string | null;
  /** The owner or super admin whose login is now linked. */
  managerName: string | null;
  /** "an owner" or "a super admin". */
  roleLabel: string;
  /** The employee record's name and staff ID. */
  workerName: string | null;
  staffId: string | null;
  /**
   * Slice MC.3: the company's only owner linked their own login in one step (they get this email
   * themselves). Defaults to false: a link another owner started.
   */
  selfLinked?: boolean;
  /**
   * Money review L1 (slice MC.3): pay rates, and adjustments on runs not yet released, that the
   * linked manager added to this record themselves before the link. Shown when above 0.
   */
  ownPayRates?: number;
  ownOpenAdjustments?: number;
  /** Absolute URL of the employee page. */
  workerUrl: string;
  appUrl: string;
};

/**
 * Money review L1: one sentence about pay items the linked manager set on their own record, or
 * null when there are none.
 */
export function ownPayItemsSentence(
  ownPayRates: number,
  ownOpenAdjustments: number,
  selfLinked: boolean,
): string | null {
  const parts: string[] = [];
  if (ownPayRates > 0) parts.push(`${ownPayRates} pay ${ownPayRates === 1 ? "rate" : "rates"}`);
  if (ownOpenAdjustments > 0) {
    parts.push(
      `${ownOpenAdjustments} payroll ${ownOpenAdjustments === 1 ? "adjustment" : "adjustments"} on runs not yet released`,
    );
  }
  if (parts.length === 0) return null;
  const items = parts.join(" and ");
  return selfLinked
    ? `You added ${items} to this record yourself. Ask HR or a super admin to check them.`
    : `They added ${items} to this record themselves. Check them on the employee page.`;
}

export const managerClockLinkOwnerSubject = (organisationName: string | null) =>
  `A login with full access now clocks in${organisationName ? ` at ${organisationName}` : ""}`;

/** Slice MC.3: the subject when the only owner linked their own login. */
export const soleOwnerSelfLinkSubject = (organisationName: string | null) =>
  `Your login was linked to your employee record${organisationName ? ` at ${organisationName}` : ""}`;

/**
 * Slice MC.1 (security review M2): tells every owner that an owner's or super admin's login was
 * linked to an employee record, so they can check it. Names and staff ID only.
 */
export function ManagerClockLinkOwnerEmail({
  organisationName,
  managerName,
  roleLabel,
  workerName,
  staffId,
  selfLinked = false,
  ownPayRates = 0,
  ownOpenAdjustments = 0,
  workerUrl,
  appUrl,
}: ManagerClockLinkOwnerEmailProps) {
  const company = organisationName ?? "your company";
  const who = managerName ?? `Someone who is ${roleLabel}`;
  const record = workerName ? `${workerName}${staffId ? ` (${staffId})` : ""}` : "an employee";
  const payItems = ownPayItemsSentence(ownPayRates, ownOpenAdjustments, selfLinked);
  if (selfLinked) {
    return (
      <EmailLayout
        appUrl={appUrl}
        preview={`Your login is now linked to the employee record of ${record}.`}
        reason={`You received this email because you are an owner of ${company} in ${APP_NAME}.`}
      >
        <EmailHeading>Your login was linked to your employee record</EmailHeading>
        <EmailText>
          After you typed your password, your owner login at {company} was linked to the employee
          record of {record}. You now clock in from My time and see your own hours, leave and pay
          under Me. Your role stays the same.
        </EmailText>
        <EmailText>
          If you didn&apos;t do this, change your password now. Only another owner can unlink it, on
          the employee page.
        </EmailText>
        {payItems ? <EmailText>{payItems}</EmailText> : null}
        <EmailButton href={workerUrl}>Open the employee page</EmailButton>
      </EmailLayout>
    );
  }
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${who} linked their login to an employee record.`}
      reason={`You received this email because you are an owner of ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>A login with full access now clocks in</EmailHeading>
      <EmailText>
        {who}, {roleLabel} at {company}, accepted a link from their login to the employee record of{" "}
        {record}. They now clock in and out from My time for that record.
      </EmailText>
      <EmailText>
        If this isn&apos;t right, an owner can unlink it on the employee page. Their role stays the
        same either way.
      </EmailText>
      {payItems ? <EmailText>{payItems}</EmailText> : null}
      <EmailButton href={workerUrl}>Open the employee page</EmailButton>
    </EmailLayout>
  );
}
