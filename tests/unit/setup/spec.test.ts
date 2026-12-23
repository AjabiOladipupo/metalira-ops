// Slice 11.5: the first-day screen's and the checklist's specs: roles before the database, input
// checks, what is written and what a refusal says.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { ManagerRole } from "@/lib/roles";
import { MutationError, runMutation, type MutationContext } from "@/server/identity/mutate";
import {
  dismissBillChecklistSpec,
  dismissPayrollChecklistSpec,
  dismissSetupChecklistSpec,
  saveSetupAnswersSpec,
} from "@/server/setup/answers";
import type { Database } from "@/types/db";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));

const ORG = "a0000000-0000-4000-8000-000000000001";

type RpcResult = { data: unknown; error: { code: string; message: string } | null };

/** A Supabase client double: records the rpc call and every table it is asked for. */
function fakeClient({
  rpc = {
    data: {
      business_type: "workforce",
      shifts: true,
      people: true,
      payroll: true,
      billing: true,
      projects: true,
    },
    error: null,
  },
}: { rpc?: RpcResult } = {}) {
  const rpcFn = vi.fn().mockResolvedValue(rpc);
  const from = vi.fn();
  const client = { rpc: rpcFn, from };
  return { client: client as unknown as SupabaseClient<Database>, rpc: rpcFn, from };
}

function ctx(role: ManagerRole, client: SupabaseClient<Database>): MutationContext {
  return { supabase: client, userId: "user-1", organisationId: ORG, role };
}

const ANSWERS = {
  companyName: "Adebayo Facility Services",
  headOfficeState: "Lagos",
  industry: "security",
  staffBand: "11_50",
  clients: "invoice",
  runsPayroll: "no",
};

describe("the first-day answers", () => {
  it.each(["hr", "finance", "ops_manager", "line_manager"] as ManagerRole[])(
    "%s is refused before anything is read or written",
    async (role) => {
      const fake = fakeClient();
      const error = await runMutation(ctx(role, fake.client), saveSetupAnswersSpec, ANSWERS).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(MutationError);
      expect(error).toMatchObject({ code: "forbidden" });
      expect(fake.from).not.toHaveBeenCalled();
      expect(fake.rpc).not.toHaveBeenCalled();
    },
  );

  it.each(["owner", "super_admin", "admin"] as ManagerRole[])(
    "%s saves the answers through save_setup_answers",
    async (role) => {
      const fake = fakeClient({
        rpc: {
          data: {
            business_type: "workforce",
            shifts: true,
            people: true,
            payroll: false,
            billing: true,
            projects: false,
          },
          error: null,
        },
      });
      const result = await runMutation(ctx(role, fake.client), saveSetupAnswersSpec, ANSWERS);
      expect(fake.rpc).toHaveBeenCalledWith("save_setup_answers", {
        p_organisation_id: ORG,
        p_company_name: "Adebayo Facility Services",
        p_head_office_state: "Lagos",
        p_industry: "security",
        p_staff_band: "11_50",
        p_sends_invoices: true,
        p_runs_payroll: false,
        p_has_clients: true,
      });
      // The database's answer is what the app reports, not a guess.
      expect(result.plan).toEqual({
        businessType: "workforce",
        modules: { shifts: true, people: true, payroll: false },
        sections: { billing: true, projects: false },
      });
      // One call writes everything, name and head office state included: no separate update.
      expect(fake.from).not.toHaveBeenCalled();
    },
  );

  it("refuses answers that aren't one of the choices, naming the field, and writes nothing", async () => {
    for (const [field, value, message] of [
      ["industry", "mining", "Choose what kind of organisation you are"],
      ["staffBand", "1000", "Choose how many staff you have"],
      ["clients", "", "Choose one of the three answers"],
      ["runsPayroll", "maybe", "Answer yes or no"],
      ["headOfficeState", "Atlantis", "Choose the head office state"],
    ] as const) {
      const fake = fakeClient();
      const error = (await runMutation(ctx("owner", fake.client), saveSetupAnswersSpec, {
        ...ANSWERS,
        [field]: value,
      }).catch((e: unknown) => e)) as MutationError;
      expect(error, field).toBeInstanceOf(MutationError);
      expect(error.code).toBe("invalid");
      expect(error.fieldErrors[field], field).toBe(message);
      expect(fake.rpc).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["sites", true, false],
    ["no", false, false],
  ] as const)("sends the answer %s as its two facts", async (clients, hasClients, invoices) => {
    const fake = fakeClient();
    await runMutation(ctx("owner", fake.client), saveSetupAnswersSpec, { ...ANSWERS, clients });
    expect(fake.rpc).toHaveBeenCalledWith(
      "save_setup_answers",
      expect.objectContaining({ p_has_clients: hasClients, p_sends_invoices: invoices }),
    );
  });

  it("says what is in the way when billing can't go off, under the question that asked", async () => {
    const counted =
      "Clients and billing can't be switched off yet. 1 contract is active. End it first.";
    for (const [code, message, says] of [
      ["MLSW1", counted, counted],
      ["MLSW2", "Some work or money is still waiting.", "already has work or money waiting"],
    ] as const) {
      const fake = fakeClient({ rpc: { data: null, error: { code, message } } });
      const error = (await runMutation(ctx("owner", fake.client), saveSetupAnswersSpec, {
        ...ANSWERS,
        clients: "no",
      }).catch((e: unknown) => e)) as MutationError;
      expect(error.code, code).toBe("invalid");
      expect(error.message).toContain(says);
      expect(error.message).toContain("Settings, App and features, under Modules");
      expect(error.fieldErrors.clients).toBeTruthy();
    }
  });

  it("refuses a company name with a web address", async () => {
    const fake = fakeClient();
    const error = (await runMutation(ctx("owner", fake.client), saveSetupAnswersSpec, {
      ...ANSWERS,
      companyName: "Visit www.example.test",
    }).catch((e: unknown) => e)) as MutationError;
    expect(error.code).toBe("invalid");
    expect(error.fieldErrors.companyName).toMatch(/web address/);
  });

  it("says in plain words that the questions are answered once", async () => {
    const fake = fakeClient({
      rpc: {
        data: null,
        error: {
          code: "MLSQ5",
          message: "The setup questions are answered once, on the first day.",
        },
      },
    });
    const error = (await runMutation(
      ctx("owner", fake.client),
      saveSetupAnswersSpec,
      ANSWERS,
    ).catch((e: unknown) => e)) as MutationError;
    expect(error).toBeInstanceOf(MutationError);
    expect(error.code).toBe("invalid");
    expect(error.message).toContain("answered once, on the first day");
    expect(error.message).toContain("Settings");
  });

  it("is forbidden when the database says the role may not", async () => {
    for (const code of ["42501", "MLSQ1"]) {
      const fake = fakeClient({ rpc: { data: null, error: { code, message: "no" } } });
      const error = (await runMutation(
        ctx("admin", fake.client),
        saveSetupAnswersSpec,
        ANSWERS,
      ).catch((e: unknown) => e)) as MutationError;
      expect(error.code, code).toBe("forbidden");
    }
  });
});

describe("hiding the checklist", () => {
  it.each(["hr", "finance", "ops_manager", "line_manager"] as ManagerRole[])(
    "%s is refused",
    async (role) => {
      const fake = fakeClient();
      const error = await runMutation(ctx(role, fake.client), dismissSetupChecklistSpec, {}).catch(
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ code: "forbidden" });
      expect(fake.rpc).not.toHaveBeenCalled();
    },
  );

  it("calls dismiss_setup_checklist for the active company", async () => {
    const fake = fakeClient({ rpc: { data: { dismissed: true, already: false }, error: null } });
    const result = await runMutation(ctx("owner", fake.client), dismissSetupChecklistSpec, {});
    expect(fake.rpc).toHaveBeenCalledWith("dismiss_setup_checklist", { p_organisation_id: ORG });
    expect(result).toEqual({ already: false });
  });
});

describe("hiding Get ready to bill and Get ready for payroll (slice 11.7)", () => {
  it.each(["hr", "ops_manager", "line_manager"] as ManagerRole[])(
    "%s may not hide Get ready to bill",
    async (role) => {
      const fake = fakeClient();
      const error = await runMutation(ctx(role, fake.client), dismissBillChecklistSpec, {}).catch(
        (e: unknown) => e,
      );
      expect(error).toMatchObject({ code: "forbidden" });
      expect(fake.rpc).not.toHaveBeenCalled();
    },
  );

  it.each(["admin", "finance", "ops_manager", "line_manager"] as ManagerRole[])(
    "%s may not hide Get ready for payroll",
    async (role) => {
      const fake = fakeClient();
      const error = await runMutation(
        ctx(role, fake.client),
        dismissPayrollChecklistSpec,
        {},
      ).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: "forbidden" });
      expect(fake.rpc).not.toHaveBeenCalled();
    },
  );

  it.each(["owner", "super_admin", "admin", "finance"] as ManagerRole[])(
    "%s hides Get ready to bill through dismiss_company_checklist",
    async (role) => {
      const fake = fakeClient({ rpc: { data: { dismissed: true, already: false }, error: null } });
      const result = await runMutation(ctx(role, fake.client), dismissBillChecklistSpec, {});
      expect(fake.rpc).toHaveBeenCalledWith("dismiss_company_checklist", {
        p_organisation_id: ORG,
        p_checklist_key: "bill",
      });
      expect(result).toEqual({ already: false });
    },
  );

  it.each(["owner", "super_admin", "hr"] as ManagerRole[])(
    "%s hides Get ready for payroll through dismiss_company_checklist",
    async (role) => {
      const fake = fakeClient({ rpc: { data: { dismissed: true, already: true }, error: null } });
      const result = await runMutation(ctx(role, fake.client), dismissPayrollChecklistSpec, {});
      expect(fake.rpc).toHaveBeenCalledWith("dismiss_company_checklist", {
        p_organisation_id: ORG,
        p_checklist_key: "payroll",
      });
      expect(result).toEqual({ already: true });
    },
  );

  it("each is its own part of the app: Invoices for bill, Payroll for payroll", () => {
    expect(dismissBillChecklistSpec.area).toBe("invoices");
    expect(dismissPayrollChecklistSpec.area).toBe("payroll");
  });

  it("is forbidden when the database says the role may not, in plain words", async () => {
    for (const code of ["42501", "MLSQA"]) {
      const fake = fakeClient({ rpc: { data: null, error: { code, message: "no" } } });
      const error = (await runMutation(
        ctx("owner", fake.client),
        dismissBillChecklistSpec,
        {},
      ).catch((e: unknown) => e)) as MutationError;
      expect(error.code, code).toBe("forbidden");
    }
  });
});
