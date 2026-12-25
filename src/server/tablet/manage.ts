import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { ManagerRole } from "@/lib/roles";
import type { Database } from "@/types/db";

import { codeHash, newCode } from "./keys";

/**
 * The manager's side of the shared clock-in tablet (slice 3.4): the company's switch, adding a tablet to a
 * site, switching one off, and what tablets did. Each change is one SQL function run as the signed-in
 * person, which checks them again. A tablet's secret is never readable here.
 */

type Client = SupabaseClient<Database>;

export const TABLET_SWITCHERS: readonly ManagerRole[] = ["owner", "super_admin", "admin"];
export const TABLET_MANAGERS: readonly ManagerRole[] = [...TABLET_SWITCHERS, "ops_manager"];
export const TABLET_READERS: readonly ManagerRole[] = [...TABLET_MANAGERS, "hr"];

export function fromTabletDbError(error: PostgrestError): never {
  if (/^MLTB[0-9]$/.test(error.code)) throw new MutationError("invalid", error.message);
  if (error.code === "42501" || error.code === "MLAR1" || error.code === "MLSU1") {
    throw new MutationError("forbidden", error.message);
  }
  throw new Error(`Database refused the tablet change (${error.code})`);
}

export const tabletSwitchSchema = z.object({ enabled: z.enum(["on"]).optional() });

export const tabletSwitchSpec: MutationSpec<typeof tabletSwitchSchema, { enabled: boolean }> = {
  area: "attendance",
  module: "shifts",
  schema: tabletSwitchSchema,
  roles: TABLET_SWITCHERS,
  run: async ({ supabase, organisationId, data }) => {
    const enabled = data.enabled === "on";
    const { error } = await supabase.rpc("set_tablet_clock_in", {
      p_organisation_id: organisationId,
      p_enabled: enabled,
    });
    if (error) fromTabletDbError(error);
    return { enabled };
  },
};

export const addTabletSchema = z.object({
  siteId: z.uuid("Choose a site."),
  name: z
    .string()
    .trim()
    .min(1, "Name the tablet, for example Gate tablet.")
    .max(60, "Keep the name to 60 characters."),
});

export const addTabletSpec: MutationSpec<typeof addTabletSchema, { code: string; id: string }> = {
  area: "attendance",
  module: "shifts",
  schema: addTabletSchema,
  roles: TABLET_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const code = newCode();
    const { data: id, error } = await supabase.rpc("add_tablet", {
      p_organisation_id: organisationId,
      p_site_id: data.siteId,
      p_name: data.name,
      p_code_hash: codeHash(code),
    });
    if (error) fromTabletDbError(error);
    return { code, id: String(id) };
  },
};

export const switchOffTabletSchema = z.object({ deviceId: z.uuid() });

export const switchOffTabletSpec: MutationSpec<typeof switchOffTabletSchema, { id: string }> = {
  area: "attendance",
  schema: switchOffTabletSchema,
  roles: TABLET_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("switch_off_tablet", {
      p_organisation_id: organisationId,
      p_device_id: data.deviceId,
    });
    if (error) fromTabletDbError(error);
    return { id: data.deviceId };
  },
};

export interface TabletRow {
  id: string;
  name: string;
  siteName: string;
  createdAt: string;
  registeredAt: string | null;
  lastSeenAt: string | null;
  switchedOffAt: string | null;
}

export interface TabletEvent {
  at: string;
  who: string;
  tablet: string;
  /** "in" or "out" for a clock-in; the reason code for a refusal. */
  what: string;
  punchId: string | null;
  hasPhoto: boolean;
}

const EVENTS_SHOWN = 30;

const fullName = (w: { first_name: string; last_name: string } | null) =>
  w ? `${w.first_name} ${w.last_name}` : "Unknown staff ID";

export async function loadTablets(supabase: Client, organisationId: string) {
  const [company, devices, punches, refusals, sites] = await Promise.all([
    supabase
      .from("organisations")
      .select("tablet_clock_in_enabled, timezone")
      .eq("id", organisationId)
      .single(),
    supabase
      .from("tablet_devices")
      .select("id, name, created_at, registered_at, last_seen_at, switched_off_at, sites ( name )")
      .eq("organisation_id", organisationId)
      .order("switched_off_at", { ascending: true, nullsFirst: true })
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("tablet_punches")
      .select(
        "punch_id, created_at, tablet_devices ( name ), workers ( first_name, last_name ), punches ( kind, recorded_at, selfie_path )",
      )
      .eq("organisation_id", organisationId)
      .order("created_at", { ascending: false })
      .limit(EVENTS_SHOWN),
    supabase
      .from("tablet_refusals")
      .select("reason, created_at, tablet_devices ( name ), workers ( first_name, last_name )")
      .eq("organisation_id", organisationId)
      .order("created_at", { ascending: false })
      .limit(EVENTS_SHOWN),
    supabase
      .from("sites")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .order("name")
      .limit(1000),
  ]);
  for (const result of [company, devices, punches, refusals, sites]) {
    if (result.error) throw new Error(`Could not load tablets (${result.error.code})`);
  }
  return {
    enabled: company.data!.tablet_clock_in_enabled,
    timeZone: company.data!.timezone,
    sites: sites.data ?? [],
    tablets: (devices.data ?? []).map(
      (d): TabletRow => ({
        id: d.id,
        name: d.name,
        siteName: d.sites?.name ?? "",
        createdAt: d.created_at,
        registeredAt: d.registered_at,
        lastSeenAt: d.last_seen_at,
        switchedOffAt: d.switched_off_at,
      }),
    ),
    punches: (punches.data ?? []).map(
      (p): TabletEvent => ({
        at: p.punches?.recorded_at ?? p.created_at,
        who: fullName(p.workers),
        tablet: p.tablet_devices?.name ?? "",
        what: p.punches?.kind ?? "in",
        punchId: p.punch_id,
        hasPhoto: Boolean(p.punches?.selfie_path),
      }),
    ),
    refusals: (refusals.data ?? []).map(
      (r): TabletEvent => ({
        at: r.created_at,
        who: fullName(r.workers),
        tablet: r.tablet_devices?.name ?? "",
        what: r.reason,
        punchId: null,
        hasPhoto: false,
      }),
    ),
  };
}
