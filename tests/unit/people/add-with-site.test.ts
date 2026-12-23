import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Slice 13.5: the Add form puts the new person at the site chosen, through the mapping panel's own
 * save. A site that isn't offered is refused before anyone is added; a refusal after that is told on
 * their page, because the form would add them a second time.
 */

const ORG = "a0000000-0000-4000-8000-000000000001";
const WORKER = "b0000000-0000-4000-8000-000000000002";
const SITE = "c0000000-0000-4000-8000-000000000003";
const DEPARTMENT = "d0000000-0000-4000-8000-000000000004";
const MANAGER = "e0000000-0000-4000-8000-000000000005";

const { createWorker, saveMapping, after } = vi.hoisted(() => ({
  createWorker: vi.fn(),
  saveMapping: vi.fn(),
  after: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: vi.fn(async () => ({})) }));
vi.mock("@/server/identity/session", async (original) => ({
  ...(await original<typeof import("@/server/identity/session")>()),
  getSession: vi.fn(async () => ({ active: { organisationId: ORG } })),
}));
vi.mock("@/server/people/workers", async (original) => ({
  ...(await original<typeof import("@/server/people/workers")>()),
  createWorker,
}));
vi.mock("@/server/people/mapping", async (original) => ({
  ...(await original<typeof import("@/server/people/mapping")>()),
  saveMapping,
}));
vi.mock("@/server/people/people-data", async (original) => ({
  ...(await original<typeof import("@/server/people/people-data")>()),
  loadMappingTargets: vi.fn(async () => ({
    sites: [{ value: SITE, label: "Ikeja", office: true }],
    projects: [],
  })),
}));

import { MutationError } from "@/server/identity/mutate";
import { createWorkerAction } from "@/server/people/actions";

function form(values: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}
const typed = {
  firstName: "Ada",
  lastName: "Obi",
  startDate: "2026-01-05",
  departmentId: DEPARTMENT,
  lineManager: `m:${MANAGER}`,
};
const saved = { changed: true, after: { lineManager: { id: MANAGER } } };

beforeEach(() => {
  vi.clearAllMocks();
  createWorker.mockResolvedValue({ id: WORKER, bankDetailsPending: false });
  saveMapping.mockResolvedValue(saved);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("adding someone at a site", () => {
  it("adds them, then saves the site with the department and line manager they were given", async () => {
    await expect(createWorkerAction(null, form({ ...typed, siteId: SITE }))).rejects.toThrow(
      `redirect:/app/people/${WORKER}`,
    );
    expect(createWorker.mock.calls[0]![0]).not.toHaveProperty("siteId");
    expect(saveMapping).toHaveBeenCalledExactlyOnceWith({
      workerId: WORKER,
      siteId: SITE,
      departmentId: DEPARTMENT,
      lineManagerWorkerId: null,
      lineManagerMembershipId: MANAGER,
    });
    // The line manager is told, as from the mapping panel.
    expect(after).toHaveBeenCalledOnce();
  });

  it("maps nobody when no site is chosen", async () => {
    await expect(createWorkerAction(null, form({ ...typed, siteId: "" }))).rejects.toThrow(
      new RegExp(`redirect:/app/people/${WORKER}$`),
    );
    expect(saveMapping).not.toHaveBeenCalled();
  });

  it("refuses a site that isn't offered before adding anyone, keeping what was typed", async () => {
    const state = await createWorkerAction(null, form({ ...typed, siteId: ORG }));
    expect(state).toMatchObject({
      ok: false,
      fieldErrors: { siteId: "Choose a place from the list." },
      values: { firstName: "Ada", siteId: ORG },
    });
    expect(createWorker).not.toHaveBeenCalled();
  });

  it("keeps the site chosen when the person is refused", async () => {
    createWorker.mockRejectedValue(new MutationError("invalid", "Check the form", { phone: "No" }));
    const state = await createWorkerAction(null, form({ ...typed, siteId: SITE }));
    expect(state).toMatchObject({ ok: false, values: { siteId: SITE } });
    expect(saveMapping).not.toHaveBeenCalled();
  });

  it.each([
    [new MutationError("invalid", "Paid by the day", {}, { cause: { code: "MLTG2" } }), "clocking"],
    [new MutationError("invalid", "Archived", { siteId: "Archived" }), "refused"],
    [new Error("network"), "refused"],
  ])("says on their page that the site wasn't saved: %s", async (error, reason) => {
    saveMapping.mockRejectedValue(error);
    await expect(createWorkerAction(null, form({ ...typed, siteId: SITE }))).rejects.toThrow(
      `redirect:/app/people/${WORKER}?place=${reason}`,
    );
  });
});
