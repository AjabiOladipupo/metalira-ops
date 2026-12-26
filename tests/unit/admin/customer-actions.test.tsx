import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { accessFromRole, canSeeArea, type AppArea } from "@/lib/access";
import {
  companyAreasOff,
  companyLabelName,
  CUSTOM_LABEL_PATTERN,
  defaultProvisionModules,
  PLATFORM_MODULE_IDS,
  PROVISION_MODULE_IDS,
  provisionModulesProblem,
} from "@/lib/admin/modules";
import { ADMIN_ACTION_LABELS, ADMIN_ROLES, adminCan } from "@/lib/admin/roles";
import { companyActionMessage, ADMIN_SOMETHING_WRONG } from "@/lib/admin/refusals";
import { STAFF_PART_IDS } from "@/lib/staff-parts";
import { ACCOUNT_CLOSED } from "@/lib/auth/account-closed";
import {
  percentToBps,
  provisionSchema,
  setDiscountSchema,
  setPlanSchema,
} from "@/server/admin/schemas";
import { renderEmail } from "@/server/email/render";
import {
  CompanyHoldEmail,
  companyHoldSubject,
  type CompanyHoldKind,
} from "@/server/email/templates/company-hold";

/**
 * Slice AP.3, the pure parts of the admin portal's company actions: capabilities, module switches
 * folded into a member's areas, the discount as basis points, the forms' rules, the log labels and
 * the owners' notice. The database side is tests/rls/admin-customer-actions.test.ts.
 */

const MIGRATION = readFileSync(
  join(process.cwd(), "supabase", "migrations", "20261213120000_admin_customer_actions.sql"),
  "utf8",
);

const ORG = "6f1c1c1e-4f2a-4d55-9d8e-0b9f2b1c0a11";

describe("capabilities", () => {
  it("modules and provisioning are owner admins' only", () => {
    for (const r of ADMIN_ROLES) {
      expect(adminCan(r, "modules"), r).toBe(r === "owner");
      expect(adminCan(r, "provision"), r).toBe(r === "owner");
    }
  });

  it("the database's role table names the same two capabilities", () => {
    expect(MIGRATION).toContain("when 'modules' then p_role = 'owner'");
    expect(MIGRATION).toContain("when 'provision' then p_role = 'owner'");
  });

  it("labels every action the migration logs", () => {
    const logged = new Set(
      [...MIGRATION.matchAll(/'((?:company|company_request|payment)\.[a-z_]+)'/g)].map(
        (m) => m[1]!,
      ),
    );
    // Built with || in SQL (AP.1's cancel): 'company_request.' || outcome.
    logged.add("company_request.withdrawn");
    logged.add("company_request.declined");
    logged.delete("company_request.");
    // The company's own audit actions in the restated owner functions, not the platform log's.
    for (const own of [
      "company.modules_changed",
      "company.business_type_set",
      "company.lira_changed",
    ])
      logged.delete(own);
    expect(logged.size).toBeGreaterThan(10);
    for (const action of logged) expect(ADMIN_ACTION_LABELS, action).toHaveProperty(action);
  });
});

describe("company switches hide their area for every member", () => {
  it("reads the four switches; anything not read is on", () => {
    expect(companyAreasOff(null)).toEqual([]);
    expect(companyAreasOff({ costs_enabled: false, stores_enabled: true })).toEqual(["costs"]);
    expect(
      companyAreasOff({
        projects_enabled: false,
        revenue_enabled: false,
        costs_enabled: false,
        stores_enabled: false,
      }),
    ).toEqual(["projects", "revenue", "costs", "stores"]);
  });

  it("a built-in role sees every area but the switched-off ones", () => {
    const owner = accessFromRole("owner", undefined, ["costs"]);
    expect(canSeeArea(owner, "costs")).toBe(false);
    expect(canSeeArea(owner, "payroll")).toBe(true);
    expect(accessFromRole("owner").areas).toBeNull();
  });

  it("a custom role sees its own areas less the switched-off ones", () => {
    const custom = accessFromRole(
      "custom",
      {
        role: { id: ORG, name: "Stores clerk" },
        packs: ["ops_manager"],
        areas: ["stores", "costs"] satisfies AppArea[],
        liraEnabled: true,
      },
      ["stores"],
    );
    expect(canSeeArea(custom, "stores")).toBe(false);
    expect(canSeeArea(custom, "costs")).toBe(true);
    expect(canSeeArea(custom, "payroll")).toBe(false);
  });
});

describe("forms", () => {
  it("a discount is read as text into whole basis points, never a float", () => {
    expect(percentToBps("12.5")).toBe(1250);
    expect(percentToBps("12.05")).toBe(1205);
    expect(percentToBps("0")).toBe(0);
    expect(percentToBps("100")).toBe(10_000);
    expect(percentToBps("100.01")).toBeNull();
    expect(percentToBps("12.345")).toBeNull();
    expect(percentToBps("-1")).toBeNull();
    expect(percentToBps("1e2")).toBeNull();
    const parsed = setDiscountSchema.parse({
      organisationId: ORG,
      percent: "7.5",
      reason: "Pilot",
    });
    expect(parsed.percent).toBe(750);
  });

  it("a plan: monthly billing has no committed workers", () => {
    const base = { organisationId: ORG, plan: "workforce", reason: "Asked by phone" };
    expect(
      setPlanSchema.safeParse({ ...base, cycle: "monthly", committedWorkers: "" }).success,
    ).toBe(true);
    expect(
      setPlanSchema.safeParse({ ...base, cycle: "monthly", committedWorkers: "5" }).success,
    ).toBe(false);
    expect(
      setPlanSchema.safeParse({ ...base, cycle: "annual", committedWorkers: "25" }).data
        ?.committedWorkers,
    ).toBe(25);
  });

  it("a new company: Shifts and Payroll need People; a plan and its billing go together", () => {
    const base = {
      name: "Acme Guards",
      businessType: "workforce",
      ownerName: "Ada Obi",
      ownerEmail: "ADA@Example.test",
      trialDays: "30",
      plan: "",
      cycle: "",
      committedWorkers: "",
      modules: defaultProvisionModules("workforce"),
      test: false,
    };
    const ok = provisionSchema.parse(base);
    expect(ok.ownerEmail).toBe("ada@example.test");
    expect(ok.plan).toBeNull();
    expect(provisionSchema.safeParse({ ...base, modules: ["payroll"] }).success).toBe(false);
    expect(provisionSchema.safeParse({ ...base, plan: "complete" }).success).toBe(false);
    expect(provisionSchema.safeParse({ ...base, modules: ["lira"] }).success).toBe(false);
    expect(provisionSchema.safeParse({ ...base, trialDays: "91" }).success).toBe(false);
    expect(provisionModulesProblem(["people", "shifts"])).toBeNull();
    expect(defaultProvisionModules("services")).not.toContain("payroll");
  });

  it("custom labels are short plain text", () => {
    expect(CUSTOM_LABEL_PATTERN.test("Lagos group")).toBe(true);
    expect(CUSTOM_LABEL_PATTERN.test("<b>")).toBe(false);
    expect(CUSTOM_LABEL_PATTERN.test("x".repeat(41))).toBe(false);
    expect(companyLabelName("at_risk")).toBe("At risk");
    expect(companyLabelName("custom", "Lagos group")).toBe("Lagos group");
  });

  it("the module list matches the database's", () => {
    // Slice 12.0 added Clients and billing to the list the database locks and switches.
    const sections = readFileSync(
      "supabase/migrations/20261227100000_company_sections.sql",
      "utf8",
    );
    expect(sections).toContain(
      "p_module not in ('shifts', 'people', 'payroll', 'lira', 'billing', 'projects', 'revenue', 'costs', 'stores')",
    );
    expect([...PLATFORM_MODULE_IDS]).toEqual([
      "shifts",
      "people",
      "payroll",
      "lira",
      "billing",
      "projects",
      "revenue",
      "costs",
      "stores",
      ...STAFF_PART_IDS,
    ]);
    // Slice 2.1 adds the staff file's four parts, in the database's own order.
    const staffFile = readFileSync(
      "supabase/migrations/20270112100000_staff_documents.sql",
      "utf8",
    );
    expect(staffFile).toContain(`select array['documents', 'letters', 'checklists', 'equipment']`);
    // Slice 5.2 adds Training to that list.
    expect(readFileSync("supabase/migrations/20270118100000_training.sql", "utf8")).toContain(
      `'equipment', 'training']`,
    );
    expect(STAFF_PART_IDS).toContain("training");
    // Slice 5.5 adds Surveys after Training.
    expect(readFileSync("supabase/migrations/20270118110000_surveys.sql", "utf8")).toContain(
      "$l$'training', 'surveys']$l$",
    );
    // Slice 5.3a adds the headcount plan to that list.
    expect(readFileSync("supabase/migrations/20270118120000_headcount_plan.sql", "utf8")).toContain(
      `'headcount', 'documents', `,
    );
    expect(STAFF_PART_IDS).toContain("headcount");
    // Slice 5.1a adds Goals.
    expect(readFileSync("supabase/migrations/20270118130000_goals.sql", "utf8")).toContain(
      `$l$', 'goals']$l$`,
    );
    expect(STAFF_PART_IDS).toContain("goals");
    // Slice 5.4a adds Hiring.
    expect(readFileSync("supabase/migrations/20270118140000_hiring.sql", "utf8")).toContain(
      "add_part_to_check",
    );
    expect(STAFF_PART_IDS).toContain("hiring");
    // Slice 5.1b adds Review rounds.
    expect(readFileSync("supabase/migrations/20270118150000_reviews.sql", "utf8")).toContain(
      `$l$', 'reviews']$l$`,
    );
    expect(STAFF_PART_IDS).toContain("reviews");
    expect(staffFile).toContain("or p_module = any (private.staff_parts()))");
    // The company turns those on itself, so a new company never starts with them.
    expect(PROVISION_MODULE_IDS.filter((m) => (STAFF_PART_IDS as string[]).includes(m))).toEqual(
      [],
    );
  });
});

describe("refusals", () => {
  it("shows 9.4's own sentences for its plan checks, never a raw error otherwise", () => {
    expect(
      companyActionMessage({ code: "MLSU4", message: "The Services plan has no workers." }),
    ).toBe("The Services plan has no workers.");
    expect(
      companyActionMessage({
        code: "MLSY4",
        message: "Undo the cancel before you choose a plan.",
      }),
    ).toBe("Undo the cancel before you choose a plan.");
    expect(companyActionMessage({ code: "XX000", message: "boom" })).toBe(ADMIN_SOMETHING_WRONG);
    expect(companyActionMessage({ code: "MLPAN" })).toContain("suspended or banned");
    expect(companyActionMessage(null)).toBe(ADMIN_SOMETHING_WRONG);
  });

  it("the account-closed line names no reason and no admin", () => {
    expect(ACCOUNT_CLOSED).toContain("closed by Metalira");
  });
});

describe("the owners' notice", () => {
  it("each kind says what happened, never why or who", async () => {
    for (const kind of [
      "suspended",
      "banned",
      "suspension_lifted",
      "ban_lifted",
    ] as CompanyHoldKind[]) {
      const { html, text } = await renderEmail(
        CompanyHoldEmail({
          kind,
          organisationName: "Acme Guards",
          appUrl: "https://app.example.test",
        }),
      );
      expect(html).toContain("Acme Guards");
      expect(text).not.toMatch(/reason:|fraud/i);
      expect(companyHoldSubject(kind, "Acme Guards")).toContain("Acme Guards");
    }
    expect(companyHoldSubject("banned", null)).toMatch(/^Your company/);
  });
});
