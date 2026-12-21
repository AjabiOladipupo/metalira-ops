import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Slice 11.8 (review M1): the company read must not depend on the `app_mode` column. If the app
 * deploys before the migration reaches production, a select naming the column fails for every
 * page. The mode is read in its own select and falls back to Full.
 */

const ROW = {
  id: "f0000000-0000-4000-8000-000000000118",
  name: "Coastline Security",
  business_type: "workforce",
  shifts_enabled: true,
  people_enabled: true,
  payroll_enabled: true,
  lira_enabled: false,
  modules_locked: [],
};

let appModeResult: () => Promise<{ data: unknown; error: unknown }>;
let selects: string[];

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    from: () => ({
      select: (columns: string) => {
        selects.push(columns);
        return {
          eq: () => ({
            maybeSingle: async () => {
              if (columns === "app_mode") return appModeResult();
              if (columns.includes("app_mode")) {
                return {
                  data: null,
                  error: { code: "42703", message: "column organisations.app_mode does not exist" },
                };
              }
              return { data: ROW, error: null };
            },
          }),
        };
      },
    }),
  }),
}));

vi.mock("@/server/identity/session", () => ({ getPageSession: async () => null }));

import { getCompany } from "@/server/identity/company-data";

describe("getCompany and the app_mode column", () => {
  beforeEach(() => {
    selects = [];
  });

  it("never names app_mode in the company select", async () => {
    appModeResult = async () => ({ data: { app_mode: "simple" }, error: null });
    await getCompany("a0000000-0000-4000-8000-000000000001");
    const company = selects.filter((c) => c !== "app_mode");
    expect(company).toHaveLength(1);
    expect(company[0]).not.toContain("app_mode");
  });

  it("returns the mode when it can be read", async () => {
    appModeResult = async () => ({ data: { app_mode: "simple" }, error: null });
    const company = await getCompany("a0000000-0000-4000-8000-000000000002");
    expect(company?.appMode).toBe("simple");
  });

  it("still loads the company, as Full, when the app_mode read fails", async () => {
    appModeResult = async () => ({
      data: null,
      error: { code: "42703", message: "column organisations.app_mode does not exist" },
    });
    const company = await getCompany("a0000000-0000-4000-8000-000000000003");
    expect(company?.name).toBe("Coastline Security");
    expect(company?.appMode).toBe("full");
  });

  it("reads an unknown stored value as Full", async () => {
    appModeResult = async () => ({ data: { app_mode: "lite" }, error: null });
    const company = await getCompany("a0000000-0000-4000-8000-000000000004");
    expect(company?.appMode).toBe("full");
  });
});
