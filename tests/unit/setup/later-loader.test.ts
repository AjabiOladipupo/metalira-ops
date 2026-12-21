// Slice 11.7: the later checklists' loaders against doubles. The cheap conditions come first (role,
// areas, answers, hidden, one-row facts) so the larger reads run only for a company that needs the
// card; a failed read throws (Home shows nothing), except the invoice-blockers hint.
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole, type Access } from "@/lib/access";
import { EMPTY_GAP, peopleGap } from "@/lib/setup/readiness";
import type { Modules } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import type { Database } from "@/types/db";

const readiness = vi.hoisted(() => ({
  loadInvoiceState: vi.fn(),
  loadVatAndNumbering: vi.fn(),
  loadBankFacts: vi.fn(),
  loadInvoiceBlockers: vi.fn(),
  loadPayrollState: vi.fn(),
  loadPayrollPeople: vi.fn(),
  loadPayrollPeopleCheap: vi.fn(),
  loadPayrollMembers: vi.fn(),
  loadBankChangesOnTheWay: vi.fn(),
}));
vi.mock("@/server/setup/readiness", () => readiness);
const clock = vi.hoisted(() => ({ today: "2026-12-21" }));
vi.mock("@/server/business/contracts-data", () => ({
  organisationToday: vi.fn(async () => clock.today),
}));

import { loadBillChecklist, loadPayrollChecklist } from "@/server/setup/later-checklists";

const ORG = "a0000000-0000-4000-8000-000000000001";

interface TableResult {
  rows?: unknown[];
  error?: { code: string } | null;
}

function fakeClient(tables: Record<string, TableResult>) {
  const reads: string[] = [];
  const from = (table: string) => {
    reads.push(table);
    const result = tables[table] ?? { rows: [] };
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "eq", "neq", "in", "is", "order", "limit"])
      builder[op] = () => builder;
    builder.maybeSingle = () =>
      Promise.resolve({ data: result.rows?.[0] ?? null, error: result.error ?? null });
    builder.then = (resolve: (value: unknown) => void) =>
      resolve({ data: result.rows ?? [], error: result.error ?? null });
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient<Database>, reads };
}

const ANSWERS = {
  industry: "security",
  staff_band: "11_50",
  sends_invoices: true,
  runs_payroll: true,
};
const MODULES: Modules = { shifts: true, people: true, payroll: true };

function ctx(
  client: SupabaseClient<Database>,
  role: ManagerRole = "owner",
  over: { access?: Access; modules?: Modules } = {},
) {
  return {
    supabase: client,
    organisationId: ORG,
    userId: "user-1",
    access: over.access ?? accessFromRole(role),
    modules: over.modules ?? MODULES,
    appMode: "full" as const,
    payCycleStartDay: 20,
    payDay: 25,
  };
}

const NO_PEOPLE_GAPS = {
  workers: 4,
  missingPayRate: EMPTY_GAP,
  missingBankDetails: EMPTY_GAP,
  missingRsaPin: EMPTY_GAP,
};

beforeEach(() => {
  clock.today = "2026-12-21";
  for (const fn of Object.values(readiness)) fn.mockReset();
  readiness.loadInvoiceState.mockResolvedValue({
    clients: true,
    invoiceDrafted: false,
    invoicePosted: false,
  });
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
  readiness.loadInvoiceBlockers.mockResolvedValue({
    invoicesReady: 0,
    clientsBlocked: 0,
    noBillingContact: 0,
    noRate: 0,
    outsideContractDates: 0,
    toCorrect: 0,
    daysNotApproved: 0,
  });
  readiness.loadPayrollState.mockResolvedValue({
    workers: true,
    anyPayRate: true,
    runReleased: false,
    runPrepared: false,
  });
  readiness.loadPayrollPeople.mockResolvedValue({
    ...NO_PEOPLE_GAPS,
    missingPayRate: peopleGap(1, { people: [{ name: "Ada Obi" }] }, true),
  });
  readiness.loadPayrollPeopleCheap.mockResolvedValue({
    ...NO_PEOPLE_GAPS,
    missingPayRate: peopleGap(1, { people: [{ name: "Ada Obi" }] }, true),
  });
  readiness.loadPayrollMembers.mockResolvedValue([
    { userId: "o", packs: ["owner"], confirmed: false, payrollShown: true },
  ]);
});

const allReads = () => Object.values(readiness).flatMap((fn) => fn.mock.calls);

describe("loadBillChecklist", () => {
  it.each(["hr", "ops_manager", "line_manager"] as ManagerRole[])(
    "reads nothing for %s",
    async (role) => {
      const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
      expect(await loadBillChecklist(ctx(fake.client, role))).toBeNull();
      expect(fake.reads).toEqual([]);
      expect(allReads()).toEqual([]);
    },
  );

  it("reads nothing for a custom role that hides Clients or Invoices", () => {
    const hidden = (area: string): Access => ({
      ...accessFromRole("finance"),
      areas: new Set([
        "settings",
        "unbilled",
        "collections",
        area === "clients" ? "invoices" : "clients",
      ]) as never,
    });
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    return Promise.all(
      ["clients", "invoices"].map(async (area) => {
        expect(
          await loadBillChecklist(ctx(fake.client, "finance", { access: hidden(area) })),
        ).toBeNull();
        expect(fake.reads).toEqual([]);
      }),
    );
  });

  it("is null for a company that never answered, or that doesn't send invoices", async () => {
    let fake = fakeClient({ company_setup_answers: { rows: [] } });
    expect(await loadBillChecklist(ctx(fake.client))).toBeNull();
    fake = fakeClient({ company_setup_answers: { rows: [{ ...ANSWERS, sends_invoices: false }] } });
    expect(await loadBillChecklist(ctx(fake.client))).toBeNull();
    expect(allReads()).toEqual([]);
  });

  it("is null once the person hid it, without reading anything about invoices", async () => {
    const fake = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      setup_checklist_dismissals: { rows: [{ id: "d" }] },
    });
    expect(await loadBillChecklist(ctx(fake.client))).toBeNull();
    expect(readiness.loadInvoiceState).not.toHaveBeenCalled();
  });

  it("skips the larger reads while there is no client or an invoice is posted", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadInvoiceState.mockResolvedValue({
      clients: false,
      invoiceDrafted: false,
      invoicePosted: false,
    });
    expect(await loadBillChecklist(ctx(fake.client))).toBeNull();
    readiness.loadInvoiceState.mockResolvedValue({
      clients: true,
      invoiceDrafted: true,
      invoicePosted: true,
    });
    expect(await loadBillChecklist(ctx(fake.client))).toBeNull();
    expect(readiness.loadVatAndNumbering).not.toHaveBeenCalled();
    expect(readiness.loadBankFacts).not.toHaveBeenCalled();
    expect(readiness.loadInvoiceBlockers).not.toHaveBeenCalled();
  });

  it("builds the card from the reads for an owner", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    const list = await loadBillChecklist(ctx(fake.client));
    expect(list?.items.map((i) => i.key)).toEqual(["vat", "numbering", "bank", "draft", "post"]);
    expect(fake.reads).toEqual(["company_setup_answers", "setup_checklist_dismissals"]);
  });

  it("asks only for what the role can open: Finance reads no company settings, all others yes", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    await loadBillChecklist(ctx(fake.client, "finance"));
    expect(readiness.loadVatAndNumbering).toHaveBeenCalledTimes(1);
    expect(readiness.loadBankFacts).toHaveBeenCalledTimes(1);
  });

  it("doesn't look for blockers once a draft exists", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadInvoiceState.mockResolvedValue({
      clients: true,
      invoiceDrafted: true,
      invoicePosted: false,
    });
    await loadBillChecklist(ctx(fake.client));
    expect(readiness.loadInvoiceBlockers).not.toHaveBeenCalled();
  });

  it("fails closed: a failed required read throws, so Home shows nothing", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadBankFacts.mockRejectedValue(
      new Error("Could not read the company bank account (XX)"),
    );
    await expect(loadBillChecklist(ctx(fake.client))).rejects.toThrow();
    readiness.loadBankFacts.mockResolvedValue({ inForce: false, verification: "none" });
    readiness.loadVatAndNumbering.mockRejectedValue(new Error("x"));
    await expect(loadBillChecklist(ctx(fake.client))).rejects.toThrow();
  });

  it("fails closed on a failed answers or dismissal read", async () => {
    await expect(
      loadBillChecklist(
        ctx(fakeClient({ company_setup_answers: { error: { code: "XX" } } }).client),
      ),
    ).rejects.toThrow();
    await expect(
      loadBillChecklist(
        ctx(
          fakeClient({
            company_setup_answers: { rows: [ANSWERS] },
            setup_checklist_dismissals: { error: { code: "XX" } },
          }).client,
        ),
      ),
    ).rejects.toThrow();
  });

  it("a failed blockers hint only drops the hint and logs the key, never the steps", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadInvoiceBlockers.mockRejectedValue(new TypeError("secret detail"));
    const list = await loadBillChecklist(ctx(fake.client));
    expect(list?.items.find((i) => i.key === "draft")!.detail).toBe(
      "Pick work that is ready to bill, check the draft, then post it.",
    );
    expect(log).toHaveBeenCalledWith("setup.bill_blockers_failed: TypeError");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret detail");
    log.mockRestore();
  });
});

describe("loadPayrollChecklist", () => {
  it("reads nothing while Payroll is off", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    expect(
      await loadPayrollChecklist(
        ctx(fake.client, "owner", { modules: { ...MODULES, payroll: false } }),
      ),
    ).toBeNull();
    expect(fake.reads).toEqual([]);
  });

  it.each(["admin", "finance", "ops_manager", "line_manager"] as ManagerRole[])(
    "reads nothing for %s, who doesn't prepare payroll",
    async (role) => {
      const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
      expect(await loadPayrollChecklist(ctx(fake.client, role))).toBeNull();
      expect(fake.reads).toEqual([]);
      expect(allReads()).toEqual([]);
    },
  );

  it("is null for a company that never answered, and once hidden", async () => {
    expect(
      await loadPayrollChecklist(ctx(fakeClient({ company_setup_answers: { rows: [] } }).client)),
    ).toBeNull();
    const hidden = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      setup_checklist_dismissals: { rows: [{ id: "d" }] },
    });
    expect(await loadPayrollChecklist(ctx(hidden.client))).toBeNull();
    expect(readiness.loadPayrollState).not.toHaveBeenCalled();
  });

  it("skips the readiness check with nobody to pay or a run already released", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadPayrollState.mockResolvedValue({
      workers: false,
      anyPayRate: false,
      runReleased: false,
      runPrepared: false,
    });
    expect(await loadPayrollChecklist(ctx(fake.client))).toBeNull();
    readiness.loadPayrollState.mockResolvedValue({
      workers: true,
      anyPayRate: true,
      runReleased: true,
      runPrepared: true,
    });
    expect(await loadPayrollChecklist(ctx(fake.client))).toBeNull();
    expect(readiness.loadPayrollPeople).not.toHaveBeenCalled();
    expect(readiness.loadPayrollMembers).not.toHaveBeenCalled();
  });

  it("builds the card and reads the coming period's people, with names for an owner", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    const list = await loadPayrollChecklist(ctx(fake.client));
    expect(list?.items.map((i) => i.key)).toEqual([
      "pay_day",
      "pay_rates",
      "bank_details",
      "rsa_pins",
      "approver",
      "run",
    ]);
    // 21 Dec 2026, cycle from the 20th, paid on the 25th: the coming run is 20 Nov to 19 Dec.
    expect(readiness.loadPayrollPeople).toHaveBeenCalledWith(
      fake.client,
      ORG,
      "user-1",
      "2026-11-20",
      true,
    );
    expect(list?.items.find((i) => i.key === "pay_rates")!.note).toBe("Ada Obi");
  });

  it("runs the full readiness check only once the pay day is inside Home's 7-day window", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    // Pay day is 25 December: 18 December is the last day the window reaches it (7 days).
    clock.today = "2026-12-18";
    await loadPayrollChecklist(ctx(fake.client));
    expect(readiness.loadPayrollPeople).toHaveBeenCalledTimes(1);
    expect(readiness.loadPayrollPeopleCheap).not.toHaveBeenCalled();
    readiness.loadPayrollPeople.mockClear();
    // One day earlier the pay day is 8 days away: cheap counts only, for the same period.
    clock.today = "2026-12-17";
    const list = await loadPayrollChecklist(ctx(fake.client));
    expect(readiness.loadPayrollPeople).not.toHaveBeenCalled();
    expect(readiness.loadPayrollPeopleCheap).toHaveBeenCalledWith(
      fake.client,
      ORG,
      { start: "2026-11-20", end: "2026-12-19" },
      true,
    );
    expect(list?.items.find((i) => i.key === "pay_rates")!.note).toBe("Ada Obi");
  });

  it("HR gets names (they can open People), no pay-day step and a second approver as a request with no link", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    const list = await loadPayrollChecklist(ctx(fake.client, "hr"));
    expect(list?.items.map((i) => i.key)).toEqual([
      "pay_rates",
      "bank_details",
      "rsa_pins",
      "approver",
      "run",
    ]);
    expect(list?.items.find((i) => i.key === "approver")).toMatchObject({
      title: "Ask an owner to add a Finance person or a second owner",
      done: false,
    });
    expect(list?.items.find((i) => i.key === "approver")!.href).toBeUndefined();
    expect(readiness.loadPayrollPeople).toHaveBeenCalledWith(
      fake.client,
      ORG,
      "user-1",
      "2026-11-20",
      true,
    );
  });

  it("HR's request step ticks when the company has a second approver (no names read or shown)", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadPayrollMembers.mockResolvedValue([
      { userId: "o", packs: ["owner"], confirmed: false, payrollShown: true },
      { userId: "f", packs: ["finance"], confirmed: true, payrollShown: true },
    ]);
    const list = await loadPayrollChecklist(ctx(fake.client, "hr"));
    expect(list?.items.find((i) => i.key === "approver")!.done).toBe(true);
  });

  it("reads nothing for a custom role that hides Payroll or People", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    for (const shown of [["people"], ["payroll"]]) {
      const access = { ...accessFromRole("hr"), areas: new Set(shown) as never };
      expect(await loadPayrollChecklist(ctx(fake.client, "hr", { access }))).toBeNull();
    }
    expect(fake.reads).toEqual([]);
    expect(allReads()).toEqual([]);
  });

  it("fails closed: a failed readiness or members read throws", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadPayrollPeople.mockRejectedValue(new Error("Could not read workers (XX)"));
    await expect(loadPayrollChecklist(ctx(fake.client))).rejects.toThrow();
    readiness.loadPayrollPeople.mockResolvedValue(NO_PEOPLE_GAPS);
    readiness.loadPayrollMembers.mockRejectedValue(new Error("x"));
    await expect(loadPayrollChecklist(ctx(fake.client))).rejects.toThrow();
    readiness.loadPayrollMembers.mockResolvedValue([]);
    readiness.loadPayrollState.mockRejectedValue(new Error("x"));
    await expect(loadPayrollChecklist(ctx(fake.client))).rejects.toThrow();
  });

  it("an owner and HR can't release a run between them, so the step stays open", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadPayrollMembers.mockResolvedValue([
      { userId: "o", packs: ["owner"], confirmed: false, payrollShown: true },
      { userId: "h", packs: ["hr"], confirmed: false, payrollShown: true },
    ]);
    const list = await loadPayrollChecklist(ctx(fake.client));
    expect(list?.items.find((i) => i.key === "approver")).toMatchObject({
      title: "Add a Finance person or a second owner",
      done: false,
    });
  });

  it("reads bank changes on the way only for a gap, and a failed read only drops the counts", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    await loadPayrollChecklist(ctx(fake.client));
    expect(readiness.loadBankChangesOnTheWay).not.toHaveBeenCalled();
    readiness.loadPayrollPeople.mockResolvedValue({
      ...NO_PEOPLE_GAPS,
      missingBankDetails: peopleGap(2, { people: [] }, true),
    });
    readiness.loadBankChangesOnTheWay.mockResolvedValue({ waiting: 1, onHold: 0 });
    const list = await loadPayrollChecklist(ctx(fake.client));
    expect(list?.items.find((i) => i.key === "bank_details")!.hint).toContain("1 has details");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    readiness.loadBankChangesOnTheWay.mockRejectedValue(new Error("x"));
    const without = await loadPayrollChecklist(ctx(fake.client));
    expect(without?.items.find((i) => i.key === "bank_details")!.hint).toContain("last safe day");
    quiet.mockRestore();
  });

  it("a team that can finish a run is found from the members", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    readiness.loadPayrollMembers.mockResolvedValue([
      { userId: "o", packs: ["owner"], confirmed: false, payrollShown: true },
      { userId: "f", packs: ["finance"], confirmed: true, payrollShown: true },
    ]);
    const list = await loadPayrollChecklist(ctx(fake.client));
    expect(list?.items.find((i) => i.key === "approver")!.done).toBe(true);
  });
});
