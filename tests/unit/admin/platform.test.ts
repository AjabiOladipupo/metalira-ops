import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FEATURE_EFFECTS,
  FEATURE_LABELS,
  isPlatformFeature,
  PLATFORM_FEATURES,
} from "@/lib/admin/features";
import { JOB_LABELS, JOB_NAMES } from "@/lib/admin/jobs";
import { ADMIN_ACTION_LABELS, ADMIN_ROLES, adminCan } from "@/lib/admin/roles";
import {
  isMaintenancePath,
  MAINTENANCE_PATH,
  parseMaintenance,
  readMaintenance,
  resetMaintenanceCache,
} from "@/lib/maintenance";
import type { CustomerRow } from "@/server/admin/customers";
import {
  csvLineOf,
  CUSTOMER_CSV_HEADER,
  customerCsvFileName,
  customerCsvRow,
  customerCsvStart,
  exportFetchAllowed,
} from "@/server/admin/customers-csv";
import {
  announcementSchema,
  featureSchema,
  isoToLagosLocal,
  lagosLocalToIso,
  maintenanceSchema,
} from "@/server/admin/platform-schemas";
import { subscriptionRefusal, SUBSCRIPTION_REFUSAL_CODES } from "@/server/identity/mutate";
import { jobSummary } from "@/server/ops/cron-runs";
import { maintenanceTestScope } from "@/server/ops/maintenance";
import { fromInvoiceDbError } from "@/server/business/invoicing/invoices";

vi.mock("server-only", () => ({}));

/**
 * Slice AP.4, the admin portal's platform tools' pure parts: the role table's new capabilities,
 * the job list against vercel.json and every cron route, job summaries, the customer CSV (its
 * columns and its formula-injection guard), the maintenance switch's paths, cache and fail-open,
 * the forms' rules, and the customer's MLFK1 sentence.
 */

const MIGRATION = readFileSync(
  join(process.cwd(), "supabase", "migrations", "20261213130000_admin_platform.sql"),
  "utf8",
);

describe("capabilities", () => {
  it("announcements are owner and support admins'; switches and maintenance owner admins'", () => {
    for (const r of ADMIN_ROLES) {
      expect(adminCan(r, "announce"), r).toBe(r === "owner" || r === "support");
      expect(adminCan(r, "features"), r).toBe(r === "owner");
      expect(adminCan(r, "maintenance"), r).toBe(r === "owner");
    }
    expect(MIGRATION).toContain("when 'announce' then p_role in ('owner', 'support')");
    expect(MIGRATION).toContain("when 'features' then p_role = 'owner'");
    expect(MIGRATION).toContain("when 'maintenance' then p_role = 'owner'");
  });

  it("labels every action the migration logs", () => {
    const logged = new Set(
      [...MIGRATION.matchAll(/'((?:announcement|feature|maintenance|customers)\.[a-z_]+)'/g)].map(
        (m) => m[1]!,
      ),
    );
    expect(logged.size).toBe(8);
    for (const action of logged) expect(ADMIN_ACTION_LABELS, action).toHaveProperty(action);
  });
});

describe("daily jobs", () => {
  it("the list is vercel.json's crons, each labelled, and the migration's", () => {
    const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
      crons: { path: string }[];
    };
    const paths = vercel.crons.map((c) => c.path.replace("/api/cron/", "")).sort();
    expect([...JOB_NAMES].sort()).toEqual(paths);
    for (const j of JOB_NAMES) expect(JOB_LABELS[j]).toBeTruthy();
    expect(MIGRATION).toContain(
      JOB_NAMES.map((j) => `'${j}'`)
        .join(", ")
        .slice(0, 40),
    );
  });

  it("every cron route records its run under its own name, without changing its handler", () => {
    const dir = join(process.cwd(), "src", "app", "api", "cron");
    const routes = readdirSync(dir).sort();
    expect(routes).toEqual([...JOB_NAMES].sort());
    for (const name of routes) {
      const source = readFileSync(join(dir, name, "route.ts"), "utf8");
      expect(source, name).toContain(`export const GET = cronRoute("${name}", handle);`);
      expect(source, name).not.toContain("export async function GET");
    }
  });

  it("a summary keeps numbers and true/false only, one level flattened, at most 40", () => {
    expect(
      jobSummary({
        companies: 3,
        ok: true,
        note: "text never kept",
        list: [1, 2],
        emails: { sent: 4, failed: 0, to: "a@b" },
        "bad key": 1,
        nan: Number.NaN,
      }),
    ).toEqual({ companies: 3, ok: true, "emails.sent": 4, "emails.failed": 0 });
    expect(jobSummary(null)).toEqual({});
    expect(jobSummary([1])).toEqual({});
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(jobSummary(many))).toHaveLength(40);
  });
});

function row(over: Partial<CustomerRow> = {}): CustomerRow {
  return {
    id: "6f1c1c1e-4f2a-4d55-9d8e-0b9f2b1c0a11",
    name: "Harbour Guards Ltd",
    businessType: "workforce",
    planCode: "workforce",
    cycle: "monthly",
    status: "active",
    closing: false,
    trialEndsOn: "2026-11-30",
    periodEnd: "2026-12-31",
    createdAt: "2026-11-01T09:00:00Z",
    owners: 1,
    managers: 4,
    managersSignedIn30: 3,
    activeWorkers: 120,
    clockIns7: 600,
    lastActivityAt: "2026-12-12T08:00:00Z",
    isMine: false,
    health: { score: 82, band: "healthy", atRisk: false, reasons: [] } as never,
    labels: ["vip"],
    hold: null,
    ...over,
  };
}

describe("customer list CSV", () => {
  it("has the list's columns and nothing personal", () => {
    expect(CUSTOMER_CSV_HEADER).toHaveLength(customerCsvRow(row()).length);
    const header = CUSTOMER_CSV_HEADER.join(" ").toLowerCase();
    expect(header).not.toMatch(/email|phone|owner name|address/);
    expect(customerCsvRow(row())).toEqual([
      "Harbour Guards Ltd",
      expect.any(String),
      "Workforce",
      "monthly",
      expect.any(String),
      "2026-11-30",
      "2026-12-31",
      "2026-11-01",
      "1",
      "4",
      "3",
      "120",
      "600",
      "2026-12-12",
      "82",
      expect.any(String),
      "No",
      "",
      "VIP",
    ]);
    expect(customerCsvRow(row({ hold: "ban" }))[17]).toBe("Banned");
  });

  it("opens a formula-looking cell as text and quotes commas, quotes and line breaks", () => {
    for (const evil of ["=HYPERLINK(1)", "+1", "-1+2", "@SUM(A1)", "  =1+1", "\tx"]) {
      const line = csvLineOf([evil]);
      expect(line.replace(/^"/, "").startsWith("'"), evil).toBe(true);
    }
    expect(csvLineOf(["A, B", 'say "hi"', "two\nlines"])).toBe(
      '"A, B","say ""hi""","two\nlines"\r\n',
    );
    // A plain number stays a number; a negative one too.
    expect(csvLineOf(["120", "-5"])).toBe("120,-5\r\n");
    expect(csvLineOf(customerCsvRow(row({ name: "=cmd|' /C calc'!A0" })))).toMatch(/^"?'=cmd/);
  });

  it("is refused from another site (review L4)", () => {
    expect(exportFetchAllowed("same-origin")).toBe(true);
    expect(exportFetchAllowed("none")).toBe(true);
    expect(exportFetchAllowed(null)).toBe(true);
    for (const site of ["cross-site", "same-site"]) {
      expect(exportFetchAllowed(site), site).toBe(false);
    }
    const route = readFileSync(
      join(process.cwd(), "src", "app", "admin", "(portal)", "customers", "export", "route.ts"),
      "utf8",
    );
    expect(route).toContain('exportFetchAllowed(request.headers.get("sec-fetch-site"))');
    // The stream reads with the client made in the request's scope (no cookies() after return).
    expect(route).toContain("customerExportPages(filters, supabase)");
  });

  it("starts with a byte order mark and the header; is named by day", () => {
    expect(customerCsvStart().startsWith("﻿Company,Business type,")).toBe(true);
    expect(customerCsvFileName("2026-12-13")).toBe("metalira-customers-2026-12-13.csv");
  });
});

describe("feature off-switches", () => {
  it("the list is the migration's, never payroll or an export, each labelled", () => {
    // Slice 14.0 restated the function with 'chat' added: the latest definition is the one that counts.
    const latest = readFileSync("supabase/migrations/20270103100000_team_chat.sql", "utf8");
    const body = /function private\.platform_feature_names\(\)[\s\S]*?\$\$([\s\S]*?)\$\$/.exec(
      latest,
    )![1]!;
    // Slice 2.2b puts its own after it; tests/rls/admin-platform.test.ts compares with the database.
    expect([...[...body.matchAll(/'(\w+)'/g)].map((m) => m[1]), "job_offers"]).toEqual([
      ...PLATFORM_FEATURES,
    ]);
    for (const f of PLATFORM_FEATURES) {
      expect(FEATURE_LABELS[f]).toBeTruthy();
      expect(FEATURE_EFFECTS[f]).toBeTruthy();
    }
    expect(PLATFORM_FEATURES.some((f) => /payroll|final_pay|export/.test(f))).toBe(false);
    expect(isPlatformFeature("payroll")).toBe(false);
  });

  it("the customer sees the database's sentence (MLFK1)", () => {
    expect(SUBSCRIPTION_REFUSAL_CODES).toContain("MLFK1");
    const message = "Lira is paused by Metalira support. Contact Metalira support for more.";
    expect(subscriptionRefusal({ code: "MLFK1", message })).toBe(message);
    expect(subscriptionRefusal({ cause: { code: "MLFK1", message } })).toBe(message);
  });

  it("the form names its scope: a company needs its id, every company has none (review L5)", () => {
    const ORG = "6f1c1c1e-4f2a-4d55-9d8e-0b9f2b1c0a11";
    const base = { feature: "imports", paused: "true", reason: "Abuse" };
    expect(featureSchema.parse({ ...base, scope: "company", organisationId: ORG })).toMatchObject({
      scope: "company",
      organisationId: ORG,
      paused: true,
    });
    expect(featureSchema.parse({ ...base, scope: "all" })).toMatchObject({ scope: "all" });
    expect(featureSchema.parse({ ...base, scope: "all", organisationId: "" }).scope).toBe("all");
    // A company form without its id, every company with an id, or no scope: refused.
    expect(featureSchema.safeParse({ ...base, scope: "company" }).success).toBe(false);
    expect(featureSchema.safeParse({ ...base, scope: "company", organisationId: "" }).success).toBe(
      false,
    );
    expect(featureSchema.safeParse({ ...base, scope: "all", organisationId: ORG }).success).toBe(
      false,
    );
    expect(featureSchema.safeParse({ ...base, organisationId: ORG }).success).toBe(false);
    expect(featureSchema.safeParse({ ...base, scope: "all", feature: "payroll" }).success).toBe(
      false,
    );
  });

  it("MLFK1 reads as the database's sentence on invoices, credit notes and Lira (review L7)", () => {
    const message =
      "Emails to clients are paused by Metalira support. Contact Metalira support for more.";
    expect(() => fromInvoiceDbError({ code: "MLFK1", message })).toThrow(message);
    const sources = [
      "src/server/business/collections/credit-note-documents.tsx",
      "src/server/business/collections/receipts.ts",
      "src/server/lira/usage.ts",
      "src/server/supabase/lira-cards.ts",
    ];
    for (const f of sources) {
      expect(readFileSync(join(process.cwd(), f), "utf8"), f).toContain('"MLFK1"');
    }
    for (const f of ["src/server/lira/specs.ts", "src/server/lira/supervisor/specs.ts"]) {
      expect(readFileSync(join(process.cwd(), f), "utf8"), f).toContain(
        "message: begin.message ?? LIRA_COPY.off",
      );
    }
  });
});

describe("announcement and maintenance forms", () => {
  it("reads times in Lagos time", () => {
    expect(lagosLocalToIso("2026-12-20T09:30")).toBe("2026-12-20T08:30:00.000Z");
    expect(lagosLocalToIso("")).toBeNull();
    expect(lagosLocalToIso("20/12/2026")).toBe("invalid");
    expect(isoToLagosLocal("2026-12-20T08:30:00.000Z")).toBe("2026-12-20T09:30");
  });

  it("an announcement is plain text with no links", () => {
    const base = {
      title: "Planned update",
      body: "Exports pause tonight.\nBack by 23:00.",
      level: "info",
      audience: "all",
      companies: [],
      startsAt: "",
      endsAt: "2026-12-20T09:30",
    };
    expect(announcementSchema.safeParse(base).success).toBe(true);
    for (const body of ["See https://x.test", "<b>hi</b>", "[here](x)", "www.example.test"]) {
      expect(announcementSchema.safeParse({ ...base, body }).success, body).toBe(false);
    }
    expect(announcementSchema.safeParse({ ...base, audience: "companies" }).success).toBe(false);
    expect(announcementSchema.safeParse({ ...base, endsAt: "" }).success).toBe(false);
    expect(announcementSchema.safeParse({ ...base, title: "Line\nbreak" }).success).toBe(false);
  });

  it("maintenance on needs a message; off needs nothing", () => {
    expect(maintenanceSchema.safeParse({ active: "false" }).success).toBe(true);
    expect(maintenanceSchema.safeParse({ active: "true", message: "" }).success).toBe(false);
    expect(
      maintenanceSchema.safeParse({ active: "true", message: "Back soon.", endsAt: "" }).success,
    ).toBe(true);
  });
});

describe("maintenance switch", () => {
  afterEach(() => resetMaintenanceCache());

  it("covers the customer app, the worker app and sign-in, never the portal or the rest", () => {
    for (const p of [
      "/app",
      "/app/people",
      "/m",
      "/m/clock",
      "/sign-in",
      "/sign-up",
      "/join/x",
      "/onboard/x",
      "/set-password",
    ]) {
      expect(isMaintenancePath(p), p).toBe(true);
    }
    for (const p of [
      "/admin",
      "/admin/system",
      "/api/cron/billing",
      "/api/billing/provider/webhook",
      "/legal/dpa",
      "/",
      "/for/owners",
      MAINTENANCE_PATH,
      "/auth/callback",
    ]) {
      expect(isMaintenancePath(p), p).toBe(false);
    }
    expect(MAINTENANCE_PATH.startsWith("/m")).toBe(false);
  });

  it("the test scope needs the flag, CI and no Vercel (review L3)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
    expect(maintenanceTestScope(env({ METALIRA_MAINTENANCE_TEST: "1" }))).toBe(false);
    expect(maintenanceTestScope(env({ METALIRA_MAINTENANCE_TEST: "1", CI: "1" }))).toBe(false);
    expect(
      maintenanceTestScope(env({ METALIRA_MAINTENANCE_TEST: "1", CI: "true", VERCEL: "1" })),
    ).toBe(false);
    expect(maintenanceTestScope(env({ CI: "true" }))).toBe(false);
    expect(maintenanceTestScope(env({ METALIRA_MAINTENANCE_TEST: "1", CI: "true" }))).toBe(true);
    expect(maintenanceTestScope(env({ METALIRA_MAINTENANCE_TEST: "1", CI: "true" }))).toBe(true);
    // Logged once.
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("a Server Function's POST gets a plain 503 while the page is on (review L6)", () => {
    const proxy = readFileSync(join(process.cwd(), "src", "proxy.ts"), "utf8");
    expect(proxy).toContain('request.method !== "GET" && request.method !== "HEAD"');
    expect(proxy).toContain("status: 503");
  });

  it("reads the function's row; anything odd is off", () => {
    expect(parseMaintenance([{ active: true, message: "Back soon", ends_at: null }])).toEqual({
      active: true,
      message: "Back soon",
      endsAt: null,
    });
    expect(parseMaintenance([{ active: false }]).active).toBe(false);
    expect(parseMaintenance("x").active).toBe(false);
    expect(parseMaintenance([]).active).toBe(false);
  });

  it("is read at most every 30 seconds and fails open", async () => {
    const on = vi.fn(async () => [{ active: true, message: "Back soon", ends_at: null }]);
    expect((await readMaintenance(on, 1_000)).active).toBe(true);
    expect((await readMaintenance(on, 20_000)).active).toBe(true);
    expect(on).toHaveBeenCalledTimes(1);
    // No cache (the test build): read every time.
    expect((await readMaintenance(on, 20_001, 0)).active).toBe(true);
    expect(on).toHaveBeenCalledTimes(2);
    resetMaintenanceCache();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = vi.fn(async () => {
      throw new TypeError("network");
    });
    expect((await readMaintenance(broken, 1_000)).active).toBe(false);
    expect(error.mock.calls.flat().join(" ")).toBe("maintenance.read_failed: TypeError");
    error.mockRestore();
    resetMaintenanceCache();
    expect((await readMaintenance(null, 1_000)).active).toBe(false);
  });

  it("a slow read counts as off", async () => {
    vi.useFakeTimers();
    try {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const slow = vi.fn(() => new Promise<unknown>(() => {}));
      const read = readMaintenance(slow, 1_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await read).active).toBe(false);
      error.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a cached window that ended reads off without a new read", async () => {
    const on = vi.fn(async () => [
      { active: true, message: "Back soon", ends_at: "1970-01-01T00:00:10.000Z" },
    ]);
    expect((await readMaintenance(on, 1_000)).active).toBe(true);
    expect((await readMaintenance(on, 11_000)).active).toBe(false);
    expect(on).toHaveBeenCalledTimes(1);
  });
});
