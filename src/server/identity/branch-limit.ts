import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import type { Database } from "@/types/db";

import { MutationError, type MutationSpec } from "./mutate";

/** Slice 4.3c: an owner or super admin chooses which branches an operations manager sees. */
export const branchLimitSchema = z.object({
  membershipId: z.uuid(),
  limited: z.preprocess((v) => v === "yes", z.boolean()),
  siteIds: z.array(z.uuid()).max(500),
});

export const branchLimitSpec: MutationSpec<
  typeof branchLimitSchema,
  { membershipId: string; limited: boolean }
> = {
  area: "settings",
  schema: branchLimitSchema,
  roles: ["owner", "super_admin"],
  run: async ({ supabase, organisationId, data }) => {
    if (data.limited && data.siteIds.length === 0)
      throw new MutationError("invalid", "Choose at least one branch.");
    const { error } = await supabase.rpc("set_branch_limit", {
      p_organisation_id: organisationId,
      p_membership_id: data.membershipId,
      p_limited: data.limited,
      p_site_ids: data.siteIds,
    });
    if (error) {
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
      if (["42501", "P0002"].includes(error.code))
        throw new MutationError("forbidden", error.message);
      throw new Error(`Database refused the change (${error.code})`);
    }
    return { membershipId: data.membershipId, limited: data.limited };
  },
};

export interface BranchLimits {
  managers: { membershipId: string; userId: string; limited: boolean; siteIds: string[] }[];
  sites: { id: string; name: string }[];
}

/** For the Team page: owners and super admins read these under their own row rules. */
export async function loadBranchLimits(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<BranchLimits> {
  const [members, branches, sites] = await Promise.all([
    supabase
      .from("memberships")
      .select("id, user_id, branch_limited")
      .eq("organisation_id", organisationId)
      .eq("role", "ops_manager"),
    supabase
      .from("manager_branches")
      .select("membership_id, site_id")
      .eq("organisation_id", organisationId),
    supabase
      .from("sites")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .order("name"),
  ]);
  const failed = members.error ?? branches.error ?? sites.error;
  if (failed) throw new Error(`Could not read branch limits (${failed.code})`);
  return {
    managers: (members.data ?? []).map((m) => ({
      membershipId: m.id,
      userId: m.user_id,
      limited: m.branch_limited,
      siteIds: (branches.data ?? []).filter((b) => b.membership_id === m.id).map((b) => b.site_id),
    })),
    sites: sites.data ?? [],
  };
}
