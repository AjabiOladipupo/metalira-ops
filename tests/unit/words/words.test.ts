/** Slice 12.5: the words helper, the menu, the checklist, the phone app and Lira's line. */
import { describe, expect, it } from "vitest";

import { workerMessages, workerMessagesIn } from "@/lib/messages/worker";
import { ALL_MODULES_ON } from "@/lib/modules";
import {
  BANK_STATEMENTS_NAV_ITEM,
  NAV,
  REPORTS_NAV_ITEM,
  SALARY_PAYMENTS_NAV_ITEM,
  homeCopy,
  myNavItems,
  navForRole,
  navInWords,
  navText,
  menuEntries,
} from "@/lib/nav";
import { EMPTY_FACTS, buildChecklist, type ChecklistInput } from "@/lib/setup/checklist";
import {
  DEFAULT_WORDS,
  FORMS,
  KEPT_PHRASES,
  PEOPLE_WORDS,
  PLACE_WORDS,
  plainSay,
  sayWith,
  suggestedWords,
  type CompanyWords,
} from "@/lib/words";
import { liraInstructions, supervisorInstructions, workerInstructions } from "@/server/lira/prompt";

const SHOP: CompanyWords = { place: "outlet", people: "staff", clientSites: false };
const SECURITY: CompanyWords = { place: null, people: null, clientSites: true };
const shop = sayWith(SHOP);

describe("say", () => {
  it("puts the company's word in, with its article, number and capital", () => {
    expect(shop("Add your first {branch}")).toBe("Add your first outlet");
    expect(shop("{A branch} opens")).toBe("An outlet opens");
    expect(shop("No {sites} yet")).toBe("No outlets yet");
    expect(shop("{Workers} clock in here")).toBe("Staff clock in here");
    expect(shop("{A worker} clocks in")).toBe("A staff member clocks in");
    expect(shop("{an employee|adj} record")).toBe("a staff record");
    const plant = sayWith({ place: "facility", people: "employees", clientSites: false });
    expect(plant("{Offices}, {an office}, {a worker}")).toBe("Facilities, a facility, an employee");
    expect(sayWith({ ...SHOP, place: "office" })("{a site}")).toBe("an office");
  });

  it("keeps a client's site a site, and changes the company's own places", () => {
    const both = sayWith({ place: "plant", people: null, clientSites: true });
    expect(both("Choose {a site}")).toBe("Choose a site");
    expect(both("Your {offices}")).toBe("Your plants");
    expect(both("Issue to {a site or office}")).toBe("Issue to a site or plant");
    expect(shop("Issue to {a site or office}")).toBe("Issue to an outlet");
    expect(both("{Workers}")).toBe("Workers");
  });

  it("reads only its own text, never a value put into it", () => {
    expect(shop`${"{site}"} is {an office}`).toBe("{site} is an outlet");
    expect(shop`${3} {workers}`).toBe("3 staff");
  });

  it("leaves a word it doesn't know, and changes nothing with no word chosen", () => {
    expect(shop("{unknown} {worker}")).toBe("unknown staff member");
    for (const word of Object.keys(FORMS)) {
      expect(plainSay(`{${word}} {a ${word}} {an ${word}|adj}`)).toBe(
        `${word} a ${word} an ${word}`,
      );
      for (const clientSites of [true, false])
        expect(sayWith({ place: null, people: null, clientSites })(`{${word}}`)).toBe(word);
    }
  });

  it("has a form for every word and choice", () => {
    for (const word of Object.keys(FORMS))
      for (const place of PLACE_WORDS)
        for (const people of PEOPLE_WORDS) {
          const said = sayWith({ place, people, clientSites: false })(`{a ${word}}`);
          expect(said).toMatch(/^an? [a-z ]+$/);
          expect(/^an [aeiou]/.test(said) || /^a [^aeiou]/.test(said), said).toBe(true);
        }
  });

  it("offers words by kind of organisation, never to a company that works for clients", () => {
    expect(suggestedWords("retail")).toEqual({ place: "outlet", people: "staff" });
    expect(suggestedWords("factory")).toEqual({ place: "plant", people: "workers" });
    for (const kind of ["security", "cleaning", "facility_management", "other", null])
      expect(suggestedWords(kind)).toBeNull();
  });
});

describe("the menu and Home", () => {
  it("has a template for every sentence that holds one of the words", () => {
    const word = new RegExp(`\\b(${Object.keys(FORMS).join("|")})\\b`, "i");
    const kept = new RegExp(KEPT_PHRASES.join("|"), "gi");
    const items = [
      ...NAV.flatMap((g) => g.items),
      ...myNavItems(ALL_MODULES_ON),
      BANK_STATEMENTS_NAV_ITEM,
      SALARY_PAYMENTS_NAV_ITEM,
      REPORTS_NAV_ITEM,
    ];
    const texts = [
      ...NAV.map((g) => g.label ?? ""),
      ...items.flatMap((i) => [i.label, i.description, i.empty]),
    ];
    const mark = sayWith({ place: "outlet", people: "staff", clientSites: false });
    // "a client's sites" stays; everything else changes.
    const left = texts.filter(
      (t) => word.test(t.replace(kept, "")) && navText(t, mark) === t && !/client's sites/.test(t),
    );
    // "staff" is one of the words, so "Pay staff" reads the same with it: check with another.
    const workers = sayWith({ place: "outlet", people: "workers", clientSites: false });
    expect(left.filter((t) => navText(t, workers) === t)).toEqual([]);
  });

  it("is the same menu for a company with no words", () => {
    const groups = navForRole("owner");
    expect(navInWords(groups, sayWith(SECURITY))).toEqual(groups);
    expect(homeCopy(ALL_MODULES_ON, true, sayWith(SECURITY))).toEqual(homeCopy(ALL_MODULES_ON));
  });

  it("follows the people word in Pay staff, and the premises word on Home", () => {
    const say = sayWith({ place: "plant", people: "workers", clientSites: false });
    const labels = menuEntries(navInWords(navForRole("owner"), say)).map((e) => e.label);
    expect(labels).toContain("Pay workers");
    expect(homeCopy(ALL_MODULES_ON, false, say).empty).toContain("Add a plant and your people");
  });
});

describe("the setup checklist", () => {
  const input: ChecklistInput = {
    answers: {
      industry: "retail",
      staffBand: "1-20",
      hasClients: false,
      sendsInvoices: false,
      runsPayroll: true,
    } as unknown as ChecklistInput["answers"],
    modules: ALL_MODULES_ON,
    facts: EMPTY_FACTS,
    billing: false,
    canOpen: () => true,
  };

  it("says a shop's words, and offers to choose them only until it has", () => {
    const list = buildChecklist({ ...input, say: shop, ownWords: true })!;
    expect(list.items.map((i) => i.title)).toContain("Add your first outlet");
    expect(list.items.map((i) => i.title)).toContain("Get staff onto the app");
    expect(list.words).toBeNull();
    const before = buildChecklist({ ...input, ownWords: false })!;
    expect(before.items.map((i) => i.title)).toContain("Add your first branch");
    expect(before.words).toEqual({ href: "/app/settings/company#words" });
  });

  it("offers nothing to a company that works for clients, or a person who can't open Settings", () => {
    expect(buildChecklist({ ...input, billing: true, ownWords: false })!.words).toBeNull();
    expect(
      buildChecklist({
        ...input,
        ownWords: false,
        canOpen: (href) => !href.startsWith("/app/settings"),
      })?.words ?? null,
    ).toBeNull();
  });
});

describe("the phone app", () => {
  it("says the company's place, never in the offline screens", () => {
    const said = workerMessagesIn(shop);
    expect(said.clock.distance("40 m")).toBe("You are 40 m from the outlet");
    expect(said.clock.noteOutside("Rain at the {site}")).toBe(
      "Sent for review because you were outside the outlet. Reason: Rain at the {site}.",
    );
    expect(said.crew.sitePicker).toBe("Outlet");
    expect(said.incident.chooseSite).toBe(workerMessages.incident.chooseSite);
    expect(said.checkpoint.outsideNote).toBe(workerMessages.checkpoint.outsideNote);
  });
});

describe("Lira's instructions", () => {
  const base = { role: "owner" as const, companyName: "Coastline", today: "2026-12-01" };

  it("are unchanged for a company with no words", () => {
    expect(liraInstructions({ ...base, words: DEFAULT_WORDS })).toBe(liraInstructions(base));
    const crew = { companyName: "Coastline", today: "2026-12-01" };
    expect(supervisorInstructions({ ...crew, words: SECURITY })).toBe(supervisorInstructions(crew));
    expect(workerInstructions({ ...crew, words: SECURITY })).toBe(workerInstructions(crew));
  });

  it("give the company's words and keep the others understood", () => {
    for (const text of [
      liraInstructions({ ...base, words: SHOP }),
      supervisorInstructions({ ...base, words: SHOP }),
      workerInstructions({ ...base, words: SHOP }),
    ]) {
      expect(text).toContain("a place of its own an outlet (several: outlets)");
      expect(text).toContain("a person who works for it a staff member (several: staff)");
      expect(text).toContain("office, branch, outlet, shop, plant, facility and site");
      expect(text).not.toContain("still called a site");
    }
    expect(liraInstructions({ ...base, words: { ...SHOP, clientSites: true } })).toContain(
      "A client's site is still called a site.",
    );
  });
});
