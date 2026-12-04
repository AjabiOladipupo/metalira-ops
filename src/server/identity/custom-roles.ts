import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isRole, type Role } from "@/lib/roles";
import {
  CUSTOM_ROLE_PACKS,
  customRolePacksRefusal,
  type CustomRolePack,
  isReservedRoleName,
  normaliseRoleName,
} from "@/lib/team";
import type { Database } from "@/types/db";

import { MutationError, type MutationSpec } from "./mutate";
import { teamDbError } from "./team";

/**
 * Custom roles (slice CR.3, docs/ROLES.md): a company's own named roles built from the role
 * packs. Owners and super admins create, edit and archive them on Settings, Team; only an owner
 * adds the Admin, HR or Finance pack (owner decision 2, 3 Dec 2026). Each change is one SQL
 * function (public.create_custom_role, update_custom_role, archive_custom_role) called with the
 * user's own client through mutate(), so the database checks the rules again, keeps the cap of
 * 20, refuses an edit that leaves a payroll run in review with no approver but its preparers,
 * and audits the row. Lira never manages roles.
 */

type Client = SupabaseClient<Database>;

export interface CustomRoleRow {
  id: string;
  name: string;
  packs: CustomRolePack[];
  /** People who hold it now. */
  holders: number;
  /** Invites waiting to be accepted with it. */
  pendingInvites: number;
}

const PACK_ORDER = new Map<string, number>(CUSTOM_ROLE_PACKS.map((p, i) => [p, i]));

function orderedPacks(values: readonly (string | null)[] | null): CustomRolePack[] {
  return (values ?? [])
    .filter((p): p is CustomRolePack => typeof p === "string" && PACK_ORDER.has(p))
    .sort((a, b) => (PACK_ORDER.get(a) ?? 0) - (PACK_ORDER.get(b) ?? 0));
}

/** The company's active custom roles, by name, with who holds them. Read under RLS. */
export async function loadCustomRoles(
  supabase: Client,
  organisationId: string,
): Promise<CustomRoleRow[]> {
  const [roles, holders, invites] = await Promise.all([
    supabase
      .from("custom_roles")
      .select("id, name, packs")
      .eq("organisation_id", organisationId)
      .is("archived_at", null)
      .order("name"),
    supabase
      .from("memberships")
      .select("custom_role_id")
      .eq("organisation_id", organisationId)
      .not("custom_role_id", "is", null),
    supabase
      .from("membership_invites")
      .select("custom_role_id")
      .eq("organisation_id", organisationId)
      .not("custom_role_id", "is", null)
      .is("accepted_at", null)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString()),
  ]);
  if (roles.error) throw new Error(`Could not read roles: ${roles.error.code}`);
  const count = (rows: { custom_role_id: string | null }[] | null) => {
    const counts = new Map<string, number>();
    for (const r of rows ?? []) {
      if (r.custom_role_id) counts.set(r.custom_role_id, (counts.get(r.custom_role_id) ?? 0) + 1);
    }
    return counts;
  };
  const held = count(holders.data);
  const waiting = count(invites.data);
  return (roles.data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    packs: orderedPacks(r.packs),
    holders: held.get(r.id) ?? 0,
    pendingInvites: waiting.get(r.id) ?? 0,
  }));
}

// ---------------------------------------------------------------------------
// Specs (run through mutate())
// ---------------------------------------------------------------------------

const CUSTOM_ROLE_DB_MESSAGES: Record<string, { code: "invalid" | "forbidden"; message: string }> =
  {
    MLCU1: {
      code: "invalid",
      message: "A role with that name already exists. Choose another name.",
    },
    MLCU2: {
      code: "invalid",
      message: "Your company has 20 roles. Archive one you no longer use first.",
    },
    MLCU3: {
      code: "invalid",
      message: "Someone still has this role. Give them another role first.",
    },
    MLCU4: {
      code: "forbidden",
      message: "Only an owner can give a role the Admin, HR or Finance area.",
    },
    MLCU5: {
      code: "invalid",
      message:
        "A payroll run in review or waiting for release would have no one left to approve or release it but the people who prepared it. Approve, release or return it first, or keep Finance with someone else.",
    },
    MLCU6: { code: "invalid", message: "That role is archived. Refresh the page." },
    MLCU7: {
      code: "invalid",
      message: "That name belongs to a built-in role. Choose another name.",
    },
    P0002: { code: "invalid", message: "That role wasn't found. Refresh the page." },
  };

function customRoleDbError(error: PostgrestError, what: string): MutationError {
  const known = CUSTOM_ROLE_DB_MESSAGES[error.code];
  if (known) return new MutationError(known.code, known.message);
  return teamDbError(error, what);
}

const nameSchema = z
  .string("Give the role a name.")
  .transform(normaliseRoleName)
  .pipe(
    z
      .string()
      .min(1, "Give the role a name.")
      .max(60, "Use 60 characters or fewer.")
      // No control or invisible format characters (bidi and zero-width marks), as the database.
      .refine(
        (v) => !/[\u0000-\u001f\u007f]/.test(v) && !/\p{Cf}/u.test(v),
        "Use letters, numbers and punctuation.",
      )
      .refine(
        (v) => !isReservedRoleName(v),
        "That name belongs to a built-in role. Choose another name.",
      ),
  );

/** Packs arrive as repeated `packs` fields or a comma-separated string (forms send either). */
const packsSchema = z
  .union([z.string(), z.array(z.string())], "Choose at least one area of work for the role.")
  .transform((v) => (Array.isArray(v) ? v : v.split(",")).map((p) => p.trim()).filter(Boolean))
  .pipe(
    z
      .array(
        z.enum(CUSTOM_ROLE_PACKS, "Choose from admin, HR, finance, operations and line manager."),
      )
      .min(1, "Choose at least one area of work for the role.")
      .transform((packs) => [...new Set(packs)]),
  );

const createSchema = z.object({ name: nameSchema, packs: packsSchema });
const updateSchema = z.object({
  customRoleId: z.uuid("That role wasn't found."),
  name: nameSchema,
  packs: packsSchema,
});
const archiveSchema = z.object({ customRoleId: z.uuid("That role wasn't found.") });

export interface SavedCustomRole {
  id: string;
  name: string;
  packs: CustomRolePack[];
}

async function currentPacks(supabase: Client, organisationId: string, id: string): Promise<Role[]> {
  const { data } = await supabase
    .from("custom_roles")
    .select("packs")
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  return (data?.packs ?? []).filter(isRole);
}

export const createCustomRoleSpec: MutationSpec<typeof createSchema, SavedCustomRole> = {
  schema: createSchema,
  roles: ["owner", "super_admin"],
  run: async ({ supabase, organisationId, role, access, data }) => {
    const refusal = customRolePacksRefusal(access ?? role, [], data.packs);
    if (refusal) throw new MutationError("forbidden", refusal);
    const { data: id, error } = await supabase.rpc("create_custom_role", {
      p_organisation_id: organisationId,
      p_name: data.name,
      p_packs: data.packs,
    });
    if (error) throw customRoleDbError(error, "create_custom_role");
    if (!id) throw new Error("create_custom_role returned nothing");
    return { id, name: data.name, packs: orderedPacks(data.packs) };
  },
};

export const updateCustomRoleSpec: MutationSpec<typeof updateSchema, SavedCustomRole> = {
  schema: updateSchema,
  roles: ["owner", "super_admin"],
  run: async ({ supabase, organisationId, role, access, data }) => {
    const current = await currentPacks(supabase, organisationId, data.customRoleId);
    const refusal = customRolePacksRefusal(access ?? role, current, data.packs);
    if (refusal) throw new MutationError("forbidden", refusal);
    const { error } = await supabase.rpc("update_custom_role", {
      p_organisation_id: organisationId,
      p_custom_role_id: data.customRoleId,
      p_name: data.name,
      p_packs: data.packs,
    });
    if (error) throw customRoleDbError(error, "update_custom_role");
    return { id: data.customRoleId, name: data.name, packs: orderedPacks(data.packs) };
  },
};

export const archiveCustomRoleSpec: MutationSpec<typeof archiveSchema, { id: string }> = {
  schema: archiveSchema,
  roles: ["owner", "super_admin"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("archive_custom_role", {
      p_organisation_id: organisationId,
      p_custom_role_id: data.customRoleId,
    });
    if (error) throw customRoleDbError(error, "archive_custom_role");
    return { id: data.customRoleId };
  },
};
