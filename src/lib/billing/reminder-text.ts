import { NIGERIAN_BANKS } from "@/lib/banks";
import { PAYMENT_PROVIDER_WORDS } from "@/lib/payments/provider-words";

import {
  reminderLine,
  reminderPayLine,
  reminderWithheldPayLine,
  type ReminderBank,
  type ReminderLineInput,
} from "./reminders";

/**
 * A payment reminder the person sends themselves (slice L2.8, docs/LIRA.md stage 2 decision 38).
 * Lira drafts the polite opening; everything with a number in it is the server's: the invoice
 * line (number, what is still owed, the due date, from the reminder email's own wording) and the
 * pay line (the bank account). Metalira never sends it.
 *
 * The opening is the model's free text, so it is held to a narrow shape: one line of plain
 * words, no digits (so it can't carry an amount, a date or an account number of its own), no
 * money signs, addresses or links, and no late-fee or threat wording (the owner's "no late-fee
 * wording").
 */

export const REMINDER_WORDING_MIN = 10;
/** The longest opening: a card shows each value in full, up to 200 characters. */
export const REMINDER_WORDING_MAX = 200;

/** Plain English letters and simple punctuation only (after NFKC): no digits, other scripts or look-alikes. */
const PLAIN = /^[A-Za-z ,.'!?;-]+$/;

/** Numbers written as words: an amount, a date or an account number spelt out. */
const NUMBER_WORDS =
  /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|k|bn|percent|per\s*cent|half|quarter|dozen)\b/i;

/** Late fees, interest, penalties, extra charges and threats: never in a reminder Lira drafts. */
const PENALTY =
  /\b(fees?|fines?|charges?|charged|accru\w*|interests?|added|penalt\w*|surcharge\w*|legal|lawyer\w*|solicitor\w*|court\w*|sue|suing|debt[\s-]*collect\w*|blacklist\w*|credit[\s-]*bureau\w*|naira|kobo|ngn)\b/i;

/** Words that send a payment somewhere: the pay line is the server's alone. */
const ROUTING =
  /\b(accounts?|acct|a\/c|transfer\w*|instead|wallet\w*|banks?|banking|iban|sort[\s-]*code|pay\s+(to|into|via|through|with)|new\s+details|updated\s+details|changed\s+details|details\s+have\s+changed)\b/i;

/** Common bank and payment-app names, beyond the bank list's own names and aliases. */
const EXTRA_BANK_WORDS = [
  "gtbank",
  "gtb",
  "gt bank",
  "guaranty",
  "zenith",
  "uba",
  "access",
  "firstbank",
  "first bank",
  "fbn",
  "fcmb",
  "fidelity",
  "union",
  "ecobank",
  "sterling",
  "stanbic",
  "wema",
  "polaris",
  "keystone",
  "providus",
  "opay",
  "palmpay",
  "palm pay",
  "moniepoint",
  "kuda",
  "paga",
  "carbon",
  "fairmoney",
  "vfd",
  "momo",
  "chipper",
  "jaiz",
  "globus",
  "titan",
  "unity",
  "lotus",
];

const escape = (word: string) =>
  word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");

/** Every bank in the list by name and alias (the part before any bracket), and the extra words. */
const BANK_NAMES = new RegExp(
  `\\b(${[
    ...NIGERIAN_BANKS.flatMap((b) => [b.name, ...(b.aliases ?? [])]),
    ...EXTRA_BANK_WORDS,
    ...PAYMENT_PROVIDER_WORDS,
  ]
    .map((n) => n.replace(/\(.*$/, "").trim().toLowerCase())
    .filter((n) => /^[a-z][a-z ]+$/.test(n))
    .map(escape)
    .join("|")})\\b`,
  "i",
);

/** The opening as checked and stored: NFKC (full-width letters and digits become plain), curly quotes straight. */
export function normaliseReminderWording(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Why the opening can't go on a reminder, or null when it can. */
export function reminderWordingProblem(text: string): string | null {
  const value = text.normalize("NFKC").trim();
  if (value.length < REMINDER_WORDING_MIN || value.length > REMINDER_WORDING_MAX) {
    return `Keep the opening to ${REMINDER_WORDING_MIN} to ${REMINDER_WORDING_MAX} characters.`;
  }
  if (!PLAIN.test(value)) {
    return "Write the opening in plain English letters and simple punctuation only, with no numbers: the invoice number, amount, due date and bank account are added for you.";
  }
  if (/\/|\w\.[a-z]{2,}/i.test(value)) return "Leave links out of the opening.";
  if (NUMBER_WORDS.test(value)) {
    return "Leave numbers and amounts out of the opening, in words too: they are added for you.";
  }
  if (PENALTY.test(value)) {
    return "A reminder from Lira never mentions fees, charges, interest, penalties or legal action.";
  }
  if (ROUTING.test(value) || BANK_NAMES.test(value)) {
    return "Leave payment details out of the opening: the pay line with the company's bank account is added for you.";
  }
  return null;
}

/** "Please pay into …": the pay line with its first letter capitalised. */
function payLine(bank: ReminderBank, number: string): string {
  const line = reminderPayLine(bank, [number]);
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
}

export interface ReminderText {
  wording: string;
  invoice: ReminderLineInput;
  today: string;
  /**
   * The account in full, or (slice 9.5, review fix M6) the company's name when the invoice
   * withheld its account because it wasn't verified: then no account is given, only the line
   * asking the client to contact the company.
   */
  bank: ReminderBank | { withheldFor: string };
}

/** Slice 9.5: the pay line when the invoice withheld its account. */
export function withheldPayLine(companyName: string, number: string): string {
  const line = reminderWithheldPayLine(companyName, [number]);
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
}

/** The invoice line, as the reminder email words it. */
export function reminderInvoiceLine(invoice: ReminderLineInput, today: string): string {
  return reminderLine(invoice, today);
}

/** The pay line with the account shown as "ending 1234", for the card. */
export function maskedPayLine(
  bank: Omit<ReminderBank, "accountNumber"> & { last4: string },
  number: string,
): string {
  return payLine({ ...bank, accountNumber: `ending ${bank.last4}` }, number);
}

/** The whole message, as copied: the opening, the invoice line and the pay line. */
export function composeReminder(text: ReminderText): string {
  return [
    text.wording.trim(),
    "",
    reminderInvoiceLine(text.invoice, text.today),
    "withheldFor" in text.bank
      ? withheldPayLine(text.bank.withheldFor, text.invoice.number)
      : payLine(text.bank, text.invoice.number),
  ].join("\n");
}

/** What the WhatsApp link carries: the opening and the invoice line, never the account number. */
export const SHARE_BANK_LINE = "Bank details: paste from the copied text";

export function reminderShareText(text: string): string {
  const [opening = "", , invoiceLine = ""] = text.split("\n");
  // Belt and braces: no run of digits that could be an account number survives.
  return [opening, "", invoiceLine.replace(/\d{6,}/g, ""), SHARE_BANK_LINE].join("\n");
}

/** A WhatsApp link that opens the reminder (without the account) for the person to choose who to send it to. */
export function whatsappLink(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(reminderShareText(message))}`;
}
