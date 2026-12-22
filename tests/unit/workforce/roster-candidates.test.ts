/**
 * Slice HO.2: a line manager rostering their team at an office (scope "team") is offered their
 * reportees, read through public.my_reportees. A line manager doesn't read public.workers (slice
 * 4.0), so reading it gave them nobody to assign; a finance user who line-manages reads every
 * worker there but may only roster their own team.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { loadRosterCandidates, loadRosterWeek } from "@/server/workforce/roster-data";
import type { Database } from "@/types/db";

const reportee = {
  id: "w-bisi",
  staff_id: "OF-1",
  first_name: "Bisi",
  last_name: "Adeyemi",
  phone: null,
  email: null,
  job_title: null,
  department_id: null,
  department_name: null,
  employment_type: "permanent",
  status: "active",
  start_date: "2025-01-06",
  end_date: null,
  line_manager_worker_id: null,
  line_manager_membership_id: "m-lm",
  line_manager_name: null,
  usual_work_days: null,
  supervisor_clock_in: false,
  site_ids: ["office-1"],
  site_names: ["Head office"],
};
const leaver = { ...reportee, id: "w-gone", first_name: "Gone", end_date: "2026-11-01" };
const everyone = [
  {
    id: "w-bisi",
    staff_id: "OF-1",
    first_name: "Bisi",
    last_name: "Adeyemi",
    start_date: "2025-01-06",
    end_date: null,
    status: "active",
  },
  {
    id: "w-chidi",
    staff_id: "OF-2",
    first_name: "Chidi",
    last_name: "Nwosu",
    start_date: "2025-01-06",
    end_date: null,
    status: "active",
  },
];

/** A client whose every query chain resolves to `tables[table]` and every rpc to `rpcs[name]`. */
function client(tables: Record<string, unknown[]>, rpcs: Record<string, unknown[]>) {
  const read: string[] = [];
  const called: string[] = [];
  const chain = (table: string): unknown => {
    const result = { data: tables[table] ?? [], error: null };
    const proxy: unknown = new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === "then") {
            return (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
          }
          return () => proxy;
        },
      },
    );
    return proxy;
  };
  const supabase = {
    from: (table: string) => {
      read.push(table);
      return chain(table);
    },
    rpc: (name: string) => {
      called.push(name);
      const page = (data: unknown[]) => Promise.resolve({ data, error: null });
      const all = rpcs[name] ?? [];
      return Object.assign(page(all), {
        range: (from: number, to: number) => page(all.slice(from, to + 1)),
      });
    },
  } as unknown as SupabaseClient<Database>;
  return { supabase, read, called };
}

describe("loadRosterCandidates", () => {
  it("offers a line manager at their team's office their reportees, never reading workers", async () => {
    const { supabase, read, called } = client(
      { workers: everyone },
      { my_reportees: [reportee, leaver] },
    );
    const candidates = await loadRosterCandidates(supabase, "org", "2026-12-07", {
      id: "office-1",
      kind: "office",
      scope: "team",
    });
    expect(candidates.workers.map((w) => w.id)).toEqual(["w-bisi"]);
    expect(candidates.workers[0]).toMatchObject({ firstName: "Bisi", staffId: "OF-1" });
    expect(called).toContain("my_reportees");
    expect(read).not.toContain("workers");
  });

  it("offers everyone employed that week at a site rostered for all, as before", async () => {
    const { supabase, read, called } = client({ workers: everyone }, {});
    const candidates = await loadRosterCandidates(supabase, "org", "2026-12-07", {
      id: "office-1",
      kind: "office",
      scope: "office",
    });
    expect(candidates.workers.map((w) => w.id).sort()).toEqual(["w-bisi", "w-chidi"]);
    expect(read).toContain("workers");
    expect(called).not.toContain("my_reportees");
  });
});

describe("people who don't clock in (slice 12.9)", () => {
  const off = (worker_id: string, from_date: string, to_date: string) => ({
    worker_id,
    from_date,
    to_date,
  });

  it("aren't offered when off all week, and carry their days when off for part of it", async () => {
    const { supabase } = client(
      { workers: everyone },
      {
        attendance_off_people: [
          off("w-bisi", "2026-12-07", "2026-12-13"),
          off("w-chidi", "2026-12-10", "2026-12-13"),
        ],
      },
    );
    const candidates = await loadRosterCandidates(supabase, "org", "2026-12-07", {
      id: "office-1",
      kind: "office",
      scope: "office",
    });
    expect(candidates.workers.map((w) => [w.id, w.attendanceOff])).toEqual([
      ["w-chidi", [{ from: "2026-12-10", to: "2026-12-13" }]],
    ]);
  });
});

describe("loadRosterWeek", () => {
  const OFFICE = "6b3c1f0e-8a2d-4f6b-9c1e-2d3f4a5b6c7d";
  const assignment = {
    id: "a-1",
    shift_id: "s-1",
    worker_id: "w-bisi",
    site_id: OFFICE,
    shift_date: "2026-12-07",
    starts_at: "2026-12-07T07:00:00Z",
    ends_at: "2026-12-07T16:00:00Z",
  };
  const required = [
    {
      requirement_id: "r-1",
      post_id: "p-1",
      site_id: OFFICE,
      contract_id: null,
      post_name: "Front desk",
      role: "Front desk",
      band: "standard",
      shift_date: "2026-12-07",
      starts_at: "2026-12-07T07:00:00Z",
      ends_at: "2026-12-07T16:00:00Z",
      required_count: 1,
    },
  ];

  it("names a line manager's reportee on their shift, though workers gives them nothing", async () => {
    const { supabase, called } = client(
      { shift_assignments: [assignment], shifts: [{ id: "s-1", post_id: "p-1" }], workers: [] },
      { my_reportees: [reportee], required_shifts: required },
    );
    const data = await loadRosterWeek(supabase, "org", OFFICE, "2026-12-07", "Africa/Lagos");
    expect(called).toContain("my_reportees");
    expect(JSON.stringify(data.week)).toContain("Bisi Adeyemi");
    expect(JSON.stringify(data.week)).not.toContain('"Employee"');
  });

  it("reads no reportees when workers names everyone", async () => {
    const { supabase, called } = client(
      {
        shift_assignments: [assignment],
        shifts: [{ id: "s-1", post_id: "p-1" }],
        workers: [{ id: "w-bisi", staff_id: "OF-1", first_name: "Bisi", last_name: "Adeyemi" }],
      },
      { required_shifts: required },
    );
    const data = await loadRosterWeek(supabase, "org", OFFICE, "2026-12-07", "Africa/Lagos");
    expect(JSON.stringify(data.week)).toContain("Bisi Adeyemi");
    expect(called).not.toContain("my_reportees");
  });
});
