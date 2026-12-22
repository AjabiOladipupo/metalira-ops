// Slice 11.5: the checklist's items for each combination of answers, ticks from real counts,
// what a role that can't open a step sees, and when the card goes.
import { describe, expect, it } from "vitest";

import { planSetup, type SetupAnswers } from "@/lib/setup/answers";
import {
  EMPTY_FACTS,
  buildChecklist,
  checklistKeys,
  isRealSite,
  type ChecklistFacts,
  type ChecklistKey,
} from "@/lib/setup/checklist";

const CLIENT = "c0000000-0000-4000-8000-000000000001";

function answers(over: Partial<SetupAnswers> = {}): SetupAnswers {
  return {
    industry: "security",
    staffBand: "11_50",
    sendsInvoices: true,
    runsPayroll: true,
    ...over,
  };
}

const keysFor = (a: SetupAnswers, locked: string[] = []): ChecklistKey[] =>
  checklistKeys(planSetup(a, locked).modules, a);

const build = (
  a: SetupAnswers,
  facts: Partial<ChecklistFacts> = {},
  canOpen: (href: string) => boolean = () => true,
  locked: string[] = [],
) =>
  buildChecklist({
    answers: a,
    modules: planSetup(a, locked).modules,
    facts: { ...EMPTY_FACTS, ...facts },
    canOpen,
  });

describe("which items a company gets", () => {
  it("a company with staff gets the seven items, the first already done", () => {
    expect(keysFor(answers())).toEqual([
      "company",
      "site",
      "people",
      "needs",
      "roster",
      "app",
      "clock_in",
    ]);
    const list = build(answers())!;
    expect(list.total).toBe(7);
    expect(list.done).toBe(1);
    expect(list.items[0]).toMatchObject({ key: "company", done: true });
    expect(list.next.key).toBe("site");
  });

  it("the invoices and payroll answers don't change a rostered company's seven items", () => {
    for (const sendsInvoices of [true, false]) {
      for (const runsPayroll of [true, false]) {
        expect(keysFor(answers({ sendsInvoices, runsPayroll }))).toEqual([
          "company",
          "site",
          "people",
          "needs",
          "roster",
          "app",
          "clock_in",
        ]);
      }
    }
  });

  it("a company with no staff that sends invoices starts from clients, contract and invoice", () => {
    expect(keysFor(answers({ industry: "other", staffBand: "none", runsPayroll: false }))).toEqual([
      "company",
      "client",
      "contract",
      "invoice",
    ]);
  });

  it("a company with no staff that doesn't send invoices gets company and first client", () => {
    expect(
      keysFor(
        answers({ industry: "other", staffBand: "none", runsPayroll: false, sendsInvoices: false }),
      ),
    ).toEqual(["company", "client"]);
  });

  it("no roster items when Shifts is off", () => {
    // Payroll with no staff: People on, Shifts off.
    const a = answers({ industry: "other", staffBand: "none", runsPayroll: true });
    expect(keysFor(a)).toEqual(["company", "site", "people", "client"]);
    expect(keysFor({ ...a, sendsInvoices: false })).toEqual(["company", "site", "people"]);
    // Shifts removed by Metalira support.
    expect(keysFor(answers(), ["shifts"])).toEqual(["company", "site", "people", "client"]);
  });

  it("no items beyond Company details for a role that can open none of them", () => {
    expect(build(answers(), {}, () => false)).toBeNull();
  });

  it("leaves out the steps a role can't open, and the card closes over the rest", () => {
    const noRoster = (href: string) => !href.startsWith("/app/roster");
    const list = build(answers(), { sites: 1, people: 5, posts: 1, punches: 2 }, noRoster);
    expect(list).toBeNull();
    const open = build(answers(), { sites: 1, people: 5 }, noRoster)!;
    expect(open.items.map((i) => i.key)).toEqual([
      "company",
      "site",
      "people",
      "needs",
      "app",
      "clock_in",
    ]);
    expect(open.next.key).toBe("needs");
  });
});

describe("ticks come from real counts", () => {
  it("each item ticks from its own count and nothing else", () => {
    // A published roster had posts to fill, and a clock-in means workers are on the app.
    const implied: Partial<Record<ChecklistKey, ChecklistKey>> = {
      roster: "needs",
      clock_in: "app",
    };
    const cases: [ChecklistKey, Partial<ChecklistFacts>, SetupAnswers][] = [
      ["site", { sites: 1 }, answers()],
      ["people", { people: 1 }, answers()],
      ["needs", { posts: 1 }, answers()],
      ["roster", { rosters: 1 }, answers()],
      ["clock_in", { punches: 1 }, answers()],
      [
        "client",
        { clients: 1 },
        answers({ industry: "other", staffBand: "none", runsPayroll: false }),
      ],
      [
        "contract",
        { contracts: 1 },
        answers({ industry: "other", staffBand: "none", runsPayroll: false }),
      ],
      [
        "invoice",
        { invoices: 1 },
        answers({ industry: "other", staffBand: "none", runsPayroll: false }),
      ],
    ];
    for (const [key, facts, a] of cases) {
      const list = build(a, facts)!;
      for (const item of list.items) {
        expect(item.done, `${key} / ${item.key}`).toBe(
          item.key === "company" || item.key === key || item.key === implied[key],
        );
      }
    }
  });

  it("zero counts leave everything but Company details open", () => {
    const list = build(answers())!;
    expect(list.items.filter((i) => i.done).map((i) => i.key)).toEqual(["company"]);
  });

  it("the card disappears when every item is done", () => {
    expect(build(answers(), { sites: 2, people: 30, rosters: 1, punches: 12 })).toBeNull();
    expect(
      build(answers({ industry: "other", staffBand: "none", runsPayroll: false }), {
        clients: 1,
        contracts: 1,
        invoices: 1,
      }),
    ).toBeNull();
  });

  it("one item short keeps the card, pointing at the last one", () => {
    const list = build(answers(), { sites: 2, people: 30, posts: 1, rosters: 1, notInvited: 0 })!;
    expect(list.done).toBe(6);
    expect(list.next.key).toBe("clock_in");
  });
});

describe("the steps between first site and first clock-in (slice 13.1)", () => {
  const item = (key: ChecklistKey, facts: Partial<ChecklistFacts>, billing = true) =>
    buildChecklist({
      answers: answers(),
      modules: planSetup(answers(), []).modules,
      facts: { ...EMPTY_FACTS, ...facts },
      billing,
      canOpen: (href) => !/[?#]/.test(href),
    })!.items.find((i) => i.key === key)!;

  it("opens the exact unfinished part the loader found", () => {
    const needs = {
      kind: "contract" as const,
      detail: "Left on your contract: no headcount",
      href: `/app/clients/${CLIENT}/contracts/x?tab=headcount`,
    };
    // The role check is on the screen; the tab stays on the link.
    expect(item("needs", { needs })).toMatchObject({
      title: "Say who you need and what you charge",
      detail: needs.detail,
      href: needs.href,
      done: false,
    });
  });

  it("never talks about a contract or charges while billing is off", () => {
    const off = item("needs", {}, false);
    expect(off.title).toBe("Say who you need");
    expect(off.href).toBe("/app/settings/offices");
    expect(JSON.stringify(off)).not.toMatch(/contract|charge|client/i);
  });

  it("counts who isn't invited, and is done when nobody is left or clock-ins arrive", () => {
    expect(item("app", { people: 1, notInvited: 12 })).toMatchObject({
      title: "Get workers onto the app",
      detail: "12 people haven't been invited to the worker app, or their invite has run out.",
      href: "/app/people/invites",
      done: false,
    });
    expect(item("app", { people: 1, notInvited: 1 }).detail).toMatch(/^1 person hasn't/);
    expect(item("app", { people: 1, notInvited: 0 }).done).toBe(true);
    // Nobody to invite yet, or a count that wasn't read, never ticks it.
    expect(item("app", { people: 0, notInvited: 0 }).done).toBe(false);
    expect(item("app", { people: 1, notInvited: null }).done).toBe(false);
    expect(item("app", { people: 1, notInvited: null, punches: 1 }).done).toBe(true);
  });
});

describe("where each item opens", () => {
  it("links the real forms", () => {
    const list = build(answers())!;
    const href = Object.fromEntries(list.items.map((i) => [i.key, i.href]));
    expect(href).toMatchObject({
      company: "/app/settings/company",
      site: "/app/clients/new",
      people: "/app/people/import",
      roster: "/app/roster",
      clock_in: "/app/attendance",
    });
    expect(list.items.find((i) => i.key === "people")?.alt).toEqual({
      label: "Add one person",
      href: "/app/people/new",
    });
  });

  it("opens the client's own site and contract forms once a client exists", () => {
    const list = build(answers({ industry: "other", staffBand: "1_10", runsPayroll: true }), {
      clients: 1,
      firstClientId: CLIENT,
    })!;
    expect(list.items.find((i) => i.key === "site")?.href).toBe(`/app/clients/${CLIENT}/sites/new`);
    const services = build(answers({ industry: "other", staffBand: "none", runsPayroll: false }), {
      clients: 1,
      firstClientId: CLIENT,
    })!;
    expect(services.items.find((i) => i.key === "contract")?.href).toBe(
      `/app/clients/${CLIENT}/contracts/new`,
    );
    expect(services.items.find((i) => i.key === "invoice")?.href).toBe("/app/invoices");
  });

  it("drops a second way in the role can't open", () => {
    const list = build(answers(), {}, (href) => href !== "/app/people/new")!;
    expect(list.items.find((i) => i.key === "people")?.alt).toBeUndefined();
  });
});

describe("what counts as a site", () => {
  const site = (over: Partial<Parameters<typeof isRealSite>[0]> = {}) => ({
    kind: "client",
    name: "Apapa Warehouse 3",
    address: null,
    geofence_set_at: null,
    ...over,
  });

  it("a client's site counts", () => {
    expect(isRealSite(site())).toBe(true);
  });

  it("the hidden No fixed site never counts", () => {
    expect(isRealSite(site({ name: "No fixed site" }))).toBe(false);
  });

  it("the Head office made with the company counts only once it has an address and a pin", () => {
    const head = { kind: "office", name: "Head office" };
    expect(isRealSite(site(head))).toBe(false);
    expect(isRealSite(site({ ...head, address: "12 Admiralty Way" }))).toBe(false);
    expect(
      isRealSite(site({ ...head, address: "12 Admiralty Way", geofence_set_at: "2026-12-22" })),
    ).toBe(true);
  });

  it("another office counts", () => {
    expect(isRealSite(site({ kind: "office", name: "Abuja branch" }))).toBe(true);
  });
});
