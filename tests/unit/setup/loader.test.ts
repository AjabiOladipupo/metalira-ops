// Slice 11.5: the checklist's reads, against a Supabase double. One row to see whether anything exists, as the person;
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
  error?: { code: string } | null;
}

/** A client double: every query on a table resolves to that table's result and is recorded. */
function fakeClient(tables: Record<string, TableResult>) {
  const reads: string[] = [];
  const from = (table: string) => {
    reads.push(table);
    const result = tables[table] ?? { rows: [] };
    const builder: Record<string, unknown> = {};
    let paged = false;
    for (const op of ["select", "eq", "neq", "is", "order", "limit"]) builder[op] = () => builder;
    builder.gt = () => {
      paged = true;
      return builder;
    };
    builder.maybeSingle = () =>
      Promise.resolve({ data: result.rows?.[0] ?? null, error: result.error ?? null });
    builder.then = (resolve: (value: unknown) => void) =>
      resolve({
        data: paged ? [] : (result.rows ?? []),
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

  it("ticks each item from whether it has a row", async () => {
    const fake = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      sites: {
        rows: [{ kind: "client", name: "Apapa Warehouse 3", address: null, geofence_set_at: null }],
      },
      workers: { rows: [{ id: "w1", worker_credentials: null, worker_invites: [] }] },
      roster_publications: { rows: [] },
      punches: { rows: [] },
      clients: { rows: [{ id: CLIENT }] },
    });
    const list = (await loadSetupChecklist(context(fake.client)))!;
    expect(list.items.map((i) => [i.key, i.done])).toEqual([
      ["company", true],
      ["site", true],
      ["people", true],
      ["needs", false],
      ["roster", false],
      ["app", false],
      ["clock_in", false],
    ]);
    expect(list.next.key).toBe("needs");
    // The first client opens the site form for it.
    expect(list.items.find((i) => i.key === "site")?.href).toBe(`/app/clients/${CLIENT}/sites/new`);
  });

  it("is null when everything is done", async () => {
    const fake = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      sites: { rows: [{ kind: "client", name: "Site", address: null, geofence_set_at: null }] },
      workers: { rows: [{ id: "w1", worker_credentials: null, worker_invites: [] }] },
      roster_publications: { rows: [{ id: "r1" }] },
      punches: { rows: [{ id: "p1" }] },
    });
    expect(await loadSetupChecklist(context(fake.client))).toBeNull();
  });

  it("reads only what the answers need (no invoices for a rostered company, contracts only to find what is unfinished)", async () => {
    const fake = fakeClient({ company_setup_answers: { rows: [ANSWERS] } });
    await loadSetupChecklist(context(fake.client));
    expect(fake.reads).not.toContain("invoices");
    // A step 13.1 names: with no open post, the contracts say which part is unfinished...
    expect(fake.reads).toContain("contracts");
    // ...and with one there is nothing to look up.
    const staffed = fakeClient({
      company_setup_answers: { rows: [ANSWERS] },
      posts: { rows: [{ id: "p" }] },
    });
    await loadSetupChecklist(context(staffed.client));
    expect(staffed.reads).not.toContain("contracts");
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
