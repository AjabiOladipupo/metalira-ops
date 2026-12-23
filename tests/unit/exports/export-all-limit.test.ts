/** "Export all" on Timesheets stops at the size one response may hold, before anything is logged. */
import { expect, it, vi } from "vitest";

import { runMutation } from "@/server/identity/mutate";

vi.mock("server-only", () => ({}));
const list = vi.hoisted(() => ({ days: 0 }));
vi.mock("@/server/workforce/timesheet-bulk", async (original) => ({
  ...(await original<object>()),
  loadPeriodDays: async () => ({ timeZone: "Africa/Lagos", period: {}, days: [] }),
}));
vi.mock("@/server/workforce/timesheet-list", async (original) => ({
  ...(await original<object>()),
  daysOnTheList: async () => Array.from({ length: list.days }, () => ({})),
}));

vi.mock("@/server/exports/csv", async (original) => ({
  ...(await original<object>()),
  timesheetsCsv: () => "",
}));

const { EXPORT_ALL_LIMIT, exportTimesheetsSpec } = await import("@/server/exports/specs");

const ORG = "00000000-0000-4000-8000-000000000001";

it("says how many days fit in a file, and logs nothing when there are more", async () => {
  const rpc = vi.fn(async () => ({ data: null, error: null }));
  const run = () =>
    runMutation(
      { supabase: { rpc } as never, organisationId: ORG, userId: ORG, role: "owner" },
      exportTimesheetsSpec,
      { list: "timesheets", period: "2026-12-01", all: true, filters: "" },
    );
  list.days = EXPORT_ALL_LIMIT + 1;
  await expect(run()).rejects.toMatchObject({
    code: "invalid",
    message:
      "One file holds up to 25,000 days, and this list has 25,001. Choose fewer dates or one department, then export.",
  });
  expect(rpc).not.toHaveBeenCalled();
  list.days = EXPORT_ALL_LIMIT;
  await expect(run()).resolves.toMatchObject({ count: 25_000 });
  expect(rpc).toHaveBeenCalledTimes(1);
});
