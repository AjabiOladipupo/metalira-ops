import { reminderLine, reminderPayLine, type ReminderBank, type ReminderLineInput } from "./reminders";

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

/** Late fees, interest, penalties and threats: never in a reminder Lira drafts. */
const LATE_FEE =
  /\b(late[\s-]*(payment[\s-]*)?(fee|fees|charge|charges)|penalt\w*|interest|surcharge\w*|legal|lawyer\w*|solicitor\w*|court\w*|sue|suing|debt[\s-]*collect\w*|blacklist\w*|credit[\s-]*bureau\w*|overdue[\s-]*charge\w*)\b/i;

/** Why the opening can't go on a reminder, or null when it can. */
export function reminderWordingProblem(text: string): string | null {
  const value = text.trim();
  if (value.length < REMINDER_WORDING_MIN || value.length > REMINDER_WORDING_MAX) {
    return `Keep the opening to ${REMINDER_WORDING_MIN} to ${REMINDER_WORDING_MAX} characters.`;
  }
  if (/[\p{Cc}\p{Cf}]/u.test(value)) return "Keep the opening to one line of plain text.";
  if (/\d/u.test(value)) {
    return "Leave numbers out of the opening: the invoice number, amount, due date and bank account are added for you.";
  }
  if (/[₦$€£<>@{}[\]\\]|\bNGN\b|\bnaira\b|\bkobo\b/iu.test(value)) {
    return "Leave amounts, addresses and symbols out of the opening: they are added for you.";
  }
  if (/:\/\/|www\.|\b[a-z0-9-]+\.(com|ng|net|org|io|co)\b/i.test(value)) {
    return "Leave links out of the opening.";
  }
  if (LATE_FEE.test(value)) {
    return "A reminder from Lira never mentions late fees, interest, penalties or legal action.";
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
  bank: ReminderBank;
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
    payLine(text.bank, text.invoice.number),
  ].join("\n");
}

/** A WhatsApp link that opens the message for the person to choose who to send it to. */
export function whatsappLink(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}
