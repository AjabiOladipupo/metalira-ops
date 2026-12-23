/**
 * Role parity owner and admin (docs/LIRA.md "What role parity owner and admin built"): the company
 * settings cards' prepare steps (only the named fields change, the rest kept as stored), their
 * refusals (what stays on the screen), their pins (Confirm refuses when the company moved), the
 * previews' wording (money effects shown), the two reads (no phone, email or custom role name)
 * and which owner capabilities stay screen-only. The card path itself is tested in cards.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OWNER_INVOICE_EMAIL, OWNER_PHONE, ownerCompany, ownerLoaders } from "./owner-fixture";

const loaders = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/server/capabilities/owner-card-data", async (original) => {
  const actual = await original<typeof import("@/server/capabilities/owner-card-data")>();
  const proxied: Record<string, unknown> = { ...actual };
  for (const name of [
    "loadCompanySettings",
    "loadInvoiceNumbered",
    "loadOpenTimesheetDays",
    "loadTeamAccess",
  ]) {
    proxied[name] = (...args: unknown[]) =>
      (loaders.current[name] as (...a: unknown[]) => unknown)(...args);
  }
  return proxied;
});

// The team read's loader runs the Team screen's own `loadTeam`; a team with emails and a custom
// role's typed name stands in, to check neither reaches the read.
vi.mock("@/server/identity/team", async (original) => ({
  ...(await original<typeof import("@/server/identity/team")>()),
  loadTeam: async () => ({
    members: [
      {
        membershipId: "m1",
        userId: "u1",
        role: "owner",
        customRoleId: null,
        roleLabel: "Owner",
        packs: ["owner"],
        fullName: "Adebayo Ogun",
        email: "adebayo@coastline-security.example",
        joinedAt: "2026-11-15T09:00:00Z",
        payrollConfirmationNeeded: false,
      },
      {
        membershipId: "m2",
        userId: "u2",
        role: "custom",
        customRoleId: "00000000-0000-4000-8000-0000000000c1",
        roleLabel: "Night desk boss",
        packs: ["hr", "line_manager"],
        fullName: "Chioma Eze",
        email: "chioma@coastline-security.example",
        joinedAt: "2026-11-20T09:00:00Z",
        payrollConfirmationNeeded: true,
      },
    ],
    invites: [
      {
        id: "i1",
        email: "new.ops@coastline-security.example",
        role: "ops_manager",
        customRoleId: null,
        roleLabel: "Operations manager",
        sentAt: "2026-12-01T09:00:00Z",
        expiresAt: "2026-12-08T09:00:00Z",
        invitedBy: "Adebayo Ogun",
      },
      {
        id: "i2",
        email: "desk@coastline-security.example",
        role: "custom",
        customRoleId: "00000000-0000-4000-8000-0000000000c1",
        roleLabel: "Night desk boss",
        sentAt: "2026-12-01T09:00:00Z",
        expiresAt: "2026-12-08T09:00:00Z",
        invitedBy: "Adebayo Ogun",
      },
    ],
  }),
}));

import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import {
  INVOICES_KEEP,
  TERMS_EFFECT,
  describeAttendanceChange,
  describeBusinessChange,
  describeInvoicesChange,
} from "@/server/capabilities/owner-card-previews";
import { companyProfile, teamAccess } from "@/server/capabilities/owner-reads";
import { findCapability } from "@/server/capabilities/registry";
import { saveAttendanceSpec } from "@/server/identity/attendance-settings";
import { LIRA_LINKS } from "@/server/lira/links";
import { LIRA_READ_AREAS } from "@/server/lira/areas";
import { LIRA_CARDS, isCardCapability, proposeCard, type CardConfig } from "@/server/lira/cards";
import { OWNER_CARDS, industryOf, minutesOf, stateOf, termsDays } from "@/server/lira/owner-cards";
import { isLiraTool } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const ctx = { supabase: {}, organisationId: ORG, userId: "u1", role: "owner" } as never;
const card = (name: string): CardConfig => OWNER_CARDS[name]!;
const prepare = (name: string, raw: Record<string, unknown>) => card(name).prepare!(ctx, raw);
const pin = (name: string, data: unknown) => card(name).pin!(ctx, data as never);

function store(): CardStore {
  return {
    issue: async () => ({ ok: true, id: "00000000-0000-4000-8000-0000000000cc" }),
    take: async () => ({ ok: false, reason: "not_found" }),
    finish: async () => {},
  };
}

function propose(role: ManagerRole, name: string, input: Record<string, unknown>) {
  return proposeCard(
    {
      supabase: {} as never,
      userId: "u1",
      organisationId: ORG,
      role,
      modules: ALL_MODULES_ON,
      businessType: "workforce",
    },
    findCapability(name)!,
    input,
    store(),
  );
}

beforeEach(() => {
  loaders.current = ownerLoaders();
});

describe("role parity owner and admin: the cards", () => {
  it("are manager write cards on the screen's own specs, for owners, super admins and admins", () => {
    expect(Object.keys(OWNER_CARDS).sort()).toEqual([
      "company.save_attendance",
      "company.save_business",
      "company.save_invoices",
    ]);
    for (const name of Object.keys(OWNER_CARDS)) {
      const c = findCapability(name)!;
      expect(isCardCapability(c), name).toBe(true);
      expect(c.kind, name).toBe("write");
      expect(LIRA_CARDS[name], name).toBe(OWNER_CARDS[name]);
      expect([...c.roles].sort(), name).toEqual(["admin", "owner", "super_admin"]);
      // Area tags: every card is Settings, from its spec. The invoice details also need Clients and
      // billing on (slice 12.0).
      expect(OWNER_CARDS[name]!.spec.area, name).toEqual(
        name === "company.save_invoices" ? ["settings", "billing"] : "settings",
      );
    }
  });

  it("never asks the model for an id, a phone or an email", () => {
    for (const [name, config] of Object.entries(OWNER_CARDS)) {
      const keys = Object.keys((config.toolInput as unknown as { shape: object }).shape);
      expect(keys.sort(), name).toEqual(Object.keys(config.fields).sort());
      for (const k of keys) expect(k, name).not.toMatch(/Id$|^id$|Ids$|phone|email/i);
    }
  });

  it("offers the cards to owners, super admins and admins, and refuses HR and Finance", async () => {
    for (const role of ["owner", "super_admin", "admin"] as const) {
      expect(
        await propose(role, "company.save_attendance", { lateGraceMinutes: "15" }),
        role,
      ).toMatchObject({ ok: true });
    }
    for (const role of ["hr", "finance", "ops_manager"] as const) {
      const out = await propose(role, "company.save_attendance", { lateGraceMinutes: "15" });
      expect(out.ok, role).toBe(false);
      if (!out.ok) expect(out.refusal).toContain("can't make this change");
    }
  });
});

describe("company details", () => {
  it("changes only the named fields and keeps every other one as stored", async () => {
    const out = await prepare("company.save_business", {
      tradingName: "Coastline Group",
      industry: "cleaning",
      headOfficeState: "abuja",
    });
    expect(out).toEqual({
      businessType: "workforce",
      legalName: "Coastline Security Services Limited",
      tradingName: "Coastline Group",
      rcNumber: "RC 1234567",
      tin: "12345678-0001",
      industry: "cleaning",
      headOfficeState: "FCT Abuja",
      address: "12 Creek Road, Apapa",
      phone: OWNER_PHONE,
      payCycleStartDay: "20",
      payDay: "25",
    });
    expect(await prepare("company.save_business", { address: "none" })).toMatchObject({
      address: "",
    });
  });

  it("refuses what stays on the screen: business type, pay calendar, phone", async () => {
    for (const [field, value] of [
      ["businessType", "services"],
      ["payCycleStartDay", "1"],
      ["payDay", "28"],
      ["phone", "0800 000 0000"],
    ] as const) {
      const out = await propose("owner", "company.save_business", { [field]: value });
      expect(out.ok, field).toBe(false);
      if (!out.ok) expect(out.refusal, field).toContain("Settings > Company details");
    }
    const pay = await propose("owner", "company.save_business", { payDay: "28" });
    if (!pay.ok) expect(pay.refusal).toContain("tax rules a pay run uses");
  });

  it("refuses an unknown industry or state, a cleared registered name and nothing to change", async () => {
    expect(await prepare("company.save_business", { industry: "mining" })).toMatch(
      /^Say one kind of organisation: Security and facility services; Cleaning;/,
    );
    expect(await prepare("company.save_business", { headOfficeState: "Lagoss" })).toBe(
      "Say the head office state as one of the 36 states or FCT Abuja.",
    );
    expect(await prepare("company.save_business", { legalName: "none" })).toBe(
      "The registered name can't be cleared.",
    );
    expect(await prepare("company.save_business", {})).toMatch(/^Say what to change/);
  });

  it("finds an industry and a state the way a person says them", () => {
    expect(industryOf("Security")).toBe("security_facility");
    expect(industryOf("field sales")).toBe("field_sales");
    expect(industryOf("Professional services (consulting, legal, accounting)")).toBe(
      "professional_services",
    );
    // "services" fits three industries: refused rather than guessed.
    expect(industryOf("services")).toBeNull();
    expect(stateOf("FCT")).toBe("FCT Abuja");
    expect(stateOf("akwa ibom")).toBe("Akwa Ibom");
    expect(stateOf("Lagos State")).toBeNull();
  });

  it("pins every field the form saves: a phone changed on screen refuses Confirm", async () => {
    const before = await pin("company.save_business", {});
    loaders.current = ownerLoaders(ownerCompany({ phone: "+2348099999999" }));
    expect(await pin("company.save_business", {})).not.toBe(before);
    loaders.current = ownerLoaders(ownerCompany({ payDay: 26 }));
    expect(await pin("company.save_business", {})).not.toBe(before);
  });

  it("says invoices posted from now print the new details, and never shows the phone", () => {
    const before = ownerCompany();
    const preview = describeBusinessChange(before, {
      businessType: "workforce",
      legalName: before.legalName!,
      tradingName: "Coastline Group",
      rcNumber: before.rcNumber,
      tin: "87654321-0001",
      industry: "security_facility",
      headOfficeState: "Lagos",
      address: before.address,
      phone: "+2348099999999",
      payCycleStartDay: 20,
      payDay: 25,
    });
    expect(preview.summary).toBe("Changes 3 company details on Settings > Company details.");
    expect(preview.changes).toEqual([
      { label: "Trading name", before: "Coastline Security", after: "Coastline Group" },
      { label: "Company TIN", before: "12345678-0001", after: "87654321-0001" },
      { label: "Company phone", after: "Changed" },
      { label: "Name the app shows", before: "Coastline Security", after: "Coastline Group" },
      { label: "Invoices", after: INVOICES_KEEP },
    ]);
    expect(JSON.stringify(preview)).not.toContain("99999999");
  });

  it("shows the name the app shows when the save sets it from the trading name, as the form does", () => {
    const before = ownerCompany({ name: "Coastline Sec" });
    const preview = describeBusinessChange(before, {
      businessType: "workforce",
      legalName: before.legalName!,
      tradingName: before.tradingName,
      rcNumber: before.rcNumber,
      tin: before.tin,
      industry: "security_facility",
      headOfficeState: "Lagos",
      address: "4 Allen Avenue, Ikeja",
      phone: before.phone,
      payCycleStartDay: 20,
      payDay: 25,
    });
    expect(preview.changes).toContainEqual({
      label: "Name the app shows",
      before: "Coastline Sec",
      after: "Coastline Security",
    });
  });
});

describe("invoice settings", () => {
  it("changes payment terms and keeps VAT, receipts and the invoice email as stored", async () => {
    expect(await prepare("company.save_invoices", { paymentTermsDays: "on receipt" })).toEqual({
      invoiceEmail: OWNER_INVOICE_EMAIL,
      invoiceNumberStart: "1",
      paymentTermsDays: "0",
      vatRegistered: "yes",
      vatRegisteredFrom: "2025-01-01",
      autoEmailReceipts: "",
    });
    expect(termsDays("45 days")).toBe("45");
    expect(termsDays("net 30")).toBeNull();
  });

  it("refuses VAT registration, emailing receipts and the invoice email", async () => {
    for (const [field, value] of [
      ["vatRegistered", "no"],
      ["vatRegisteredFrom", "2026-01-01"],
      ["autoEmailReceipts", "on"],
      ["invoiceEmail", "new@example.ng"],
    ] as const) {
      const out = await propose("owner", "company.save_invoices", { [field]: value });
      expect(out.ok, field).toBe(false);
      if (!out.ok) expect(out.refusal, field).toContain("Settings > Company details");
    }
  });

  it("refuses a new first number once an invoice is numbered, or when it can't check", async () => {
    loaders.current = { ...ownerLoaders(), loadInvoiceNumbered: async () => true };
    expect(await prepare("company.save_invoices", { invoiceNumberStart: "101" })).toBe(
      "An invoice already has a number, so where numbers start can't change.",
    );
    loaders.current = { ...ownerLoaders(), loadInvoiceNumbered: async () => null };
    expect(await prepare("company.save_invoices", { invoiceNumberStart: "INV-0101" })).toMatch(
      /^Lira couldn't check/,
    );
    loaders.current = ownerLoaders();
    expect(
      await prepare("company.save_invoices", { invoiceNumberStart: "INV-0101" }),
    ).toMatchObject({ invoiceNumberStart: "101" });
  });

  it("refuses a company with no invoice email yet, so none is written blank", async () => {
    loaders.current = ownerLoaders(ownerCompany({ invoiceEmail: null }));
    expect(await prepare("company.save_invoices", { paymentTermsDays: "30" })).toBe(
      "Set the company's invoice email on Settings > Company details first.",
    );
  });

  it("pins the form and, for a new first number, whether an invoice was numbered since", async () => {
    const data = { invoiceNumberStart: 101 };
    const before = await pin("company.save_invoices", data);
    loaders.current = { ...ownerLoaders(), loadInvoiceNumbered: async () => true };
    expect(await pin("company.save_invoices", data)).not.toBe(before);
    loaders.current = ownerLoaders(ownerCompany({ autoEmailReceipts: true }));
    expect(await pin("company.save_invoices", data)).not.toBe(before);
  });

  it("shows the money effect of new terms: posted invoices keep their due dates", () => {
    const preview = describeInvoicesChange(ownerCompany(), {
      invoiceEmail: OWNER_INVOICE_EMAIL,
      invoiceNumberStart: 1,
      paymentTermsDays: 45,
      vatRegistered: "yes",
      vatRegisteredFrom: "2025-01-01",
      autoEmailReceipts: false,
    });
    expect(preview.summary).toBe(
      "Sets the company's payment terms to 45 days for invoices posted from now.",
    );
    expect(preview.changes).toEqual([
      { label: "Company payment terms", before: "30 days", after: "45 days" },
      { label: "Due dates", after: TERMS_EFFECT },
    ]);
    expect(JSON.stringify(preview)).not.toContain(OWNER_INVOICE_EMAIL);
  });
});

describe("attendance minutes", () => {
  it("keeps the minute not named, and reads hours", async () => {
    expect(await prepare("company.save_attendance", { noShowAfterMinutes: "2 hours" })).toEqual({
      lateGraceMinutes: "10",
      noShowAfterMinutes: "120",
    });
    expect(minutesOf("15 mins")).toBe("15");
    expect(minutesOf("half an hour")).toBeNull();
    expect(await prepare("company.save_attendance", { lateGraceMinutes: "soon" })).toBe(
      "Say the minutes as a whole number, like 15 or 2 hours.",
    );
  });

  it("refuses the screen's ranges before any card", async () => {
    const late = await propose("owner", "company.save_attendance", { lateGraceMinutes: "180" });
    expect(late.ok).toBe(false);
    const order = await propose("owner", "company.save_attendance", {
      lateGraceMinutes: "90",
      noShowAfterMinutes: "30",
    });
    expect(order.ok).toBe(false);
    if (!order.ok) expect(order.refusal).toContain("A no-show can't come before the end");
  });

  const open = { total: 4, inPaidPeriods: 1, lateNowFromStart: 2 };

  it("shows how pay, billing and open timesheet days change", () => {
    const preview = describeAttendanceChange(
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 15, noShowAfterMinutes: 60 },
      open,
    );
    expect(preview.summary).toBe("Sets late after 15 minutes.");
    expect(preview.changes).toEqual([
      { label: "Late after", before: "10 minutes", after: "15 minutes" },
      {
        label: "Pay and billing",
        after:
          "A clock-in up to 15 minutes late counts from the shift's start; later, from the clock-in, flagged late.",
      },
      {
        label: "Timesheet days",
        after:
          "4 pending or disputed days are worked out again when timesheets refresh, including 1 in paid pay periods; those are paid as arrears when approved. Approved and rejected days stay as they are.",
      },
      {
        label: "Late days paid from the start",
        after:
          "2 pending or disputed days flagged late by 11 to 15 minutes would now be paid from the shift's start, no longer flagged late.",
      },
    ]);
    expect(
      describeAttendanceChange(
        { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
        { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
        open,
      ).changes,
    ).toEqual([]);
  });

  it("says when the paid periods or the late days couldn't be checked, and leaves out a shorter grace", () => {
    const unknown = describeAttendanceChange(
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 20, noShowAfterMinutes: 60 },
      { total: 3, inPaidPeriods: null, lateNowFromStart: null },
    );
    expect(unknown.changes.find((c) => c.label === "Timesheet days")?.after).toBe(
      "3 pending or disputed days are worked out again when timesheets refresh; Lira couldn't check how many are in paid pay periods, and those are paid as arrears when approved. Approved and rejected days stay as they are.",
    );
    expect(unknown.changes.find((c) => c.label === "Late days paid from the start")?.after).toBe(
      "Lira couldn't count the pending days flagged late by 11 to 20 minutes; they would now be paid from the shift's start.",
    );
    const none = describeAttendanceChange(
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 5, noShowAfterMinutes: 60 },
      { total: 1, inPaidPeriods: 0, lateNowFromStart: null },
    );
    expect(none.changes.map((c) => c.label)).toEqual([
      "Late after",
      "Pay and billing",
      "Timesheet days",
    ]);
    expect(none.changes.at(-1)?.after).toBe(
      "1 pending or disputed day is worked out again when timesheets refresh. Approved and rejected days stay as they are.",
    );
  });

  it("pins both minutes: a change on screen refuses Confirm", async () => {
    const before = await pin("company.save_attendance", {});
    loaders.current = ownerLoaders(ownerCompany({ noShowAfterMinutes: 90 }));
    expect(await pin("company.save_attendance", {})).not.toBe(before);
  });

  it("makes a card that shows the effect, with the sentence the model gets", async () => {
    const out = await propose("admin", "company.save_attendance", { lateGraceMinutes: "15" });
    expect(out).toMatchObject({ ok: true, summary: "Sets late after 15 minutes." });
    if (out.ok) {
      expect(out.card.changes.map((c) => c.label)).toEqual([
        "Late after",
        "Pay and billing",
        "Timesheet days",
        "Late days paid from the start",
      ]);
    }
  });
});

describe("the open timesheet days the attendance card counts (money review L1, L2)", () => {
  type Line = { work_date: string; status: string; late_minutes: number };

  /** A stand-in for timesheet_lines and `lira_timesheet_posted_days` that filters for real. */
  function fakeLines(lines: Line[], posted: string[]) {
    return {
      from: () => {
        let rows = [...lines];
        let head = false;
        const b = {
          select: (_c: string, opts?: { head?: boolean }) => ((head = !!opts?.head), b),
          eq: () => b,
          in: (col: keyof Line, values: unknown[]) => (
            (rows = rows.filter((r) => values.includes(r[col]))),
            b
          ),
          gt: (col: "late_minutes", v: number) => ((rows = rows.filter((r) => r[col] > v)), b),
          lte: (col: "late_minutes", v: number) => ((rows = rows.filter((r) => r[col] <= v)), b),
          order: (col: "work_date", { ascending }: { ascending: boolean }) => (
            rows.sort((x, y) => (ascending ? 1 : -1) * x[col].localeCompare(y[col])),
            b
          ),
          limit: (n: number) => ((rows = rows.slice(0, n)), b),
          then: (resolve: (v: unknown) => void) =>
            resolve(head ? { count: rows.length, error: null } : { data: rows, error: null }),
        };
        return b;
      },
      rpc: async (_name: string, args: { p_from: string; p_to: string }) => ({
        data: posted.filter((d) => d >= args.p_from && d <= args.p_to),
        error: null,
      }),
    };
  }

  it("counts the open days, those in paid pay periods and the late days a longer grace pays from the start", async () => {
    const { loadOpenTimesheetDays } = await vi.importActual<
      typeof import("@/server/capabilities/owner-card-data")
    >("@/server/capabilities/owner-card-data");
    const supabase = fakeLines(
      [
        { work_date: "2026-11-18", status: "pending", late_minutes: 12 },
        { work_date: "2026-11-19", status: "disputed", late_minutes: 0 },
        { work_date: "2026-12-01", status: "pending", late_minutes: 15 },
        { work_date: "2026-12-02", status: "pending", late_minutes: 25 },
        { work_date: "2026-11-18", status: "approved", late_minutes: 14 },
      ],
      ["2026-11-18", "2026-11-19"],
    );
    const read = { supabase: supabase as never, organisationId: ORG };
    expect(await loadOpenTimesheetDays(read, { before: 10, after: 20 })).toEqual({
      total: 4,
      inPaidPeriods: 2,
      lateNowFromStart: 2,
    });
    // A shorter grace pays no late day from the start.
    expect(await loadOpenTimesheetDays(read, { before: 10, after: 5 })).toMatchObject({
      lateNowFromStart: null,
    });
  });
});

describe("Confirm checks the pin inside the write (security review L1)", () => {
  type Filter = [op: "eq" | "is", column: string, value: unknown];

  /** A stand-in for the organisations update: records its filters and the rows it would match. */
  function fakeSupabase(rowsMatched: number) {
    const filters: Filter[] = [];
    const patches: unknown[] = [];
    const builder = {
      eq: (column: string, value: unknown) => (filters.push(["eq", column, value]), builder),
      is: (column: string, value: unknown) => (filters.push(["is", column, value]), builder),
      select: async () => ({
        data: Array.from({ length: rowsMatched }, () => ({ id: ORG })),
        error: null,
      }),
    };
    const supabase = {
      from: () => ({ update: (patch: unknown) => (patches.push(patch), builder) }),
      rpc: async () => ({ error: null }),
    };
    return { supabase, filters, patches };
  }

  async function confirm(
    name: string,
    raw: Record<string, unknown>,
    rowsMatched: number,
    pinned?: string,
  ) {
    const data = card(name).spec.schema.parse(await prepare(name, raw));
    const fake = fakeSupabase(rowsMatched);
    const run = card(name).spec.run({
      ...(ctx as object),
      supabase: fake.supabase,
      data,
      pinned: pinned ?? (await pin(name, data)),
    } as never);
    return { run, ...fake };
  }

  it("saves only on the row as pinned: every pinned column is in the update's filter", async () => {
    const { run, filters, patches } = await confirm(
      "company.save_attendance",
      { lateGraceMinutes: "15" },
      1,
    );
    await expect(run).resolves.toBeUndefined();
    expect(patches).toEqual([{ late_grace_minutes: 15, no_show_after_minutes: 60 }]);
    expect(filters).toEqual([
      ["eq", "id", ORG],
      ["eq", "late_grace_minutes", 10],
      ["eq", "no_show_after_minutes", 60],
    ]);
  });

  it("refuses when the row changed between the pin check and the write", async () => {
    for (const [name, raw] of [
      ["company.save_attendance", { lateGraceMinutes: "15" }],
      ["company.save_invoices", { paymentTermsDays: "45" }],
      ["company.save_business", { address: "5 Wharf Road, Apapa" }],
    ] as const) {
      const { run } = await confirm(name, raw, 0);
      await expect(run, name).rejects.toMatchObject({
        code: "invalid",
        message: "Company settings changed since this card was made; ask again.",
      });
    }
  });

  it("refuses without writing when the company no longer matches the card's pin", async () => {
    const { run, patches } = await confirm(
      "company.save_invoices",
      { paymentTermsDays: "45" },
      1,
      "not-the-pin",
    );
    await expect(run).rejects.toMatchObject({
      message: "Company settings changed since this card was made; ask again.",
    });
    expect(patches).toEqual([]);
  });

  it("matches an empty column with `is null` and every field the business form saves", async () => {
    loaders.current = ownerLoaders(ownerCompany({ rcNumber: null }));
    const { run, filters } = await confirm(
      "company.save_business",
      { address: "5 Wharf Road, Apapa" },
      1,
    );
    await run;
    expect(filters).toContainEqual(["is", "rc_number", null]);
    expect(filters.map(([, column]) => column).sort()).toEqual(
      [
        "id",
        "name",
        "business_type",
        "legal_name",
        "trading_name",
        "rc_number",
        "tin",
        "industry",
        "head_office_state",
        "address",
        "phone",
        "pay_cycle_start_day",
        "pay_day",
      ].sort(),
    );
  });

  it("leaves the screen's own save unconditional", async () => {
    const fake = fakeSupabase(0);
    const run = saveAttendanceSpec.run({
      ...(ctx as object),
      supabase: fake.supabase,
      data: { lateGraceMinutes: 15, noShowAfterMinutes: 60 },
    } as never);
    await expect(run).rejects.toMatchObject({ code: "forbidden" });
    expect(fake.filters).toEqual([["eq", "id", ORG]]);
  });
});

describe("the owner and admin reads", () => {
  it("are Lira reads with a screen and the Settings area", () => {
    for (const name of ["company.profile", "company.managers"]) {
      const c = findCapability(name)!;
      expect(isLiraTool(c), name).toBe(true);
      expect([...c.roles].sort(), name).toEqual(["admin", "owner", "super_admin"]);
      expect(LIRA_LINKS[name], name).toBeDefined();
      expect(LIRA_READ_AREAS[name], name).toEqual(["settings"]);
    }
  });

  it("company.profile: settings, never the phone, the invoice email or the address", async () => {
    const out = await companyProfile(ctx);
    expect(out).toMatchObject({
      name: "Coastline Security",
      industry: "Security and facility services",
      phoneSet: true,
      addressSet: true,
      tinSet: true,
      payCalendar: { cycleStarts: "20th", payDay: "25th" },
      invoicing: { paymentTerms: "30 days", firstInvoiceNumber: "INV-0001", vatRegistered: true },
      attendance: { lateAfterMinutes: 10, noShowAfterMinutes: 60 },
    });
    const text = JSON.stringify(out);
    for (const hidden of [OWNER_PHONE, OWNER_INVOICE_EMAIL, "Creek Road", "12345678-0001"]) {
      expect(text).not.toContain(hidden);
    }
    expect(text).not.toMatch(/"(phone|email|address|tin)"/i);
  });

  it("company.managers: names and roles, never an email or a custom role's typed name", async () => {
    // The real loader, over the Team screen's `loadTeam` mocked above.
    const real = await vi.importActual<typeof import("@/server/capabilities/owner-card-data")>(
      "@/server/capabilities/owner-card-data",
    );
    loaders.current = { ...ownerLoaders(), loadTeamAccess: real.loadTeamAccess };
    const out = await teamAccess(ctx);
    expect(out.managers).toEqual([
      { name: "Adebayo Ogun", role: "Owner", joined: "2026-11-15" },
      {
        name: "Chioma Eze",
        role: "Custom role (works as HR, Line manager)",
        joined: "2026-11-20",
        waitsForOwnerConfirmation: true,
      },
    ]);
    expect(out.pendingInvites).toEqual([
      { role: "Operations manager", count: 1 },
      { role: "Custom role", count: 1 },
    ]);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/@|Night desk boss/);
  });
});

describe("what stays on the screen for everyone, owners included", () => {
  it("keeps the owner's safety exceptions and screen-only settings agent: false", () => {
    for (const name of [
      // Access, roles and owners (custom roles and super admin included).
      "team.invite",
      "team.resend_invite",
      "team.cancel_invite",
      "team.change_role",
      "team.remove_member",
      "team.create_custom_role",
      "team.update_custom_role",
      "team.archive_custom_role",
      "team.confirm_payroll_approver",
      "owners.request_change",
      "owners.decide_change",
      // Lira's switch, the plan, setup and the logo file.
      "company.set_lira",
      "company.save_plan",
      "setup.continue_from_clients",
      "setup.finish",
      "company.upload_logo",
      // The company bank account and its solo path.
      "company_bank.request",
      "company_bank.decide",
      "company_bank.confirm_solo",
      "company_bank.reveal",
      // Money and tax settings.
      "billing.add_vat_rate_version",
      "billing.confirm_accountant",
      "billing.set_reminders",
      "payroll.add_rule_set_version",
      "payroll.confirm_rule_set",
      "payroll.set_holiday_pay",
      "payroll.set_remittance_due_days",
      // Office post setup (decision 9).
      "office_posts.add",
      "office_posts.change_requirement",
      "office_posts.close",
      "office_posts.cancel_requirement_change",
    ]) {
      const c = findCapability(name);
      expect(c, name).toBeDefined();
      expect(c!.agent, name).toBe(false);
      expect(LIRA_CARDS[name], name).toBeUndefined();
    }
  });
});
