import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { hasAnyPack, type Access } from "@/lib/access";
import { parseMarkupPercent, type RebillTermsVersion } from "@/lib/billing/rebill";
import type { ManagerRole, Role } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * A contract's rebill terms (slice 7.4; docs/PHASE_7.md "What 7.4 built"): the markup on
 * rebillable costs and whether materials issued to its sites are rebilled, as dated versions
 * (rule 3: a new version is inserted, never an old one changed). Owner, super admin and Finance
 * set them through public.set_contract_rebill_terms, which checks the role, the Clients and
 * Invoices areas and the dates again, and writes the row and a named audit event. Owner, admin,
 * Finance and the operations manager read them (RLS). Registered in
 * src/server/capabilities/registry.ts.
 */

type Client = SupabaseClient<Database>;

export const REBILL_TERMS_WRITERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

export const REBILL_TERMS_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

export const canSetRebillTerms = (who: Access | Role) => hasAnyPack(who, REBILL_TERMS_WRITERS);
export const canReadRebillTerms = (who: Access | Role) => hasAnyPack(who, REBILL_TERMS_READERS);

const PLAIN = /[\u0001-\u001f\u007f-\u009f<>]/;
const WEB = /(:\/\/|www\.)/i;
const REASON_MESSAGE = "Give a reason of 3 to 500 characters, with no web addresses";

export const rebillTermsSchema = z.object({
  contractId: z.uuid("Reload the page and try again"),
  effectiveFrom: z
    .string("Choose the date")
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date")
    .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Choose the date"),
  markup: z.string("Enter a markup from 0 to 100%, like 10").transform((v, ctx) => {
    const bps = parseMarkupPercent(v === "" ? "0" : v);
    if (bps === null) {
      ctx.addIssue({ code: "custom", message: "Enter a markup from 0 to 100%, like 10" });
      return z.NEVER;
    }
    return bps;
  }),
  materials: z
    .string()
    .optional()
    .transform((v) => v === "on" || v === "yes" || v === "true"),
  reason: z
    .string(REASON_MESSAGE)
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .min(3, REASON_MESSAGE)
        .max(500, REASON_MESSAGE)
        .refine((v) => !PLAIN.test(v) && !WEB.test(v), REASON_MESSAGE),
    ),
});

function fromRebillDbError(error: PostgrestError): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't change a contract's rebill terms.");
  }
  if (error.code === "MLAR1") {
    throw new MutationError("forbidden", error.message, {}, { cause: { code: error.code } });
  }
  if (error.code === "MLRB2") {
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", `${error.message} Reload the page.`);
  }
  if (error.code === "22023" || error.code === "23514") {
    throw new MutationError("invalid", "Check the reason and try again.", {
      reason: REASON_MESSAGE,
    });
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

/** Adds a dated version of a contract's rebill terms (from today, up to a year ahead). */
export const setContractRebillTermsSpec: MutationSpec<typeof rebillTermsSchema, { id: string }> = {
  // The contract page (Clients) and what prints on invoices (Invoices), as the database checks.
  area: ["clients", "invoices"],
  schema: rebillTermsSchema,
  roles: REBILL_TERMS_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: out, error } = await supabase.rpc("set_contract_rebill_terms", {
      p_organisation_id: organisationId,
      p_contract_id: data.contractId,
      p_effective_from: data.effectiveFrom,
      p_markup_bps: data.markup,
      p_rebill_materials: data.materials,
      p_reason: data.reason,
    });
    if (error) fromRebillDbError(error);
    const parsed = z.object({ id: z.uuid() }).safeParse(out);
    if (!parsed.success) throw new Error("set_contract_rebill_terms returned an unexpected shape");
    return parsed.data;
  },
};

export interface RebillTermsRow extends RebillTermsVersion {
  id: string;
  reason: string;
  createdAt: string;
}

const termsRow = z.object({
  id: z.uuid(),
  contract_id: z.uuid(),
  effective_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  markup_bps: z.number().int().min(0).max(10_000),
  rebill_materials: z.boolean(),
  reason: z.string(),
  created_at: z.string(),
});

/** A contract's rebill terms, oldest first (RLS decides who reads them). */
export async function loadRebillTerms(
  supabase: Client,
  organisationId: string,
  contractId: string,
): Promise<RebillTermsRow[]> {
  const { data, error } = await supabase
    .from("contract_rebill_terms")
    .select("id, contract_id, effective_from, markup_bps, rebill_materials, reason, created_at")
    .eq("organisation_id", organisationId)
    .eq("contract_id", contractId)
    .order("effective_from", { ascending: true })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(200);
  if (error) throw new Error(`contract_rebill_terms read failed (${error.code})`);
  return z
    .array(termsRow)
    .parse(data ?? [])
    .map((r, i) => ({
      id: r.id,
      contractId: r.contract_id,
      effectiveFrom: r.effective_from,
      markupBps: r.markup_bps,
      rebillMaterials: r.rebill_materials,
      seq: i + 1,
      reason: r.reason,
      createdAt: r.created_at,
    }));
}
