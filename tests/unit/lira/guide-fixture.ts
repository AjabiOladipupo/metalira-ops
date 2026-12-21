/**
 * The sample companies behind the guide's recorded rows (slice 11.9, fixtures/lira/guide.md): what
 * `setup.progress` and `help.search` give for each, so the recordings' read results are checked
 * against what the code returns (tests/unit/lira/guide-recorded.test.ts) and never drift from it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Mock } from "vitest";

import { accessFromRole } from "@/lib/access";
import { ALL_MODULES_ON } from "@/lib/modules";
import { EMPTY_GAP, peopleGap } from "@/lib/setup/readiness";
import type { ManagerRole } from "@/lib/roles";
import type { ReadContext } from "@/server/capabilities/types";
import type { Database } from "@/types/db";

export const ORG = "00000000-0000-4000-8000-0000000000aa";
export const USER = "00000000-0000-4000-8000-000000000001";
export const CLIENT = "00000000-0000-4000-8000-0000000000c1";

/** A Supabase double: every query resolves to its table's rows (one row for `maybeSingle`). */
export function fakeSupabase(tables: Record<string, unknown[]>) {
  const from = (table: string) => {
    const rows = tables[table] ?? [];
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "eq", "neq", "in", "is", "order", "limit"])
      builder[op] = () => builder;
    builder.maybeSingle = () => Promise.resolve({ data: rows[0] ?? null, error: null });
    builder.then = (resolve: (value: unknown) => void) => resolve({ data: rows, error: null });
    return builder;
  };
  return { from } as unknown as SupabaseClient<Database> & ReadContext["supabase"];
}

const ANSWERS = [
  { industry: "security", staff_band: "11_50", sends_invoices: true, runs_payroll: true },
];
const ORGANISATION = [{ pay_cycle_start_day: 20, pay_day: 25, app_mode: "full" }];

/** What the company has: tables for the setup checklist's one-row facts. */
const NOTHING = { company_setup_answers: ANSWERS, organisations: ORGANISATION };
const SETUP_DONE = {
  ...NOTHING,
  sites: [{ kind: "client", name: "Lekki Gate", address: null, geofence_set_at: null }],
  workers: [{ id: "w1" }],
  roster_publications: [{ id: "r1" }],
  punches: [{ id: "p1" }],
  clients: [{ id: CLIENT }],
};

export interface Scenario {
  tables: Record<string, unknown[]>;
  invoice: { clients: boolean; invoiceDrafted: boolean; invoicePosted: boolean };
  payroll: { workers: boolean; anyPayRate: boolean; runReleased: boolean; runPrepared: boolean };
  /** Names of the people missing a pay rate and an RSA PIN, for the payroll steps. */
  missingPayRate: string[];
  missingRsaPin: string[];
}

export const SCENARIOS: Record<"new" | "billing" | "done", Scenario> = {
  /** A company just signed up: nothing added yet. */
  new: {
    tables: NOTHING,
    invoice: { clients: false, invoiceDrafted: false, invoicePosted: false },
    payroll: { workers: false, anyPayRate: false, runReleased: false, runPrepared: false },
    missingPayRate: [],
    missingRsaPin: [],
  },
  /** Setup finished; no bank account, no invoice, two people without a pay rate. */
  billing: {
    tables: SETUP_DONE,
    invoice: { clients: true, invoiceDrafted: false, invoicePosted: false },
    payroll: { workers: true, anyPayRate: true, runReleased: false, runPrepared: false },
    missingPayRate: ["Ada Obi", "Bola Musa"],
    missingRsaPin: ["Ada Obi"],
  },
  /** Everything done: an invoice posted and a payroll run released. */
  done: {
    tables: SETUP_DONE,
    invoice: { clients: true, invoiceDrafted: true, invoicePosted: true },
    payroll: { workers: true, anyPayRate: true, runReleased: true, runPrepared: true },
    missingPayRate: [],
    missingRsaPin: [],
  },
};

type Readiness = Record<
  | "loadInvoiceState"
  | "loadVatAndNumbering"
  | "loadBankFacts"
  | "loadInvoiceBlockers"
  | "loadPayrollState"
  | "loadPayrollPeople"
  | "loadPayrollPeopleCheap"
  | "loadPayrollMembers",
  Mock
>;

/** Points the mocked readiness reads at a scenario. */
export function applyScenario(readiness: Readiness, s: Scenario): void {
  readiness.loadInvoiceState.mockResolvedValue(s.invoice);
  readiness.loadVatAndNumbering.mockResolvedValue({
    vat: {
      registered: false,
      registeredFrom: null,
      rateInForce: true,
      smallBusinessConfirmed: null,
    },
    nextInvoiceNumber: "INV-0001",
  });
  readiness.loadBankFacts.mockResolvedValue({ inForce: false, verification: "none" });
  readiness.loadInvoiceBlockers.mockResolvedValue(null);
  readiness.loadPayrollState.mockResolvedValue(s.payroll);
  const people = (names: string[]) =>
    names.length === 0
      ? EMPTY_GAP
      : peopleGap(names.length, { people: names.map((name) => ({ name })) }, true);
  const gaps = {
    workers: 4,
    missingPayRate: people(s.missingPayRate),
    missingBankDetails: EMPTY_GAP,
    missingRsaPin: people(s.missingRsaPin),
  };
  readiness.loadPayrollPeople.mockResolvedValue(gaps);
  readiness.loadPayrollPeopleCheap.mockResolvedValue(gaps);
  readiness.loadPayrollMembers.mockResolvedValue([
    { userId: "o", packs: ["owner"], confirmed: false, payrollShown: true },
  ]);
}

/** The context a Lira read gets for a manager role in a scenario's company (Coastline Security). */
export function readContext(role: ManagerRole, s: Scenario): ReadContext {
  return {
    supabase: fakeSupabase(s.tables),
    organisationId: ORG,
    viewer: {
      userId: USER,
      role,
      access: accessFromRole(role),
      modules: ALL_MODULES_ON,
      businessType: "workforce",
      appMode: "full",
    },
  };
}
