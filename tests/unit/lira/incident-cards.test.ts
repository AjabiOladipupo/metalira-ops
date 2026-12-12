/**
 * Slice L2.17 (docs/LIRA.md "What L2.17 built"): the `incidents.log` card's prepare step (names to
 * ids, "when" in words, refusals), its pin, the email it starts for a high one, and the
 * `incidents.summary` read's tags. The card path itself (role, area, schema, stored card, Confirm)
 * is tested in cards.test.ts; the database checks the site, kind and time again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OPS, opsLoaders } from "./ops-fixture";

const loaders = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  kinds: [] as { id: string; name: string; status: "active" | "archived" }[],
  notified: [] as [string, string][],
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
vi.mock("@/server/workforce/incidents-data", async (original) => {
  const actual = await original<typeof import("@/server/workforce/incidents-data")>();
  return { ...actual, loadIncidentKinds: async () => loaders.kinds };
});
vi.mock("@/server/workforce/incidents", async (original) => {
  const actual = await original<typeof import("@/server/workforce/incidents")>();
  return { ...actual, incidentTimeZone: async () => "Africa/Lagos" };
});
vi.mock("@/server/workforce/incident-notify", () => ({
  notifyHighIncident: async (org: string, id: string) => {
    loaders.notified.push([org, id]);
    return 1;
  },
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => unknown) => void fn(),
}));

import { findCapability } from "@/server/capabilities/registry";
import { LIRA_LINKS } from "@/server/lira/links";
import { LIRA_READ_AREAS } from "@/server/lira/areas";
import { isCardCapability, LIRA_CARDS } from "@/server/lira/cards";
import { INCIDENT_CARDS } from "@/server/lira/incident-cards";
import { logIncidentSchema } from "@/server/workforce/incidents";

const ORG = "00000000-0000-4000-8000-000000000001";
const SECURITY = "00000000-0000-4000-8000-0000000017a1";
const SAFETY = "00000000-0000-4000-8000-0000000017a2";
const OLD = "00000000-0000-4000-8000-0000000017a3";
const ctx = { supabase: {}, organisationId: ORG, userId: "u1", role: "ops_manager" } as never;
const card = INCIDENT_CARDS["incidents.log"]!;
const prepare = (raw: Record<string, unknown>) => card.prepare!(ctx, raw);

const BASE = {
  site: "Apapa Warehouse 1",
  client: "Coastline Logistics",
  when: "2026-06-03 23:40",
  kind: "Security",
  severity: "high",
  title: "Side gate forced",
  description: "The side gate chain was cut.",
};

beforeEach(() => {
  loaders.current = opsLoaders();
  loaders.kinds = [
    { id: SECURITY, name: "Security", status: "active" },
    { id: SAFETY, name: "Safety", status: "active" },
    { id: OLD, name: "Old kind", status: "archived" },
  ];
  loaders.notified = [];
});

describe("incidents.log: the card", () => {
  it("is a manager write card on the Incidents page's spec, in Attendance, for Shifts", () => {
    const c = findCapability("incidents.log")!;
    expect(isCardCapability(c)).toBe(true);
    expect(LIRA_CARDS["incidents.log"]).toBe(card);
    expect(card.spec.module).toBe("shifts");
    expect(card.spec.area).toBe("attendance");
    // Every manager role: RLS and the database keep anyone but owner, admin and ops manager
    // to their team's sites.
    expect([...c.roles].sort()).toEqual(
      ["admin", "finance", "hr", "line_manager", "ops_manager", "owner", "super_admin"].sort(),
    );
    // The screen's own form and the worker app's actions are never Lira's.
    for (const name of [
      "incidents.log_screen",
      "incidents.add_note",
      "incidents.add_kind",
      "incidents.update_kind",
      "incidents.photo_link",
      "me.report_incident",
      "me.incident_photo",
      "me.incident_context",
    ]) {
      expect(findCapability(name)?.agent, name).toBe(false);
    }
  });

  it("never asks the model for an id, and never shares with a client", () => {
    const keys = Object.keys((card.toolInput as unknown as { shape: object }).shape);
    for (const key of keys) expect(key).not.toMatch(/Id$|^id$|Ids$/);
    expect(keys).not.toContain("clientVisible");
    expect(Object.keys(card.refuse ?? {})).toEqual(
      expect.arrayContaining(["siteId", "kindId", "occurredAt", "clientVisible", "clientSummary"]),
    );
  });

  it("finds the site and kind by name, any case, and reads the time in company time", async () => {
    const prepared = await prepare({ ...BASE, kind: "security" });
    expect(prepared).toEqual({
      siteId: OPS.apapaC,
      occurredAt: "2026-06-03T23:40",
      kindId: SECURITY,
      severity: "high",
      title: "Side gate forced",
      description: "The side gate chain was cut.",
    });
    expect(logIncidentSchema.safeParse(prepared).success).toBe(true);
  });

  it("refuses a shared site name without a client, an archived kind and a future time", async () => {
    expect(await prepare({ ...BASE, client: undefined })).toMatch(/^2 sites are called/);
    expect(await prepare({ ...BASE, kind: "Old kind" })).toBe(
      "There's no incident kind called Old kind. The kinds are Security, Safety.",
    );
    expect(await prepare({ ...BASE, kind: "" })).toBe("Say what kind of incident it is.");
    expect(await prepare({ ...BASE, when: "2999-01-01 08:00" })).toMatch(/^Say when it happened/);
    expect(await prepare({ ...BASE, when: "last month" })).toMatch(/^Say when it happened/);
  });

  it("leaves the words to the schema: a phone number is refused there", async () => {
    const prepared = await prepare({ ...BASE, description: "Call 08031234567" });
    expect(typeof prepared).toBe("object");
    expect(logIncidentSchema.safeParse(prepared).success).toBe(false);
  });

  it("pins the site and kind: an archived kind or a renamed site changes the pin", async () => {
    const data = { siteId: OPS.apapaC, kindId: SECURITY };
    const db = (status: string) => ({
      from: () => {
        const b: Record<string, unknown> = {};
        for (const m of ["select", "eq"]) b[m] = () => b;
        b.maybeSingle = async () => ({
          data: { id: SECURITY, name: "Security", status },
          error: null,
        });
        return b;
      },
    });
    const pinCtx = (status: string) => ({ supabase: db(status), organisationId: ORG }) as never;
    const before = await card.pin!(pinCtx("active"), data);
    expect(await card.pin!(pinCtx("active"), data)).toBe(before);
    expect(await card.pin!(pinCtx("archived"), data)).not.toBe(before);
  });

  it("emails the ops managers after Confirm for a high one only", async () => {
    const session = { userId: "u1", organisationId: ORG, role: "ops_manager" } as never;
    expect(await card.follow!({ id: "i-high", severity: "high" }, session)).toBe(
      "Ops managers get one email about it.",
    );
    expect(await card.follow!({ id: "i-low", severity: "low" }, session)).toBe(null);
    expect(loaders.notified).toEqual([[ORG, "i-high"]]);
  });

  it("links to the new incident when done", () => {
    expect(card.done({ id: "abc" }, {}).link).toEqual({
      href: "/app/incidents/abc",
      label: "Open the incident",
    });
  });
});

describe("incidents.summary: the read", () => {
  it("is tagged Attendance, links to Incidents, and asks for names, not ids", () => {
    const c = findCapability("incidents.summary")!;
    expect(c.kind).toBe("read");
    expect(c.agent).toBe(true);
    expect(LIRA_READ_AREAS["incidents.summary"]).toEqual(["attendance"]);
    expect(LIRA_LINKS["incidents.summary"]?.href).toBe("/app/incidents");
    const keys = Object.keys((c.input as unknown as { shape: object }).shape);
    expect(keys.sort()).toEqual(["days", "site"]);
  });
});
