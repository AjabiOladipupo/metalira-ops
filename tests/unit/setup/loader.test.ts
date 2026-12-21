// Slice 11.5: the checklist's reads, against a Supabase double. Counts only, as the person;
// nothing is read for a role that doesn't set a company up, and a failed read throws (Home shows
// nothing then).
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { planSetup } from "@/lib/setup/answers";
import { loadSetupChecklist } from "@/server/setup/checklist";
import type { Database } from "@/types/db";

const ORG = "a0000000-0000-4000-8000-000000000001";
const CLIENT = "c0000000-0000-4000-8000-000000000001";

interface TableResult {
  rows?: unknown[];
  count?: number | null;
  error?: { code: string } | null;
}

/** A client double: every query on a table resolves to that table's result and is recorded. */
function fakeClient(tables: Record<string, TableResult>) {
  const reads: string[] = [];
  const from = (table: string) => {
    reads.push(table);
    const result = tables[table] ?? { rows: [], count: 0 };
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "eq", "neq", "order", "limit"]) builder[op] = () => builder;
    builder.maybeSingle = () =>
      Promise.resolve({ data: result.rows?.[0] ?? null, error: result.error ?? null });
    builder.then = (resolve: (value: unknown) => void) =>
      resolve({
        data: result.rows ?? [],
        count: result.count ?? result.rows?.length ?? 0,
        error: result.error ?? null,
      });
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

function context(
  client: SupabaseClient<Database>,
  role: Parameters<typeof accessFromRole>[0] = "owner",
) {
  const answers = {
    industry: "security",
    staffBand: "11_50",
    sendsInvoices: true,
    runsPayroll: true,
  } as const;
  return {
    supabase: client,
    organisationId: ORG,
    userId: "user-1",
    access: accessFromRole(role),
    modules: planSetup(answers).modules,
  };
}

describe("loadSetupChecklist", () => {
  it("reads nothing for a role that doesn't set a company up", async () => {
    for (const role of ["hr", "finance", "ops_manager", "line_manager"] as const) {
      const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
      expect(await loadSetupChecklist(context(fake.client, role))).toBeNull();
      expect(fake.reads).toEqual([]);
    }
  });

  it("is null for a company that never answered the questions", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [] } });
    expect(await loadSetupChecklist(context(fake.client))).toBeNull();
    expect(fake.reads).toEqual(["company_setup_answers"]);
  });

  it("is null once the person hid it, without counting anything", async () => {
    const fake = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      setup_checklist_dismissals: { rows: [{ id: "d1" }] },
    });
    expect(await loadSetupChecklist(context(fake.client))).toBeNull();
    expect(fake.reads).toEqual(["company_setup_answers", "setup_checklist_dismissals"]);
  });

  it("ticks each item from its own count", async () => {
    const fake = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      sites: {
        rows: [{ kind: "client", name: "Apapa Warehouse 3", address: null, geofence_set_at: null }],
      },
      workers: { count: 12 },
      roster_publications: { count: 0 },
      punches: { count: 0 },
      clients: { rows: [{ id: CLIENT }], count: 1 },
    });
    const list = (await loadSetupChecklist(context(fake.client)))!;
    expect(list.items.map((i) => [i.key, i.done])).toEqual([
      ["company", true],
      ["site", true],
      ["people", true],
      ["roster", false],
      ["clock_in", false],
    ]);
    expect(list.next.key).toBe("roster");
    // The first client opens the site form for it.
    expect(list.items.find((i) => i.key === "site")?.href).toBe(`/app/clients/${CLIENT}/sites/new`);
  });

  it("is null when everything is done", async () => {
    const fake = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      sites: { rows: [{ kind: "client", name: "Site", address: null, geofence_set_at: null }] },
      workers: { count: 3 },
      roster_publications: { count: 1 },
      punches: { count: 4 },
    });
    expect(await loadSetupChecklist(context(fake.client))).toBeNull();
  });

  it("reads only what the answers need (no invoices for a rostered company)", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    await loadSetupChecklist(context(fake.client));
    expect(fake.reads).not.toContain("invoices");
    expect(fake.reads).not.toContain("contracts");
  });

  it("throws when a read fails, so Home can show nothing", async () => {
    const fake = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      workers: { error: { code: "XX000" } },
    });
    await expect(loadSetupChecklist(context(fake.client))).rejects.toThrow(/workers/);
  });

  it("throws when the answers can't be read", async () => {
    const fake = fakeClient({ company_setup_answers: { error: { code: "XX000" } } });
    await expect(loadSetupChecklist(context(fake.client))).rejects.toThrow(/setup answers/);
  });
});
