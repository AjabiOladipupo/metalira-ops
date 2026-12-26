import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import { MANAGER_ROLES } from "@/lib/roles";
import {
  STAND_IN_KINDS,
  standInItemSchema,
  standInOverviewSchema,
  type StandInItem,
  type StandInOverview,
} from "@/lib/stand-ins";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import type { StandInDecided } from "./stand-in-notices";

/**
 * Stand-ins (slice 4.2b; docs/PHASE_12_WAVE_4.md). The database decides who may be named and what
 * a stand-in may decide; nothing here reaches Lira.
 */
type Client = SupabaseClient<Database>;

function fromDbError(error: PostgrestError): never {
  const { code, message } = error;
  if (["42501", "MLAR1", "MLSN0", "MLSN5"].includes(code)) {
    throw new MutationError("forbidden", message);
  }
  if (/^ML(SN|XA|EX|LQ|TA|RS|SH)[0-9A-Z]$/.test(code) || code === "22023" || code === "P0002") {
    throw new MutationError("invalid", message);
  }
  const plain = refusalText(code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${code})`);
}

const blankToUndefined = (v: unknown) =>
  v === null || (typeof v === "string" && v.trim() === "") ? undefined : v;
const flag = z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean());

export const setStandInSchema = z.object({
  membershipId: z.uuid("Choose who stands in."),
  start: z.iso.date("Choose the first day."),
  end: z.iso.date("Choose the last day."),
});

export const setStandInSpec: MutationSpec<typeof setStandInSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: setStandInSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("set_stand_in", {
      p_organisation_id: organisationId,
      p_membership_id: data.membershipId,
      p_start: data.start,
      p_end: data.end,
    });
    if (error) fromDbError(error);
    return { id: z.uuid().parse(id) };
  },
};

export const endStandInSchema = z.object({ id: z.uuid() });

export const endStandInSpec: MutationSpec<typeof endStandInSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: endStandInSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("end_stand_in", {
      p_organisation_id: organisationId,
      p_id: data.id,
    });
    if (error) fromDbError(error);
    return { id: data.id };
  },
};

export const decideStandInSchema = z.object({
  standInId: z.uuid(),
  kind: z.enum(STAND_IN_KINDS),
  id: z.uuid(),
  approve: flag,
  reason: z.preprocess(blankToUndefined, z.string().trim().max(500).optional()),
  business: flag,
});

export const decideStandInSpec: MutationSpec<typeof decideStandInSchema, StandInDecided> = {
  area: "people",
  module: "people",
  schema: decideStandInSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("stand_in_decide", {
      p_organisation_id: organisationId,
      p_stand_in_id: data.standInId,
      p_kind: data.kind,
      p_id: data.id,
      p_approve: data.approve,
      p_reason: data.reason,
      p_business: data.approve && data.business,
    });
    if (error) fromDbError(error);
    const { result } = z.object({ result: z.unknown() }).parse(saved);
    return {
      organisationId,
      kind: data.kind,
      id: data.id,
      approve: data.approve,
      reason: data.reason,
      result,
    };
  },
};

export async function loadStandInOverview(
  supabase: Client,
  organisationId: string,
): Promise<StandInOverview> {
  const { data, error } = await supabase.rpc("stand_in_overview", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the stand-ins (${error.code})`);
  return standInOverviewSchema.parse(data);
}

/** What waits for this person because they are standing in for someone. */
export async function loadStandInWaiting(
  supabase: Client,
  organisationId: string,
): Promise<StandInItem[]> {
  const { data, error } = await supabase.rpc("stand_in_waiting", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read what waits (${error.code})`);
  return z.array(standInItemSchema).parse(data);
}
