// Slice 11.5: what the four first-day answers change. The database's `setup_answers_plan` is the
// twin of planSetup (tests/rls/setup-checklist.test.ts compares every combination).
import { describe, expect, it } from "vitest";

import { modulesProblem } from "@/lib/modules";
import {
  SETUP_INDUSTRIES,
  STAFF_BANDS,
  companyIndustryFor,
  describeSetupPlan,
  industryAnswerFor,
  planSetup,
  staffBandFor,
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
    });
  });

  it("staff without payroll switches on People and Shifts but not Payroll", () => {
    expect(planSetup({ industry: "cleaning", staffBand: "11_50", runsPayroll: false })).toEqual({
      businessType: "workforce",
      modules: { shifts: true, people: true, payroll: false },
    });
  });

  it("'Just me' and no payroll in 'Other' is a services business with everything off", () => {
    expect(planSetup({ industry: "other", staffBand: "none", runsPayroll: false })).toEqual({
      businessType: "services",
      modules: { shifts: false, people: false, payroll: false },
    });
  });

  it("running payroll with no staff still switches People on (payroll needs People) but not Shifts", () => {
    expect(planSetup({ industry: "other", staffBand: "none", runsPayroll: true })).toEqual({
      businessType: "workforce",
      modules: { shifts: false, people: true, payroll: true },
    });
  });

  it("security, cleaning and facility management are workforce businesses even with no staff yet", () => {
    for (const industry of ["security", "cleaning", "facility"] as const) {
      const plan = planSetup({ industry, staffBand: "none", runsPayroll: false });
      expect(plan.businessType).toBe("workforce");
      expect(plan.modules).toEqual({ shifts: false, people: false, payroll: false });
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
  it("security and facility management are one value, cleaning its own, Other keeps what was there", () => {
    expect(companyIndustryFor("security", null)).toBe("security_facility");
    expect(companyIndustryFor("facility", "logistics")).toBe("security_facility");
    expect(companyIndustryFor("cleaning", "staffing")).toBe("cleaning");
    expect(companyIndustryFor("other", "logistics")).toBe("logistics");
    expect(companyIndustryFor("other", null)).toBe("other");
  });

  it("pre-fills the closest answer for a company part way through the old wizard", () => {
    expect(industryAnswerFor(null)).toBeNull();
    expect(industryAnswerFor("security_facility")).toBe("security");
    expect(industryAnswerFor("cleaning")).toBe("cleaning");
    expect(industryAnswerFor("logistics")).toBe("other");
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
