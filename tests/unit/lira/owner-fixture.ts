/**
 * Rows for the role-parity owner and admin cards and reads (docs/LIRA.md "What role parity owner
 * and admin built"): a made-up company as Settings > Company details would read it, and stand-ins for the
 * loaders in src/server/capabilities/owner-card-data.ts. All of it is fake.
 */
import type {
  CompanySettings,
  OpenTimesheetDays,
  TeamAccess,
} from "@/server/capabilities/owner-card-data";

export const OWNER_PHONE = "+2348031234567";
export const OWNER_INVOICE_EMAIL = "accounts@coastline-security.example";

export function ownerCompany(overrides: Partial<CompanySettings> = {}): CompanySettings {
  return {
    name: "Coastline Security",
    legalName: "Coastline Security Services Limited",
    tradingName: "Coastline Security",
    rcNumber: "RC 1234567",
    tin: "12345678-0001",
    industry: "security_facility",
    headOfficeState: "Lagos",
    address: "12 Creek Road, Apapa",
    phone: OWNER_PHONE,
    businessType: "workforce",
    payCycleStartDay: 20,
    payDay: 25,
    invoiceEmail: OWNER_INVOICE_EMAIL,
    invoiceNumberStart: 1,
    paymentTermsDays: 30,
    vatRegistered: true,
    vatRegisteredFrom: "2025-01-01",
    autoEmailReceipts: false,
    lateGraceMinutes: 10,
    noShowAfterMinutes: 60,
    shiftsEnabled: true,
    peopleEnabled: true,
    payrollEnabled: true,
    liraEnabled: true,
    setupDone: true,
    ...overrides,
  };
}

export function ownerTeam(): TeamAccess {
  return {
    members: [
      {
        name: "Adebayo Ogun",
        role: "owner",
        customPacks: [],
        payrollConfirmationNeeded: false,
        joinedAt: "2026-11-15T09:00:00Z",
      },
      {
        name: "Chioma Eze",
        role: "custom",
        customPacks: ["hr", "line_manager"],
        payrollConfirmationNeeded: true,
        joinedAt: "2026-11-20T09:00:00Z",
      },
      {
        name: "Femi Ade",
        role: "finance",
        customPacks: [],
        payrollConfirmationNeeded: false,
        joinedAt: "2026-11-21T09:00:00Z",
      },
    ],
    invites: [
      { role: "ops_manager", customPacks: [], expiresAt: "2026-12-10T09:00:00Z" },
      { role: "ops_manager", customPacks: [], expiresAt: "2026-12-11T09:00:00Z" },
      { role: "custom", customPacks: [], expiresAt: "2026-12-12T09:00:00Z" },
    ],
  };
}

/**
 * The loaders' answers: a company with no invoice numbered yet and 4 open timesheet days, 1 of them
 * in a paid pay period and 2 late within a longer grace.
 */
export function ownerLoaders(company: CompanySettings = ownerCompany()) {
  return {
    loadCompanySettings: async () => company,
    loadInvoiceNumbered: async () => false as boolean | null,
    loadOpenTimesheetDays: async () =>
      ({ total: 4, inPaidPeriods: 1, lateNowFromStart: 2 }) as OpenTimesheetDays | null,
    loadTeamAccess: async () => ownerTeam(),
  };
}
