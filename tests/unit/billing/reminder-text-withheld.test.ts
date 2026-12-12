/**
 * Slice 9.5, review fix M6: the payment reminder a person copies (and Lira's card preview) gives
 * no account when the invoice withheld it at posting (not verified once verification was
 * required): the line asks the client to contact the company, and no number is revealed.
 */
import { describe, expect, it } from "vitest";

import { composeReminder, withheldPayLine } from "@/lib/billing/reminder-text";
import {
  describeReminder,
  reminderPinOf,
  type ReminderFacts,
} from "@/server/business/collections/reminder-text";

const facts = (withheldFor: string | null): ReminderFacts => ({
  invoiceId: "11111111-1111-4111-8111-111111111111",
  number: "INV-0412",
  clientName: "Coastline",
  balance: {
    invoiceId: "11111111-1111-4111-8111-111111111111",
    outstandingKobo: 2_150_000n,
    totalKobo: 2_150_000n,
    dueDate: "2027-01-11",
  } as unknown as ReminderFacts["balance"],
  today: "2027-01-20",
  bank: {
    id: "22222222-2222-4222-8222-222222222222",
    bankName: "GTBank",
    accountName: "Adebayo FS",
    last4: "4410",
  },
  withheldFor,
});

describe("a copied reminder for an invoice that withheld its account", () => {
  it("composes with the contact line and no account", () => {
    const text = composeReminder({
      wording: "Hello, a quick reminder about our invoice.",
      invoice: {
        number: "INV-0412",
        outstandingKobo: 2_150_000n,
        totalKobo: 2_150_000n,
        dueDate: "2027-01-11",
      },
      today: "2027-01-20",
      bank: { withheldFor: "Adebayo FS" },
    });
    expect(text).toContain(
      "Please contact Adebayo FS for the account to pay into, and use INV-0412 as the narration.",
    );
    expect(text).not.toMatch(/\d{10}/);
    expect(text).not.toContain("GTBank");
    expect(withheldPayLine("Adebayo FS", "INV-0412")).toMatch(/^Please contact Adebayo FS/);
  });

  it("the card's preview shows the contact line, never the masked account", () => {
    const preview = describeReminder(
      facts("Adebayo FS"),
      "Hello, a quick reminder about our invoice.",
    );
    const pay = preview.changes?.find((c) => c.label === "Pay line")?.after ?? "";
    expect(pay).toMatch(/^Please contact Adebayo FS for the account to pay into/);
    expect(pay).not.toContain("4410");
    expect(preview.summary).toContain("doesn't show the bank account");
    // An invoice that printed its account keeps the masked line.
    const shown = describeReminder(facts(null), "Hello, a quick reminder about our invoice.");
    expect(shown.changes?.find((c) => c.label === "Pay line")?.after).toContain("ending 4410");
    // The pin changes with it, so a card confirmed on one can't copy the other.
    expect(reminderPinOf(facts("Adebayo FS"))).not.toBe(reminderPinOf(facts(null)));
  });
});
