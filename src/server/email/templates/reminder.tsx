import type { CSSProperties } from "react";
import { Section, Text } from "@react-email/components";

import { EmailHeading, EmailLayout, EmailText } from "../layout";
import { emailColors, emailFonts } from "../tokens";

/**
 * The payment reminder to a client's billing contacts (slice 6.8, decision 21; the wording is
 * open question 13's default). One email per client a day covers every invoice due a reminder.
 * Like the invoice email it comes from Metalira's domain with the company's name as the sender,
 * replies to the company's invoice email with a copy to it, and carries what the client needs to
 * pay: each invoice's balance and due date, the company's bank account in full and the invoice
 * number as the narration. No tracking, no links into the app.
 */

export interface ReminderEmailAccount {
  bankName: string;
  accountName: string;
  /** The full account number (the email's purpose; never logged). */
  accountNumber: string;
  /** The invoice numbers to pay into this account. */
  numbers: string[];
  /** "please pay into GTBank 0123454410 (…) with INV-0413 as the narration." */
  payLine: string;
  /** Slice 9.5: what was checked about the account, as these invoices' PDFs print it. */
  trustLine?: string;
  /** Slice 9.5: not verified once verification is required: no account printed. */
  withheld?: boolean;
}

export interface ReminderEmailProps {
  appUrl: string;
  companyName: string | null;
  clientName: string | null;
  /** "INV-0413 for ₦249,350.00 (the balance of ₦449,350.00) was due on 30 Nov 2026." */
  lines: string[];
  accounts: ReminderEmailAccount[];
  /** True when the invoice PDFs are attached. */
  attached: boolean;
}

const box: CSSProperties = {
  backgroundColor: emailColors.surface,
  borderRadius: 8,
  padding: "16px 20px",
  margin: "0 0 20px",
};
const label: CSSProperties = {
  color: emailColors.fgMuted,
  fontFamily: emailFonts.body,
  fontSize: 12,
  fontWeight: 600,
  letterSpacing: "0.04em",
  lineHeight: "18px",
  margin: "0",
  textTransform: "uppercase",
};
const value: CSSProperties = {
  color: emailColors.fg,
  fontFamily: emailFonts.body,
  fontSize: 15,
  lineHeight: "22px",
  margin: "0 0 10px",
};

/** Slice 9.5: each account's line once (the withheld ones print inside their box). */
function trustLines(accounts: readonly ReminderEmailAccount[]): string[] {
  return [
    ...new Set(
      accounts.flatMap((a) => (a.trustLine !== undefined && !a.withheld ? [a.trustLine] : [])),
    ),
  ];
}

export function ReminderEmail(props: ReminderEmailProps) {
  const company = props.companyName ?? "Your supplier";
  const several = props.lines.length > 1;
  return (
    <EmailLayout
      appUrl={props.appUrl}
      preview={props.lines[0] ?? "Payment reminder"}
      reason={`${company} sent you this reminder through Metalira Ops. Reply to this email to reach ${props.companyName ?? "them"}.`}
    >
      <EmailHeading>Payment reminder</EmailHeading>
      <EmailText>{props.clientName ? `Dear ${props.clientName},` : "Hello,"}</EmailText>
      {props.lines.map((line) => (
        <EmailText key={line}>{line}</EmailText>
      ))}
      <EmailText>
        If you have paid, thank you and please ignore this. Otherwise{" "}
        {props.accounts.length === 1
          ? props.accounts[0]?.payLine
          : "please pay each invoice into the account shown for it below, with its number as the narration."}
      </EmailText>
      {props.accounts.map((a) => (
        <Section style={box} key={`${a.bankName}-${a.accountNumber}-${a.numbers.join(",")}`}>
          {props.accounts.length > 1 ? (
            <>
              <Text style={label}>For</Text>
              <Text style={value}>{a.numbers.join(", ")}</Text>
            </>
          ) : null}
          <Text style={label}>Pay by bank transfer</Text>
          {a.withheld ? (
            <Text style={value}>{a.trustLine}</Text>
          ) : (
            <Text style={value}>
              {a.bankName}
              <br />
              {a.accountName}
              <br />
              <strong>{a.accountNumber}</strong>
            </Text>
          )}
          <Text style={label}>Narration</Text>
          <Text style={{ ...value, margin: 0 }}>
            {a.numbers.length === 1 ? (
              <>
                Please use <strong>{a.numbers[0]}</strong> as the transfer narration.
              </>
            ) : (
              <>Please use each invoice&apos;s number as the narration of its transfer.</>
            )}
          </Text>
        </Section>
      ))}
      <EmailText muted>
        {props.attached
          ? `The ${several ? "invoices are" : "invoice is"} attached again for your records.`
          : `Reply to this email for a copy of the ${several ? "invoices" : "invoice"}.`}{" "}
        Questions go to {company}: reply to this email.
      </EmailText>
      {trustLines(props.accounts).map((line) => (
        <EmailText muted key={line}>
          {line}
        </EmailText>
      ))}
      {props.accounts.some((a) => a.trustLine !== undefined) ? null : (
        <EmailText muted>
          Metalira Ops doesn&apos;t check bank details. If the account above isn&apos;t the one you
          usually pay {company} into, confirm it with them by phone before paying.
        </EmailText>
      )}
    </EmailLayout>
  );
}
