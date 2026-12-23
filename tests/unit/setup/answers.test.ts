// Slice 11.5: what the four first-day answers change. The database's `setup_answers_plan` is the
// twin of planSetup (tests/rls/setup-checklist.test.ts compares every combination).
import { describe, expect, it } from "vitest";

import { INDUSTRIES } from "@/lib/company";
import { modulesProblem } from "@/lib/modules";
import {
  CLIENT_ANSWERS,
  SETUP_INDUSTRIES,
  STAFF_BANDS,
  clientFacts,
  companyIndustryFor,
  currentSetupIndustry,
  describeSetupPlan,
  industryAnswerFor,
  invoicesFromMetalira,
  planSetup,
  staffBandFor,
  wantedButLocked,
  type SetupIndustry,
  type StaffBand,
} from "@/lib/setup/answers";

const industries = SETUP_INDUSTRIES.map((i) => i.id);
const bands = STAFF_BANDS.map((b) => b.id);

describe("planSetup", () => {
  it("a security company with staff that runs payroll gets all three parts", () => {
    expect(planSetup({ industry: "security", staffBand: "51_200", runsPayroll: true })).toEqual({
      businessType: "workforce",
      modules: { shifts: true, people: true, payroll: true },
      sections: { billing: true, projects: true },
    });
  });

  it("staff without payroll switches on People and Shifts but not Payroll", () => {
    expect(planSetup({ industry: "cleaning", staffBand: "11_50", runsPayroll: false })).toEqual({
      businessType: "workforce",
      modules: { shifts: true, people: true, payroll: false },
      sections: { billing: true, projects: true },
    });
  });

  it("'Just me' and no payroll in 'Other' is a services business with everything off", () => {
    expect(planSetup({ industry: "other", staffBand: "none", runsPayroll: false })).toEqual({
      businessType: "services",
      modules: { shifts: false, people: false, payroll: false },
      sections: { billing: true, projects: true },
    });
  });

  it("running payroll with no staff still switches People on (payroll needs People) but not Shifts", () => {
    expect(planSetup({ industry: "other", staffBand: "none", runsPayroll: true })).toEqual({
      businessType: "workforce",
      modules: { shifts: false, people: true, payroll: true },
      sections: { billing: true, projects: true },
    });
  });

  it("security, cleaning and facility management are workforce businesses even with no staff yet", () => {
    for (const industry of ["security", "cleaning", "facility"] as const) {
      const plan = planSetup({ industry, staffBand: "none", runsPayroll: false });
      expect(plan.businessType).toBe("workforce");
      expect(plan.modules).toEqual({ shifts: false, people: false, payroll: false });
    }
  });

  it("a charity, a shop and a factory are workforce businesses; an office with no staff is a services one", () => {
    for (const industry of ["charity", "retail", "factory"] as const) {
      expect(planSetup({ industry, staffBand: "none", runsPayroll: false }).businessType).toBe(
        "workforce",
      );
    }
    const office = { industry: "office", runsPayroll: false } as const;
    expect(planSetup({ ...office, staffBand: "none" }).businessType).toBe("services");
    expect(planSetup({ ...office, staffBand: "11_50" }).businessType).toBe("workforce");
  });

  it("works for no other organisation: billing and Projects off for every kind, nothing else changed", () => {
    for (const industry of industries) {
      for (const staffBand of bands) {
        for (const runsPayroll of [true, false]) {
          const a = { industry, staffBand, runsPayroll };
          const yes = planSetup({ ...a, hasClients: true });
          expect(planSetup(a)).toEqual(yes);
          expect(planSetup({ ...a, hasClients: null })).toEqual(yes);
          expect(yes.sections).toEqual({ billing: true, projects: true });
          expect(planSetup({ ...a, hasClients: false })).toEqual({
            ...yes,
            sections: { billing: false, projects: false },
          });
        }
      }
    }
  });

  it("every combination is a set of switches the database accepts", () => {
    for (const industry of industries) {
      for (const staffBand of bands) {
        for (const runsPayroll of [true, false]) {
          const { modules } = planSetup({ industry, staffBand, runsPayroll });
          expect(modulesProblem(modules), `${industry} ${staffBand} ${runsPayroll}`).toBeNull();
        }
      }
    }
  });

  it("the number of staff and payroll each change the switches", () => {
    const base = { industry: "security" as SetupIndustry };
    const withStaff = planSetup({ ...base, staffBand: "1_10", runsPayroll: false }).modules;
    const alone = planSetup({ ...base, staffBand: "none", runsPayroll: false }).modules;
    const payroll = planSetup({ ...base, staffBand: "1_10", runsPayroll: true }).modules;
    expect(withStaff).not.toEqual(alone);
    expect(payroll).not.toEqual(withStaff);
  });

  describe("a module Metalira support removed stays off", () => {
    const answers = { industry: "security", staffBand: "11_50", runsPayroll: true } as const;

    it("payroll", () => {
      expect(planSetup(answers, ["payroll"]).modules).toEqual({
        shifts: true,
        people: true,
        payroll: false,
      });
    });

    it("shifts", () => {
      expect(planSetup(answers, ["shifts"]).modules).toEqual({
        shifts: false,
        people: true,
        payroll: true,
      });
    });

    it("people takes shifts and payroll with it", () => {
      const plan = planSetup(answers, ["people"]);
      expect(plan.modules).toEqual({ shifts: false, people: false, payroll: false });
      expect(plan.businessType).toBe("workforce");
      expect(modulesProblem(plan.modules)).toBeNull();
    });

    it("every locked combination is accepted by the database's rules", () => {
      const locks = [
        ["people"],
        ["shifts"],
        ["payroll"],
        ["shifts", "payroll"],
        ["people", "shifts"],
      ];
      for (const locked of locks) {
        for (const staffBand of bands) {
          for (const runsPayroll of [true, false]) {
            const { modules } = planSetup({ industry: "other", staffBand, runsPayroll }, locked);
            expect(modulesProblem(modules)).toBeNull();
            for (const id of locked) expect(modules[id as keyof typeof modules]).toBe(false);
          }
        }
      }
    });
  });
});

describe("the company's industry", () => {
  it("each kind has its own value, bar two pairs, and Other keeps what the list has no answer for", () => {
    expect(companyIndustryFor("security", null)).toBe("security_facility");
    expect(companyIndustryFor("facility", "logistics")).toBe("security_facility");
    expect(companyIndustryFor("cleaning", "staffing")).toBe("cleaning");
    expect(companyIndustryFor("charity", null)).toBe("charity");
    expect(companyIndustryFor("retail", "cleaning")).toBe("retail");
    expect(companyIndustryFor("factory", null)).toBe("factory");
    expect(companyIndustryFor("office", null)).toBe("professional_services");
    expect(companyIndustryFor("office", "digital_services")).toBe("digital_services");
    expect(companyIndustryFor("other", "logistics")).toBe("logistics");
    expect(companyIndustryFor("other", "cleaning")).toBe("other");
    expect(companyIndustryFor("other", null)).toBe("other");
  });

  it("is always one Settings, App and features offers", () => {
    const ids = INDUSTRIES.map((i) => i.id as string);
    for (const industry of industries) {
      for (const current of [null, ...ids]) {
        expect(ids).toContain(companyIndustryFor(industry, current));
      }
    }
  });

  it("pre-fills the closest answer for a company part way through the old wizard", () => {
    expect(industryAnswerFor(null)).toBeNull();
    expect(industryAnswerFor("security_facility")).toBe("security");
    expect(industryAnswerFor("cleaning")).toBe("cleaning");
    expect(industryAnswerFor("professional_services")).toBe("office");
    expect(industryAnswerFor("retail")).toBe("retail");
    expect(industryAnswerFor("logistics")).toBe("other");
  });

  it("follows Settings when the kind is changed after the first day, and only then", () => {
    for (const industry of industries) {
      expect(currentSetupIndustry(industry, companyIndustryFor(industry, null))).toBe(industry);
      expect(currentSetupIndustry(industry, null)).toBe(industry);
      expect(currentSetupIndustry(industry, undefined)).toBe(industry);
    }
    expect(currentSetupIndustry("other", "logistics")).toBe("other");
    expect(currentSetupIndustry("other", "digital_services")).toBe("other");
    expect(currentSetupIndustry("security", "retail")).toBe("retail");
    expect(currentSetupIndustry("retail", "security_facility")).toBe("security");
  });
});

describe("the question about other organisations", () => {
  it("is three answers, stored as two", () => {
    expect(CLIENT_ANSWERS.map((a) => [a.id, clientFacts(a.id)])).toEqual([
      ["invoice", { hasClients: true, sendsInvoices: true }],
      ["sites", { hasClients: true, sendsInvoices: false }],
      ["no", { hasClients: false, sendsInvoices: false }],
    ]);
  });

  it("counts a later switch-on of billing as a changed answer", () => {
    const no = { hasClients: false, sendsInvoices: false };
    expect(invoicesFromMetalira(no, false)).toBe(false);
    expect(invoicesFromMetalira(no, true)).toBe(true);
    expect(invoicesFromMetalira(clientFacts("sites"), true)).toBe(false);
    expect(invoicesFromMetalira(clientFacts("invoice"), true)).toBe(true);
    expect(invoicesFromMetalira(clientFacts("invoice"), false)).toBe(false);
    // Answered before the question existed.
    expect(invoicesFromMetalira({ sendsInvoices: false }, true)).toBe(false);
  });
});

describe("what the first-day screen says", () => {
  it("offers eight kinds, and none of them a school, clinic or hospital", () => {
    expect(SETUP_INDUSTRIES.map((i) => i.label)).toEqual([
      "Charity or NGO",
      "Shop or retail",
      "Factory",
      "Office or professional",
      "Security",
      "Cleaning",
      "Facility management",
      "Other",
    ]);
    expect(JSON.stringify([SETUP_INDUSTRIES, INDUSTRIES])).not.toMatch(
      /school|clinic|hospital|university|college/i,
    );
  });

  it("never says client, whatever is answered", () => {
    const text = [JSON.stringify([SETUP_INDUSTRIES, STAFF_BANDS, CLIENT_ANSWERS])];
    for (const industry of industries) {
      for (const hasClients of [true, false]) {
        text.push(
          describeSetupPlan(
            planSetup({ industry, staffBand: "11_50", runsPayroll: true, hasClients }),
          ),
        );
      }
    }
    expect(text.join(" ")).not.toMatch(/\bclients?\b/i);
  });

  it("says how to turn billing and Projects back on, and leaves out what support locked", () => {
    const answers = {
      industry: "retail",
      staffBand: "11_50",
      runsPayroll: true,
      hasClients: false,
    } as const;
    expect(describeSetupPlan(planSetup(answers))).toBe(
      "This turns on 3 parts: Shifts, People and Payroll. Billing and Projects are left off your menu. Turn them on any time in Settings, App and features, under Modules.",
    );
    expect(describeSetupPlan(planSetup(answers, ["billing"]), ["billing"])).toContain(
      "Projects is left off your menu. Turn it on any time",
    );
    expect(
      describeSetupPlan(planSetup(answers, ["billing", "projects"]), ["billing", "projects"]),
    ).not.toContain("Settings");
  });
});

describe("an answer never switches a part on (review L1)", () => {
  const base = { staffBand: "11_50", runsPayroll: true } as const;

  it("keeps off what is off already, for every kind and answer", () => {
    for (const industry of industries) {
      for (const hasClients of [true, false, null]) {
        for (const billing of [true, false]) {
          for (const projects of [true, false]) {
            const wants = hasClients ?? true;
            expect(
              planSetup({ ...base, industry, hasClients }, [], { billing, projects }).sections,
            ).toEqual({ billing: billing && wants, projects: projects && wants });
          }
        }
      }
    }
  });

  it("says a part already off stays off, and where to turn it on", () => {
    const yes = { ...base, industry: "security", hasClients: true } as const;
    expect(describeSetupPlan(planSetup(yes, [], { billing: true, projects: false }))).toContain(
      "Projects is left off your menu. Turn it on any time in Settings, App and features, under Modules.",
    );
  });

  it("names a wanted part Metalira support locked, and only a wanted one (review L4)", () => {
    const say = (a: Parameters<typeof planSetup>[0], locked: string[]) =>
      describeSetupPlan(planSetup(a, locked), locked, wantedButLocked(a, locked));
    const yes = { ...base, industry: "security", hasClients: true } as const;
    expect(say(yes, ["billing"])).toContain(
      "Metalira support has turned Billing off for your company.",
    );
    expect(say(yes, ["billing", "payroll"])).toContain(
      "Metalira support has turned Payroll and Billing off for your company.",
    );
    expect(say({ ...yes, hasClients: false }, ["billing"])).not.toContain("Metalira support");
    expect(say(yes, [])).not.toContain("Metalira support");
  });
});

describe("the staff bands", () => {
  it("pre-fills the smallest band that holds an expected headcount", () => {
    const cases: [number | null, StaffBand | null][] = [
      [null, null],
      [0, "none"],
      [1, "1_10"],
      [10, "1_10"],
      [11, "11_50"],
      [50, "11_50"],
      [51, "51_200"],
      [200, "51_200"],
      [201, "over_200"],
      [162, "51_200"],
    ];
    for (const [count, band] of cases) expect(staffBandFor(count)).toBe(band);
  });
});

describe("describeSetupPlan", () => {
  it("says what is switched on, numbers first", () => {
    expect(
      describeSetupPlan(planSetup({ industry: "security", staffBand: "11_50", runsPayroll: true })),
    ).toBe(
      "This turns on 3 parts: Shifts, People and Payroll. Your company is set up as a workforce business.",
    );
    expect(
      describeSetupPlan(
        planSetup({ industry: "security", staffBand: "11_50", runsPayroll: false }),
      ),
    ).toBe(
      "This turns on 2 parts: Shifts and People. Your company is set up as a workforce business.",
    );
    expect(
      describeSetupPlan(planSetup({ industry: "other", staffBand: "none", runsPayroll: true })),
    ).toBe(
      "This turns on 2 parts: People and Payroll. Your company is set up as a workforce business.",
    );
  });

  it("names the business type, so a company moved from services to workforce sees it", () => {
    expect(
      describeSetupPlan(planSetup({ industry: "security", staffBand: "none", runsPayroll: false })),
    ).toBe(
      "This keeps People, Shifts and Payroll off. You can turn them on later. Your company is set up as a workforce business.",
    );
  });

  it("says when everything stays off", () => {
    expect(
      describeSetupPlan(planSetup({ industry: "other", staffBand: "none", runsPayroll: false })),
    ).toBe(
      "This keeps People, Shifts and Payroll off. You can turn them on later. Your company is set up as a services business.",
    );
  });
});
