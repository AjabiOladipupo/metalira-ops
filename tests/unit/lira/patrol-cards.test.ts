/**
 * Slice L2.11 (docs/LIRA.md "What L2.11 built"): the `patrols.set_schedule` card's prepare step
 * (names to ids, the tomorrow default, refusals), its pin (Confirm refuses when the rounds or
 * checkpoints moved) and the preview's wording. The card path itself (role, area, schema, stored
 * card, Confirm) is tested in cards.test.ts; the database checks the versions again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PatrolScheduleRow } from "@/server/workforce/patrol-schedules";

import { OPS, opsLoaders } from "./ops-fixture";

const loaders = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  versions: [] as unknown[],
  today: "2026-12-04",
}));
vi.mock("@/server/capabilities/ops-card-data", async (original) => {
  const actual = await original<typeof import("@/server/capabilities/ops-card-data")>();
  const proxied: Record<string, unknown> = { ...actual };
  for (const name of ["loadSiteRefs", "loadSiteDetailById"]) {
    proxied[name] = (...args: unknown[]) =>
      (loaders.current[name] as (...a: unknown[]) => unknown)(...args);
  }
  return proxied;
});
vi.mock("@/server/workforce/patrol-data", async (original) => {
  const actual = await original<typeof import("@/server/workforce/patrol-data")>();
  return {
    ...actual,
    loadPatrolSettings: async () => ({ timeZone: "Africa/Lagos", today: loaders.today }),
  };
});
vi.mock("@/server/workforce/patrol-schedules", async (original) => {
  const actual = await original<typeof import("@/server/workforce/patrol-schedules")>();
  return { ...actual, loadPatrolSchedules: async () => loaders.versions };
});

import { accessFromRole, areaHiddenMessage } from "@/lib/access";
import { findCapability } from "@/server/capabilities/registry";
import { previewSetPatrolSchedule } from "@/server/capabilities/patrol-previews";
import { hiddenCardConfigArea } from "@/server/lira/areas";
import { isCardCapability, LIRA_CARDS } from "@/server/lira/cards";
import { PATROL_CARDS } from "@/server/lira/patrol-cards";
import { setPatrolScheduleSchema } from "@/server/workforce/patrol-schedule-schemas";

const ORG = "00000000-0000-4000-8000-000000000001";
const ctx = { supabase: {}, organisationId: ORG, userId: "u1", role: "ops_manager" } as never;
const card = PATROL_CARDS["patrols.set_schedule"]!;
const prepare = (raw: Record<string, unknown>, c: unknown = ctx) => card.prepare!(c as never, raw);

const NIGHTLY: PatrolScheduleRow = {
  id: "00000000-0000-4000-8000-0000000000e1",
  siteId: OPS.apapaC,
  createdAt: "2026-11-20T09:00:00Z",
  effectiveFrom: "2026-11-20",
  effectiveTo: null,
  daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
  startTime: "20:00",
  endTime: "04:00",
  everyMinutes: 60,
  graceMinutes: 15,
  checkpointIds: null,
};

const BASE = {
  site: "Apapa Warehouse 1",
  client: "Coastline Logistics",
  start: "10pm",
  end: "6am",
  every: "2 hours",
};

beforeEach(() => {
  loaders.current = opsLoaders();
  loaders.versions = [];
  loaders.today = "2026-12-04";
});

describe("patrols.set_schedule: the card", () => {
  it("is a manager write card on the site page's spec, with a preview, for Shifts", () => {
    const c = findCapability("patrols.set_schedule")!;
    expect(isCardCapability(c)).toBe(true);
    expect(LIRA_CARDS["patrols.set_schedule"]).toBe(card);
    expect(card.spec.module).toBe("shifts");
    expect([...c.roles].sort()).toEqual(["admin", "ops_manager", "owner", "super_admin"]);
    expect(card.spec.area).toBeNull();
    expect(card.anyArea).toEqual(["clients", "settings"]);
  });

  it("never asks the model for an id", () => {
    const keys = Object.keys((card.toolInput as unknown as { shape: object }).shape);
    for (const key of keys) expect(key).not.toMatch(/Id$|^id$|Ids$/);
    expect(Object.keys(card.refuse ?? {})).toEqual(
      expect.arrayContaining(["siteId", "checkpointIds", "effectiveTo"]),
    );
  });

  it("finds the site by name and client, starts tomorrow and reads the rule", async () => {
    expect(await prepare({ ...BASE })).toEqual({
      siteId: OPS.apapaC,
      effectiveFrom: "2026-12-05",
      days: "1,2,3,4,5,6,7",
      startTime: "22:00",
      endTime: "06:00",
      everyMinutes: "120",
      graceMinutes: "15",
      checkpointIds: "all",
    });
  });

  it("finds the checkpoints by name, any case, and keeps the person's date and days", async () => {
    const prepared = await prepare({
      ...BASE,
      from: "2026-12-06",
      days: "weekdays",
      every: "90 minutes",
      grace: "10",
      checkpoints: "main GATE and Back fence",
    });
    expect(prepared).toMatchObject({
      effectiveFrom: "2026-12-06",
      days: "1,2,3,4,5",
      everyMinutes: "90",
      graceMinutes: "10",
      checkpointIds: `${OPS.gate},${OPS.fence}`,
    });
    // The schema accepts what the card prepared.
    expect(setPatrolScheduleSchema.safeParse(prepared).success).toBe(true);
  });

  it("refuses a shared site name without a client, and names the choice", async () => {
    expect(await prepare({ ...BASE, client: undefined })).toBe(
      '2 sites are called Apapa Warehouse 1. Say which client\'s site it is, or "office" for your own office.',
    );
  });

  it("refuses a site with no checkpoints, an unknown checkpoint and a past date", async () => {
    expect(await prepare({ ...BASE, client: "Marina VI Tower" })).toBe(
      "Apapa Warehouse 1 has no checkpoints yet. Add them on the site page before setting rounds.",
    );
    expect(await prepare({ ...BASE, checkpoints: "Main gate, Roof" })).toBe(
      "Apapa Warehouse 1 has no active checkpoint called Roof.",
    );
    expect(await prepare({ ...BASE, from: "2026-12-04" })).toBe(
      "Rounds change from tomorrow at the earliest: tonight's rounds never change.",
    );
    expect(await prepare({ ...BASE, from: "next Friday" })).toBe(
      "Say the first night as a date, like 2026-12-05.",
    );
    expect(await prepare({ ...BASE, every: "often" })).toBe(
      'Say the time between rounds, like "2 hours".',
    );
    expect(await prepare({ ...BASE, start: "late" })).toBe(
      "Say when rounds start and end, like 22:00 to 06:00.",
    );
  });

  it("refuses an office for a role that can't see Settings", async () => {
    const noSettings = {
      ...(ctx as object),
      access: { ...accessFromRole("ops_manager"), areas: new Set(["clients", "attendance"]) },
    };
    expect(await prepare({ ...BASE, site: "Head office", client: "office" }, noSettings)).toBe(
      areaHiddenMessage("settings"),
    );
  });

  it("takes its area from the site: Clients for a client's site, Settings for an office", async () => {
    const only = (areas: string[]) => ({
      ...(ctx as object),
      access: { ...accessFromRole("ops_manager"), areas: new Set(areas) },
    });
    // Offered to a role that shows either part; not to one that shows neither.
    expect(hiddenCardConfigArea(card, only(["settings"]).access as never)).toBeNull();
    expect(hiddenCardConfigArea(card, only(["clients"]).access as never)).toBeNull();
    expect(hiddenCardConfigArea(card, only(["attendance"]).access as never)).toBe("clients");
    // A Settings-only role sets an office's rounds, never a client's site's.
    const office = loaders.current.loadSiteDetailById as (
      c: unknown,
      id: string,
    ) => Promise<unknown>;
    loaders.current.loadSiteDetailById = async (c: unknown, id: string) => {
      const s = (await office(c, id)) as { checkpoints: unknown[] } | null;
      if (s && id === OPS.office) {
        s.checkpoints = [{ id: OPS.store, name: "Front desk", position: 1, qrRotatedAt: null }];
      }
      return s;
    };
    expect(
      await prepare({ ...BASE, site: "Head office", client: "office" }, only(["settings"])),
    ).toMatchObject({ siteId: OPS.office, checkpointIds: "all" });
    expect(await prepare({ ...BASE }, only(["settings"]))).toBe(areaHiddenMessage("clients"));
  });

  it("pins the rounds and checkpoints: a new version or a moved checkpoint changes the pin", async () => {
    const before = await card.pin!(ctx, { siteId: OPS.apapaC } as never);
    expect(await card.pin!(ctx, { siteId: OPS.apapaC } as never)).toBe(before);
    loaders.versions = [NIGHTLY];
    const withRounds = await card.pin!(ctx, { siteId: OPS.apapaC } as never);
    expect(withRounds).not.toBe(before);
    const site = loaders.current.loadSiteDetailById as (c: unknown, id: string) => Promise<unknown>;
    loaders.current.loadSiteDetailById = async (c: unknown, id: string) => {
      const s = (await site(c, id)) as { checkpoints: { name: string }[] } | null;
      if (s) s.checkpoints = s.checkpoints.slice(1);
      return s;
    };
    expect(await card.pin!(ctx, { siteId: OPS.apapaC } as never)).not.toBe(withRounds);
  });

  it("previews the rule in words, the rounds it replaces and when they end", async () => {
    loaders.versions = [NIGHTLY];
    const data = setPatrolScheduleSchema.parse(await prepare({ ...BASE }));
    const preview = await previewSetPatrolSchedule({ ...(ctx as object), data } as never);
    expect(preview.summary).toBe(
      "Sets patrol rounds at Apapa Warehouse 1 · Coastline Logistics from 5 Dec 2026: every 2 hours, 22:00 to 06:00, every day, all checkpoints (4 rounds a night). The rounds now end on 4 Dec 2026.",
    );
    const text = JSON.stringify(preview.changes);
    expect(text).toContain("Every hour, 20:00 to 04:00");
    expect(text).toContain("All 3 active checkpoints");
    expect(text).toContain("End on 4 Dec 2026");
    // No place on the map.
    expect(JSON.stringify(preview)).not.toMatch(/6\.44|3\.36|Wharf Road/);
  });

  it("names a planned change it replaces", async () => {
    loaders.versions = [{ ...NIGHTLY, effectiveFrom: "2026-12-10" }];
    const data = setPatrolScheduleSchema.parse(await prepare({ ...BASE }));
    const preview = await previewSetPatrolSchedule({ ...(ctx as object), data } as never);
    expect(preview.changes).toContainEqual({
      label: "Planned change",
      before: "From 10 Dec 2026",
      after: "Replaced by these rounds",
    });
  });
});
