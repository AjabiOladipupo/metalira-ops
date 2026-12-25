import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * Named allowances (slice 3.6): the company's list. A company with none sees nothing new. The
 * database (`add_pay_item`, `set_pay_item_retired`) applies the rules; amounts are set per person
 * with a pay rate (`add_pay_rate`), so they are dated like the rest of pay.
 */

type Client = SupabaseClient<Database>;

export const PAY_ITEM_SETTERS = ["owner", "super_admin", "hr"] as const;

export interface PayItem {
  id: string;
  name: string;
  pensionable: boolean;
  retired: boolean;
}

/** Every allowance the company has made, by name. RLS shows none to those who don't see pay. */
export async function listPayItems(supabase: Client, organisationId: string): Promise<PayItem[]> {
  const { data, error } = await supabase
    .from("pay_items")
    .select("id, name, pensionable, retired_at")
    .eq("organisation_id", organisationId)
    .order("name")
    .order("id");
  if (error) throw new Error(`Could not read the allowances (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    pensionable: r.pensionable,
    retired: r.retired_at !== null,
  }));
}

/** The ones a new pay rate can use. */
export async function listActivePayItems(
  supabase: Client,
  organisationId: string,
): Promise<PayItem[]> {
  return (await listPayItems(supabase, organisationId)).filter((i) => !i.retired);
}

function fromDbError(error: { code: string; message: string }): never {
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, super admin or HR can change the list.",
      {},
      {
        cause: error,
      },
    );
  }
  if (/^MLPI[0-6]$/.test(error.code)) {
    throw new MutationError("invalid", error.message, {}, { cause: error });
  }
  throw new Error(`Database refused the change (${error.code})`);
}

export const addPayItemSchema = z.object({
  name: z
    .string("Enter a name.")
    .trim()
    .min(2, "Enter a name.")
    .max(40, "Use at most 40 characters."),
  /** Part of pensionable pay because the contract says so: off unless ticked. */
  pensionable: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === "true" || v === "on"),
});

export const addPayItemSpec: MutationSpec<typeof addPayItemSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: addPayItemSchema,
  roles: PAY_ITEM_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("add_pay_item", {
      p_organisation_id: organisationId,
      p_name: data.name,
      p_pensionable: data.pensionable,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const retirePayItemSchema = z.object({
  itemId: z.uuid("Choose an allowance"),
  retired: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === "true"),
});

export const retirePayItemSpec: MutationSpec<typeof retirePayItemSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: retirePayItemSchema,
  roles: PAY_ITEM_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_pay_item_retired", {
      p_organisation_id: organisationId,
      p_item_id: data.itemId,
      p_retired: data.retired,
    });
    if (error) fromDbError(error);
    return null;
  },
};
