import type { CSSProperties } from "react";
import { Section, Text } from "@react-email/components";

import { EmailHeading, EmailLayout, EmailText } from "../layout";
import { emailColors, emailFonts } from "../tokens";

/**
 * The invoice email to a client's billing contacts (slice 6.3, decision 19). Sent from
 * Metalira's domain with the company's name as the sender, replies to the company's invoice
 * email, a copy to it, and the PDF attached. It carries what the client needs to pay: the amount,
 * the due date, the company's bank, account name and account number, and the narration. No
 * tracking, no links into the app (clients have no account).
 */

export interface InvoiceEmailProps {
  appUrl: string;
  /** The company's name as it prints on the invoice. Null: generic wording. */
  companyName: string | null;
  /** "Coastline Logistics Nigeria Ltd". Null: generic wording. */
  clientName: string | null;
  number: string;
  /** "₦642,312.50". */
  amount: string;
  /** For a client that withholds VAT: what it transfers after the VAT (and WHT) withheld. */
  amountToTransfer: string | null;
  /** "If you deduct WHT: ₦11,950.00; please send the credit note.", as the PDF says. */
  whtNote?: string | null;
  /** For a client that withholds VAT: the proof of VAT withheld to send (AC.1). */
  vatProofNote?: string | null;
  /**
   * The VAT wording the PDF prints, word for word (AC.2): "VAT Exempt – Small Business (NTA
   * 2025)", an exempt or zero-rated line, or why VAT isn't charged. Null for none.
   */
  vatNote?: string | null;
  /** "Due 30 Nov 2026" or "Due on receipt". */
  dueLine: string;
  period: string;
  bankName: string;
  accountName: string;
  /** The full account number (the email's purpose; never logged). */
  accountNumber: string;
  /**
   * Slice 9.5: the line on what was checked about the account, word for word as the PDF prints
   * it. Left out: the old "Metalira Ops doesn't check bank details" line.
   */
  bankTrustLine?: string;
  /** Slice 9.5: the account isn't verified and verification is required: no account printed. */
  bankWithheld?: boolean;
}

export function invoiceEmailSubject(companyName: string | null, number: string, amount: string) {
  return companyName
    ? `${companyName}: invoice ${number} for ${amount}`
    : `Invoice ${number} for ${amount}`;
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

export function InvoiceEmail(props: InvoiceEmailProps) {
  const company = props.companyName ?? "Your supplier";
  return (
    <EmailLayout
      appUrl={props.appUrl}
      preview={`${props.number} for ${props.amount}. ${props.dueLine}.`}
      reason={`${company} sent you this invoice through Metalira Ops. Reply to this email to reach ${props.companyName ?? "them"}.`}
    >
      <EmailHeading>
        Invoice {props.number} for {props.amount}
      </EmailHeading>
      <EmailText>
        {props.clientName ? `Dear ${props.clientName}, p` : "P"}lease find attached invoice{" "}
        {props.number} from {company} for {props.period}. The PDF is attached to this email.
      </EmailText>
      <Section style={box}>
        <Text style={label}>Amount due</Text>
        <Text style={strong}>{props.amount}</Text>
        {props.amountToTransfer ? (
          <>
            <Text style={label}>To transfer after amounts withheld</Text>
            <Text style={value}>{props.amountToTransfer}</Text>
          </>
        ) : null}
        <Text style={label}>When</Text>
        <Text style={value}>{props.dueLine}</Text>
        <Text style={label}>Pay by bank transfer</Text>
        {props.bankWithheld ? (
          <Text style={value}>{props.bankTrustLine}</Text>
        ) : (
          <Text style={value}>
            {props.bankName}
            <br />
            {props.accountName}
            <br />
            <strong>{props.accountNumber}</strong>
          </Text>
        )}
        <Text style={label}>Narration</Text>
        <Text style={{ ...value, margin: 0 }}>
          Please use <strong>{props.number}</strong> as the transfer narration.
        </Text>
      </Section>
      {props.vatNote ? <EmailText>{props.vatNote}</EmailText> : null}
      {props.whtNote ? <EmailText>{props.whtNote}</EmailText> : null}
      {props.vatProofNote ? <EmailText>{props.vatProofNote}</EmailText> : null}
      <EmailText muted>
        If you have already paid, thank you. Questions about this invoice go to {company}: reply to
        this email.
      </EmailText>
      {props.bankWithheld ? null : props.bankTrustLine ? (
        <EmailText muted>{props.bankTrustLine}</EmailText>
      ) : (
        <EmailText muted>
          Metalira Ops doesn&apos;t check bank details. If the account above isn&apos;t the one you
          usually pay {company} into, confirm it with them by phone before paying.
        </EmailText>
      )}
    </EmailLayout>
  );
}
