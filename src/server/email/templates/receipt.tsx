import type { CSSProperties } from "react";
import { Section, Text } from "@react-email/components";

import { EmailHeading, EmailLayout, EmailText } from "../layout";
import { emailColors, emailFonts } from "../tokens";

/**
 * The receipt email to a client's billing contacts (slice 6.6, decision 17). Sent as the invoice
 * email is (slice 6.3): from Metalira's domain with the company's name as the sender, replies to
 * the company's invoice email, a copy to it, and the receipt PDF attached. It says what was
 * received and what it paid. The account it was paid into is masked: a receipt asks for nothing.
 * No tracking, no links into the app (clients have no account).
 */

export interface ReceiptEmailProps {
  appUrl: string;
  /** The company's name as it prints on the receipt. Null: generic wording. */
  companyName: string | null;
  /** "Coastline Logistics Nigeria Ltd". Null: generic wording. */
  clientName: string | null;
  /** "RCT-0001". */
  number: string;
  /** "₦642,312.50". */
  amount: string;
  /** "Received 30 Oct 2026". */
  receivedLine: string;
  /** "For INV-0412, paid in full". */
  forLine: string;
  /** "Bank transfer to GTBank ••••4410". */
  method: string;
}

export function receiptEmailSubject(companyName: string | null, number: string, amount: string) {
  return companyName
    ? `${companyName}: receipt ${number} for ${amount}`
    : `Receipt ${number} for ${amount}`;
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

export function ReceiptEmail(props: ReceiptEmailProps) {
  const company = props.companyName ?? "Your supplier";
  return (
    <EmailLayout
      appUrl={props.appUrl}
      preview={`${props.number}: ${props.amount} received. ${props.forLine}.`}
      reason={`${company} sent you this receipt through Metalira Ops. Reply to this email to reach ${props.companyName ?? "them"}.`}
    >
      <EmailHeading>
        Receipt {props.number} for {props.amount}
      </EmailHeading>
      <EmailText>
        {props.clientName ? `Dear ${props.clientName}, t` : "T"}hank you for your payment. {company}{" "}
        has received it. The receipt is attached to this email.
      </EmailText>
      <Section style={box}>
        <Text style={label}>Amount received</Text>
        <Text style={strong}>{props.amount}</Text>
        <Text style={label}>When</Text>
        <Text style={value}>{props.receivedLine}</Text>
        <Text style={label}>What it paid</Text>
        <Text style={value}>{props.forLine}</Text>
        <Text style={label}>Method</Text>
        <Text style={{ ...value, margin: 0 }}>{props.method}</Text>
      </Section>
      <EmailText muted>
        Questions about this receipt go to {company}: reply to this email.
      </EmailText>
    </EmailLayout>
  );
}
