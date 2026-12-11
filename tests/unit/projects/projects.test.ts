import { describe, expect, it } from "vitest";

import {
  PROJECT_READERS,
  PROJECT_RUNNERS,
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  daysInclusive,
  formatMinutes,
  isProjectOverdue,
  projectCounts,
} from "@/lib/projects";
import { recordMovementSchema } from "@/server/materials/stock";
import {
  saveProjectSchema,
  setProjectMemberSchema,
  setProjectWorkSchema,
} from "@/server/projects/projects";
import { logCostSchema } from "@/server/revenue/costs";

/** Slice 8.0: projects core (docs/PHASE_8.md "What 8.0 built"). */

const CLIENT = "00000000-0000-4000-8000-0000000000c1";
const SITE = "00000000-0000-4000-8000-0000000000a1";
const PROJECT = "00000000-0000-4000-8000-0000000000b1";

describe("project roles", () => {
  it("runs projects as the database's project_runner_packs, reads with Finance too", () => {
    expect([...PROJECT_RUNNERS]).toEqual([
      "owner",
      "super_admin",
      "admin",
      "ops_manager",
      "projects",
    ]);
    expect([...PROJECT_READERS]).toEqual([...PROJECT_RUNNERS, "finance"]);
    expect(PROJECT_READERS).not.toContain("hr");
    expect(PROJECT_READERS).not.toContain("line_manager");
  });

  it("labels and tones every status", () => {
    for (const s of PROJECT_STATUSES) {
      expect(PROJECT_STATUS_LABELS[s]).toMatch(/^[A-Z][a-z ]+$/);
      expect(["done", "pending", "partial"]).toContain(PROJECT_STATUS_TONES[s]);
    }
  });
});

describe("project helpers", () => {
  const today = "2026-12-11";

  it("counts a project past its target only while it is open", () => {
    expect(isProjectOverdue({ targetDate: "2026-12-10", status: "active" }, today)).toBe(true);
    expect(isProjectOverdue({ targetDate: "2026-12-10", status: "on_hold" }, today)).toBe(true);
    expect(isProjectOverdue({ targetDate: "2026-12-11", status: "active" }, today)).toBe(false);
    expect(isProjectOverdue({ targetDate: "2026-12-10", status: "done" }, today)).toBe(false);
    expect(isProjectOverdue({ targetDate: "2026-12-10", status: "cancelled" }, today)).toBe(false);
    expect(isProjectOverdue({ targetDate: null, status: "active" }, today)).toBe(false);
  });

  it("counts the list's tiles", () => {
    expect(
      projectCounts(
        [
          { targetDate: "2026-12-01", status: "active" },
          { targetDate: null, status: "planning" },
          { targetDate: "2026-12-01", status: "done" },
          { targetDate: null, status: "cancelled" },
        ],
        today,
      ),
    ).toEqual({ total: 4, open: 2, overdue: 1, done: 1 });
  });

  it("counts days both ends and formats minutes", () => {
    expect(daysInclusive("2026-12-01", "2026-12-01")).toBe(1);
    expect(daysInclusive("2026-01-01", "2026-12-31")).toBe(365);
    expect(daysInclusive("2024-02-28", "2024-03-01")).toBe(3);
    expect(formatMinutes(0)).toBe("0 h");
    expect(formatMinutes(90)).toBe("1 h 30 min");
    expect(formatMinutes(60_000)).toBe("1,000 h");
  });
});

describe("saveProjectSchema", () => {
  const base = { name: "Lekki fit-out", kind: "physical", status: "planning" };

  it("adds a client project with a client, and an internal one without", () => {
    const client = saveProjectSchema.parse({ ...base, projectType: "client", clientId: CLIENT });
    expect(client).toMatchObject({ projectId: null, clientId: CLIENT, siteId: null });
    expect(
      saveProjectSchema.safeParse({ ...base, projectType: "internal", clientId: "" }).success,
    ).toBe(true);
  });

  it("refuses a new project without a type, a client project without a client, an internal one with one", () => {
    expect(saveProjectSchema.safeParse(base).error?.issues[0]?.path).toEqual(["projectType"]);
    expect(
      saveProjectSchema.safeParse({ ...base, projectType: "client" }).error?.issues[0]?.path,
    ).toEqual(["clientId"]);
    expect(
      saveProjectSchema.safeParse({ ...base, projectType: "internal", clientId: CLIENT }).error
        ?.issues[0]?.message,
    ).toBe("An internal project has no client.");
  });

  it("refuses a digital project with a site and a target before the start", () => {
    const digital = saveProjectSchema.safeParse({
      ...base,
      kind: "digital",
      projectType: "internal",
      siteId: SITE,
    });
    expect(digital.error?.issues[0]?.path).toEqual(["siteId"]);
    const dates = saveProjectSchema.safeParse({
      ...base,
      projectType: "internal",
      startDate: "2026-12-10",
      targetDate: "2026-12-09",
    });
    expect(dates.error?.issues[0]?.path).toEqual(["targetDate"]);
    expect(
      saveProjectSchema.safeParse({ ...base, projectType: "internal", startDate: "2026-02-30" })
        .success,
    ).toBe(false);
  });

  it("refuses unknown statuses and kinds, web addresses and personal numbers", () => {
    const ok = { ...base, projectType: "internal" };
    expect(saveProjectSchema.safeParse({ ...ok, status: "closed" }).success).toBe(false);
    expect(saveProjectSchema.safeParse({ ...ok, kind: "hybrid" }).success).toBe(false);
    expect(saveProjectSchema.safeParse({ ...ok, name: "See www.example.com" }).success).toBe(false);
    expect(
      saveProjectSchema.safeParse({ ...ok, description: "Pay 0123456789 at the bank" }).success,
    ).toBe(false);
    expect(saveProjectSchema.safeParse({ ...ok, name: "A" }).success).toBe(false);
  });

  it("edits without a type: the client and type are set once", () => {
    expect(saveProjectSchema.safeParse({ ...base, projectId: PROJECT }).success).toBe(true);
  });
});

describe("member and work schemas", () => {
  it("reads remove and untag from the forms", () => {
    expect(
      setProjectMemberSchema.parse({ projectId: PROJECT, membershipId: CLIENT, remove: "yes" })
        .remove,
    ).toBe(true);
    expect(setProjectMemberSchema.parse({ projectId: PROJECT, membershipId: CLIENT }).remove).toBe(
      false,
    );
    expect(
      setProjectWorkSchema.parse({
        projectId: PROJECT,
        from: "2026-12-01",
        to: "2026-12-11",
        untag: "no",
      }).untag,
    ).toBe(false);
  });

  it("tags at most a year of days, the last day on or after the first", () => {
    const span = (from: string, to: string) =>
      setProjectWorkSchema.safeParse({ projectId: PROJECT, from, to }).success;
    expect(span("2025-12-11", "2026-12-11")).toBe(true); // 366 days
    expect(span("2025-12-10", "2026-12-11")).toBe(false);
    expect(span("2026-12-11", "2026-12-10")).toBe(false);
  });
});

describe("project tags on costs and stock", () => {
  it("lets a cost name a project, blank meaning none", () => {
    const base = {
      categoryId: CLIENT,
      amount: "45,000",
      entryDate: "2026-12-11",
      schedule: "one_off",
      tagKind: "site",
      tagId: SITE,
      description: "Bus hire",
    };
    expect(logCostSchema.parse({ ...base, projectId: PROJECT }).projectId).toBe(PROJECT);
    expect(logCostSchema.parse({ ...base, projectId: "" }).projectId).toBeNull();
    expect(logCostSchema.parse(base).projectId).toBeNull();
  });

  it("names a project only on an issue or a return", () => {
    const base = {
      storeId: CLIENT,
      itemId: SITE,
      quantity: "2",
      movementDate: "2026-12-11",
      siteId: SITE,
      projectId: PROJECT,
    };
    expect(recordMovementSchema.safeParse({ ...base, kind: "issue" }).success).toBe(true);
    expect(recordMovementSchema.safeParse({ ...base, kind: "return" }).success).toBe(true);
    const purchase = recordMovementSchema.safeParse({
      ...base,
      kind: "purchase",
      siteId: "",
      total: "10,000",
    });
    expect(purchase.error?.issues.map((i) => i.message)).toContain(
      "Only an issue or a return names a project.",
    );
  });
});
