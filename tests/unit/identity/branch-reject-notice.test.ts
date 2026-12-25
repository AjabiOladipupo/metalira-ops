/** Slice 4.3c: a day rejected from the branch Hours page tells the worker as Timesheets does. */
import { describe, expect, it, vi } from "vitest";

import { decideBranchHoursAction } from "@/server/people/branch-actions";
import { rejectedNotice } from "@/server/workforce/timesheet-approval";

const notify = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/workforce/notify", () => ({ notifyWorker: (...a: unknown[]) => notify(...a) }));
vi.mock("@/server/identity/session", () => ({
  getSession: async () => ({ branch: { organisationId: "org" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    rpc: async () => ({ data: { worker_id: "w1", work_date: "2026-11-12" }, error: null }),
  }),
}));

const form = (decision: string) => {
  const data = new FormData();
  data.set("lineId", "00000000-0000-4000-8000-000000000001");
  data.set("decision", decision);
  data.set("reason", "Left  early");
  return data;
};

describe("decideBranchHoursAction", () => {
  it("sends the same notice as rejectLineSpec, and none for an approval", async () => {
    expect(await decideBranchHoursAction(null, form("approved"))).toMatchObject({ ok: true });
    expect(notify).not.toHaveBeenCalled();
    expect(await decideBranchHoursAction(null, form("rejected"))).toMatchObject({ ok: true });
    expect(notify).toHaveBeenCalledWith("org", "w1", rejectedNotice("2026-11-12", "Left early"));
  });
});
