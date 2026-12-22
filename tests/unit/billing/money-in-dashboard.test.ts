/** Slice 13.11: the figures at the top of Invoices and Money in. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MoneyInOverview, moneyInFilters } from "@/app/app/_components/money-in-overview";
import {
  keepBalances,
  moneyInCards,
  moneyInFigures,
  moneyInNotes,
  moneyInSentence,
  monthChoice,
  monthSpan,
  owedByAge,
  receivedMonths,
  type BalanceFigures,
  type Received,
  type ToBill,
} from "@/lib/billing/money-in-dashboard";

const TODAY = "2026-12-22";
let n = 0;
const invoice = (over: Partial<BalanceFigures>): BalanceFigures => ({
  invoiceId: `i${++n}`,
  clientId: "coastline",
  issueDate: "2026-11-30",
  dueDate: "2026-12-30",
  outstandingKobo: 100_00n,
  ...over,
});

const BALANCES = [
  invoice({ outstandingKobo: 64_231_251n }),
  invoice({
    clientId: "marina",
    issueDate: "2026-10-31",
    dueDate: "2026-11-30",
    outstandingKobo: 24_935_049n,
  }),
  invoice({ issueDate: "2026-10-01", dueDate: "2026-12-22", outstandingKobo: 1n }),
  // Paid in full, credited or settled with WHT: no balance, so in nothing.
  invoice({ issueDate: "2026-10-31", dueDate: "2026-10-31", outstandingKobo: 0n }),
];
const RECEIVED: Received = {
  hidden: null,
  months: receivedMonths("2026-12-01").map((month, i) => ({
    month,
    kobo: i === 5 ? 20_000_050n : 0n,
    payments: i === 5 ? 1 : 0,
  })),
};
const TO_BILL: ToBill = {
  hidden: null,
  kobo: 14_115_000n,
  upTo: "2026-11-30",
  waiting: 0,
  toDraft: 3,
};

const figures = (over: Partial<Parameters<typeof moneyInFigures>[0]> = {}) =>
  moneyInFigures({
    balances: BALANCES,
    received: RECEIVED,
    toBill: TO_BILL,
    clientId: null,
    clientName: null,
    month: null,
    thisMonth: "2026-12-01",
    today: TODAY,
    ...over,
  });
const values = (f: ReturnType<typeof figures>) =>
  Object.fromEntries(moneyInCards(f).map((c) => [c.id, c.value]));

describe("the figures", () => {
  it("adds up every posted invoice's balance, to the kobo, with today's due date not overdue", () => {
    expect(values(figures())).toEqual({
      owed: "₦891,663.01",
      overdue: "₦249,350.49",
      received: "₦200,000.50",
      "to-bill": "₦141,150.00",
    });
  });

  it("gives the ages the same money as the cards", () => {
    const f = figures();
    const ages = owedByAge(f);
    expect(ages.reduce((s, a) => s + a.kobo, 0n)).toBe(f.ageing.outstanding.kobo);
    expect(ages.slice(1).reduce((s, a) => s + a.kobo, 0n)).toBe(f.ageing.overdue.kobo);
    expect(ages.map((a) => a.label)).toEqual([
      "Not due yet",
      "1–30 days late",
      "31–60 days late",
      "61–90 days late",
      "Over 90 days late",
    ]);
  });

  it("narrows owed and overdue by issue date and client", () => {
    expect(values(figures({ month: "2026-10-01" }))).toMatchObject({
      owed: "₦249,350.50",
      overdue: "₦249,350.49",
    });
    expect(values(figures({ month: "2026-10-01", clientId: "coastline" }))).toMatchObject({
      owed: "₦0.01",
      overdue: "₦0.00",
    });
    expect(keepBalances(BALANCES, { clientId: "marina", month: "2026-11-01" })).toEqual([]);
  });

  it("says which date the month is, and which card it doesn't change", () => {
    const notes = Object.fromEntries(
      moneyInCards(figures({ month: "2026-10-01" })).map((c) => [c.id, c.note]),
    );
    expect(notes.owed).toBe("Today's balance · 2 invoices, issued in October 2026");
    expect(notes.overdue).toBe("Past the due date today · 1 invoice, issued in October 2026");
    expect(notes.received).toContain("October 2026, by bank value date");
    expect(notes["to-bill"]).toBe(
      "Work up to 30 Nov 2026, before VAT. The month doesn't change this",
    );
    expect(moneyInCards(figures())[3]?.note).toBe("Work up to 30 Nov 2026, before VAT");
  });

  it("takes only this month or an earlier one, and ends a month on its last day", () => {
    expect(monthChoice("2027-01-01", "2026-12-01")).toBeNull();
    expect(monthChoice(null, "2026-12-01")).toBeNull();
    expect(monthChoice("2026-12-01", "2026-12-01")).toBe("2026-12-01");
    expect(monthSpan("2028-02-01")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthSpan("2026-12-01").to).toBe("2026-12-31");
    expect(receivedMonths("2026-02-01")[0]).toBe("2025-09-01");
  });
});

describe("the sentence", () => {
  it("answers in one line", () => {
    expect(moneyInSentence(figures())).toBe(
      "Clients owe you ₦891,663.01, ₦249,350.49 of it overdue. ₦200,000.50 received in December 2026.",
    );
    expect(
      moneyInSentence(
        figures({ clientId: "marina", clientName: "Marina Holdings", month: "2026-10-01" }),
      ),
    ).toMatch(
      /^Marina Holdings owes you ₦249,350.49 on invoices issued in October 2026, all of it/,
    );
    expect(moneyInSentence(figures({ balances: [], received: { hidden: "role" } }))).toBe(
      "Nothing is owed to you.",
    );
  });
});

describe("what isn't shown", () => {
  const hidden = figures({ received: { hidden: "role" }, toBill: { hidden: "incomplete" } });
  const html = renderToStaticMarkup(createElement(MoneyInOverview, { figures: hidden }));

  it("says Not shown, never zero, with the reason", () => {
    expect(values(hidden)).toMatchObject({ received: "Not shown", "to-bill": "Not shown" });
    expect(html).toContain("Your role doesn&#x27;t see payments");
    expect(html).toContain("The work couldn&#x27;t all be read");
    expect(html).toContain("Not shown: your role doesn&#x27;t see payments.");
    expect(html).not.toContain('aria-label="Received by month"');
    expect(moneyInSentence(hidden)).not.toContain("received");
    expect(moneyInNotes(hidden)).toEqual([]);
  });

  it("draws both charts and their tables when everything is shown", () => {
    const all = renderToStaticMarkup(
      createElement(MoneyInOverview, { figures: figures(), ageingHref: "/app/collections/ageing" }),
    );
    expect(all).toContain('aria-label="Received by month"');
    expect(all).toContain('aria-label="Owed by age"');
    expect(all).toContain("Ageing by client");
  });

  it("counts what can't be billed yet apart", () => {
    const f = figures({ toBill: { ...TO_BILL, waiting: 2 } as ToBill });
    expect(moneyInNotes(f).map((x) => x.text)).toContain(
      "Not in Not yet billed: 2 approved items that can't be billed yet. Ready to bill says why.",
    );
  });
});

describe("the filters", () => {
  it("links each choice without dropping the others, newest month first", () => {
    const href = (change: Record<string, string | null>) => JSON.stringify(change);
    const [month, client] = moneyInFilters({
      month: "2020-01-01",
      thisMonth: "2026-12-01",
      client: { id: "b" },
      clients: new Map([
        ["b", "Marina"],
        ["a", "Coastline"],
      ]),
      href,
    });
    expect(month?.options[1]).toEqual({
      value: "2026-12-01",
      label: "December 2026",
      href: '{"month":"2026-12"}',
    });
    // A month further back than the list still shows as the choice.
    expect(month?.options.at(-1)?.value).toBe("2020-01-01");
    expect(client).toMatchObject({ on: true, value: "b" });
    expect(client?.options.map((o) => o.label)).toEqual(["All clients", "Coastline", "Marina"]);
  });
});
