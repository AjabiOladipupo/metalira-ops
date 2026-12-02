import type { CSSProperties } from "react";
import { Section, Text } from "@react-email/components";

import { EmailHeading, EmailLayout, EmailText } from "../layout";
import { emailColors, emailFonts } from "../tokens";

/**
 * The credit note email to a client's billing contacts (slice 6.7, decision 16): sent when Finance
 * chooses, from Metalira's domain with the company's name as the sender, replies to the company's
 * invoice email, a copy to it, and the PDF attached. It says what was credited and, when the
 * invoice was already paid, what the client now holds as credit. No bank details (nothing is
 * asked for), no links into the app.
 */

export interface CreditNoteEmailProps {
  appUrl: string;
  companyName: string | null;
  clientName: string | null;
  number: string;
  invoiceNumber: string;
  /** "₦22,187.50" (the credit note's total, as a positive figure). */
  amount: string;
  reason: string;
  /** "₦21,637.50 is held as your credit with us." or null. */
  creditLine: string | null;
}

export function creditNoteEmailSubject(
  companyName: string | null,
  number: string,
  invoiceNumber: string,
) {
  return companyName
    ? `${companyName}: credit note ${number} for ${invoiceNumber}`
    : `Credit note ${number} for ${invoiceNumber}`;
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
const strong: CSSProperties = { ...value, fontSize: 18, fontWeight: 700 };

export function CreditNoteEmail(props: CreditNoteEmailProps) {
  const company = props.companyName ?? "Your supplier";
  return (
    <EmailLayout
      appUrl={props.appUrl}
      preview={`${props.number} credits ${props.amount} on ${props.invoiceNumber}.`}
      reason={`${company} sent you this credit note through Metalira Ops. Reply to this email to reach ${props.companyName ?? "them"}.`}
    >
      <EmailHeading>
        Credit note {props.number} for {props.amount}
      </EmailHeading>
      <EmailText>
        {props.clientName ? `Dear ${props.clientName}, p` : "P"}lease find attached credit note{" "}
        {props.number} from {company}, which credits invoice {props.invoiceNumber}. The PDF is
        attached to this email.
      </EmailText>
      <Section style={box}>
        <Text style={label}>Credited</Text>
        <Text style={strong}>{props.amount}</Text>
        <Text style={label}>Invoice</Text>
        <Text style={value}>{props.invoiceNumber}</Text>
        <Text style={label}>Reason</Text>
        <Text style={{ ...value, margin: 0 }}>{props.reason}</Text>
      </Section>
      {props.creditLine ? <EmailText>{props.creditLine}</EmailText> : null}
      <EmailText muted>
        Questions about this credit note go to {company}: reply to this email.
      </EmailText>
    </EmailLayout>
  );
}
