/**
 * Slice 6.8: the reminder schedule (src/lib/billing/reminders.ts; decision 21, open questions 12
 * and 13 at their defaults): 3 days before due only for terms of 14 days or more, then 1, 7, 14
 * and 30 days past due, then every 30 days, at most 6; never paused, settled or switched off; a
 * missed day never sends twice; one email per client; the default wording.
 */
import { describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import {
  DEFAULT_REMINDER_POLICY,
  groupByClient,
  reminderLine,
  reminderPayLine,
  reminderSteps,
  reminderSubject,
  remindersDue,
  type ReminderInvoice,
} from "@/lib/billing/reminders";

/** INV-0413 after the part payment: ₦249,350 owed, issued 31 Oct on 30-day terms. */
const INV_0413: ReminderInvoice = {
  invoiceId: "inv-0413",
  clientId: "marina",
  outstandingKobo: 24_935_000n,
  dueDate: "2026-11-30",
  termsDays: 30,
  clientPaused: false,
  invoicePaused: false,
};
const P = DEFAULT_REMINDER_POLICY;

/** Runs the daily job every day from `from` for `days`, answering each step it sends. */
function simulate(invoice: ReminderInvoice, from: string, days: number, skip = new Set<string>()) {
  const answered: string[] = [];
  const sentOn: string[] = [];
  for (let d = 0; d < days; d++) {
    const today = addDays(from, d);
    if (skip.has(today)) continue;
    const r = remindersDue(invoice, answered, today, P);
    if (r.due) {
      expect(r.ordinal).toBe(answered.length + 1);
      answered.push(r.stepOn);
      sentOn.push(today);
    }
  }
  return { answered, sentOn };
}

describe("the accept line", () => {
  it("on 15 Dec 2026 one reminder is due for INV-0413 (the 14-days-past-due step)", () => {
    expect(remindersDue(INV_0413, [], "2026-12-15", P)).toEqual({
      due: true,
      stepOn: "2026-12-14",
      ordinal: 1,
    });
    // Run again the same day, or the next, once it is answered: nothing more.
    expect(remindersDue(INV_0413, ["2026-12-14"], "2026-12-15", P)).toEqual({
      due: false,
      reason: "answered",
    });
    expect(remindersDue(INV_0413, ["2026-12-14"], "2026-12-16", P).due).toBe(false);
  });

  it("never to a paused client or invoice", () => {
    expect(remindersDue({ ...INV_0413, clientPaused: true }, [], "2026-12-15", P)).toEqual({
      due: false,
      reason: "paused",
    });
    expect(remindersDue({ ...INV_0413, invoicePaused: true }, [], "2026-12-15", P)).toEqual({
      due: false,
      reason: "paused",
    });
  });

  it("a seventh reminder is never sent, however long the invoice stays unpaid", () => {
    const { answered, sentOn } = simulate(INV_0413, "2026-10-31", 3 * 365);
    expect(sentOn).toEqual([
      "2026-11-27",
      "2026-12-01",
      "2026-12-07",
      "2026-12-14",
      "2026-12-30",
      "2027-01-29",
    ]);
    expect(answered).toHaveLength(6);
    expect(remindersDue(INV_0413, answered, "2027-03-01", P)).toEqual({
      due: false,
      reason: "cap",
    });
    expect(remindersDue(INV_0413, answered, "2029-12-31", P).due).toBe(false);
  });
});

describe("the cadence", () => {
  it("sends 3 days before the due date only on terms of 14 days or more", () => {
    expect(reminderSteps(INV_0413, P, "2026-11-29")).toEqual(["2026-11-27"]);
    expect(remindersDue(INV_0413, [], "2026-11-27", P)).toMatchObject({ stepOn: "2026-11-27" });
    expect(remindersDue(INV_0413, [], "2026-11-26", P)).toEqual({ due: false, reason: "not_yet" });

    const fourteen = { ...INV_0413, termsDays: 14 };
    expect(reminderSteps(fourteen, P, "2026-11-30")).toEqual(["2026-11-27"]);
    const seven = { ...INV_0413, termsDays: 7 };
    expect(reminderSteps(seven, P, "2026-11-30")).toEqual([]);
    expect(remindersDue(seven, [], "2026-11-30", P)).toEqual({ due: false, reason: "not_yet" });
    expect(remindersDue(seven, [], "2026-12-01", P)).toMatchObject({ stepOn: "2026-12-01" });
    // Never before the issue date: 20 days before due on 14-day terms is left out.
    expect(reminderSteps(fourteen, { ...P, daysBeforeDue: 20 }, "2026-11-30")).toEqual([]);
    const onReceipt = { ...INV_0413, termsDays: 0 };
    expect(reminderSteps(onReceipt, P, "2026-12-02")).toEqual(["2026-12-01"]);
  });

  it("repeats every 30 days after day 30, when the cap allows", () => {
    expect(reminderSteps(INV_0413, { ...P, cap: 12 }, "2027-03-31")).toEqual([
      "2026-11-27",
      "2026-12-01",
      "2026-12-07",
      "2026-12-14",
      "2026-12-30",
      "2027-01-29",
      "2027-02-28",
      "2027-03-30",
    ]);
  });

  it("works across month ends: due 31 Jan, day 30 is 2 Mar (1 Mar in a leap year)", () => {
    const jan = { ...INV_0413, dueDate: "2027-01-31" };
    expect(reminderSteps(jan, P, "2027-03-02").slice(-1)).toEqual(["2027-03-02"]);
    const leap = { ...INV_0413, dueDate: "2028-01-31" };
    expect(reminderSteps(leap, P, "2028-03-01").slice(-1)).toEqual(["2028-03-01"]);
  });

  it("a missed day never sends twice: days 1 and 7 missed give one reminder on day 8", () => {
    const skip = new Set(["2026-12-01", "2026-12-07"]);
    const { answered, sentOn } = simulate(INV_0413, "2026-11-20", 20, skip);
    expect(sentOn).toEqual(["2026-11-27", "2026-12-02", "2026-12-08"]);
    expect(answered).toEqual(["2026-11-27", "2026-12-01", "2026-12-07"]);
    // A job that first runs on 15 Dec sends once, for the latest step, not four times.
    const late = simulate(INV_0413, "2026-12-15", 10);
    expect(late.sentOn).toEqual(["2026-12-15"]);
    expect(late.answered).toEqual(["2026-12-14"]);
  });

  it("a refused or failed send answers nothing, so the next day tries again", () => {
    // The 14 Dec reminder was refused by a cap: nothing answered it.
    expect(remindersDue(INV_0413, ["2026-12-07"], "2026-12-15", P)).toMatchObject({
      due: true,
      stepOn: "2026-12-14",
      ordinal: 2,
    });
  });

  it("never on a settled invoice, or with reminders off", () => {
    expect(remindersDue({ ...INV_0413, outstandingKobo: 0n }, [], "2026-12-15", P)).toEqual({
      due: false,
      reason: "settled",
    });
    expect(remindersDue(INV_0413, [], "2026-12-15", { ...P, enabled: false })).toEqual({
      due: false,
      reason: "off",
    });
  });

  it("refuses a policy outside the settings' ranges", () => {
    expect(() => remindersDue(INV_0413, [], "2026-12-15", { ...P, cap: 0 })).toThrow(RangeError);
    expect(() => remindersDue(INV_0413, [], "2026-12-15", { ...P, daysAfterDue: [] })).toThrow(
      RangeError,
    );
    expect(() => remindersDue(INV_0413, [], "2026-12-15", { ...P, repeatDays: 0 })).toThrow(
      RangeError,
    );
  });
});

describe("grouping", () => {
  it("one email per client, oldest due first, at most 20 invoices", () => {
    const items = [
      {
        invoiceId: "b",
        clientId: "marina",
        stepOn: "2026-12-14",
        dueDate: "2026-11-30",
        number: "INV-0420",
      },
      {
        invoiceId: "a",
        clientId: "marina",
        stepOn: "2026-12-14",
        dueDate: "2026-10-31",
        number: "INV-0400",
      },
      {
        invoiceId: "c",
        clientId: "coastline",
        stepOn: "2026-12-14",
        dueDate: "2026-11-30",
        number: "INV-0412",
      },
    ];
    const groups = groupByClient(items);
    expect([...groups.keys()].sort()).toEqual(["coastline", "marina"]);
    expect(groups.get("marina")?.map((i) => i.number)).toEqual(["INV-0400", "INV-0420"]);
    const many = Array.from({ length: 25 }, (_, i) => ({
      invoiceId: `i${i}`,
      clientId: "marina",
      stepOn: "2026-12-14",
      dueDate: "2026-11-30",
      number: `INV-${String(1000 + i)}`,
    }));
    expect(groupByClient(many).get("marina")).toHaveLength(20);
  });
});

describe("wording (open question 13, the default)", () => {
  it("states the amount, the due date, the bank and the invoice number as the narration", () => {
    expect(
      reminderLine(
        {
          number: "INV-0412",
          outstandingKobo: 64_231_250n,
          totalKobo: 64_231_250n,
          dueDate: "2026-11-30",
        },
        "2026-12-01",
      ),
    ).toBe("INV-0412 for ₦642,312.50 was due on 30 Nov 2026.");
    expect(
      reminderLine(
        {
          number: "INV-0413",
          outstandingKobo: 24_935_000n,
          totalKobo: 44_935_000n,
          dueDate: "2026-11-30",
        },
        "2026-12-15",
      ),
    ).toBe("INV-0413 for ₦249,350.00 (still owed of ₦449,350.00 invoiced) was due on 30 Nov 2026.");
    expect(
      reminderLine(
        { number: "INV-0413", outstandingKobo: 1n, totalKobo: 1n, dueDate: "2026-11-30" },
        "2026-11-27",
      ),
    ).toBe("INV-0413 for ₦0.01 is due on 30 Nov 2026.");
    const bank = {
      bankName: "GTBank",
      accountName: "Adebayo Facility Services Ltd",
      accountNumber: "0123454410",
    };
    expect(reminderPayLine(bank, ["INV-0412"])).toBe(
      "please pay into GTBank 0123454410 (Adebayo Facility Services Ltd) with INV-0412 as the narration.",
    );
    expect(reminderPayLine(bank, ["INV-0412", "INV-0415"])).toContain(
      "with each invoice's number (INV-0412, INV-0415) as the narration of its transfer.",
    );
    expect(reminderSubject("Adebayo Facility Services", ["INV-0413"])).toBe(
      "Adebayo Facility Services: payment reminder for INV-0413",
    );
    expect(reminderSubject(null, ["INV-0412", "INV-0413"])).toBe("Payment reminder for 2 invoices");
  });
});
