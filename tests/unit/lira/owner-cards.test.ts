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
      // Area tags: every card is Settings, from its spec.
      expect(OWNER_CARDS[name]!.spec.area, name).toBe("settings");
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
      if (!out.ok) expect(out.refusal, field).toContain("Settings > Company");
    }
    const pay = await propose("owner", "company.save_business", { payDay: "28" });
    if (!pay.ok) expect(pay.refusal).toContain("tax rules a pay run uses");
  });

  it("refuses an unknown industry or state, a cleared registered name and nothing to change", async () => {
    expect(await prepare("company.save_business", { industry: "mining" })).toMatch(
      /^Say one industry: Security and facility services; Cleaning;/,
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
    expect(preview.summary).toBe("Changes 3 company details on Settings > Company.");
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
      if (!out.ok) expect(out.refusal, field).toContain("Settings > Company");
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
      "Set the company's invoice email on Settings > Company first.",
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

  it("shows how pay, billing and open timesheet days change", () => {
    const preview = describeAttendanceChange(
      { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
      { lateGraceMinutes: 15, noShowAfterMinutes: 60 },
      4,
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
          "4 pending or disputed days are worked out again when timesheets refresh; approved and rejected days stay as they are.",
      },
    ]);
    expect(
      describeAttendanceChange(
        { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
        { lateGraceMinutes: 10, noShowAfterMinutes: 60 },
        4,
      ).changes,
    ).toEqual([]);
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
      ]);
    }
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
