import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import { canReadPay } from "@/lib/pay-access";
import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { addDays } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { overtimeValue } from "@/lib/payroll/earnings";
import { roundFraction } from "@/lib/payroll/paye";
import { payPolicyFor } from "@/lib/payroll/worker-calculation";
import type { ManagerRole } from "@/lib/roles";
import {
  boardSchema,
  decideClaimSchema,
  mySwapsSchema,
  offerIdSchema,
  postOpenShiftSchema,
  swapChoicesSchema,
  swapSettingsSchema,
  type ExtraShift,
  type MySwaps,
  type SwapBoard,
  type SwapChoice,
} from "@/lib/shift-swaps";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { loadPayrollRules } from "@/server/payroll/rule-sets-data";
import type { Database } from "@/types/db";

import { fromRosterDbError, ROSTER_EDITORS, ROSTER_SITE_ROLES } from "./roster";

/**
 * Shift swaps and open shifts (slice 3.1): the reads, and the manager's changes as `mutate()` specs.
 * Each is one SQL function run as the signed-in person; the database checks who they are, and makes the
 * rota change with the rota's own functions. The worker's changes are in shift-swaps-worker.ts.
 */

type Client = SupabaseClient<Database>;

export const SHIFT_SWAP_SETTERS: readonly ManagerRole[] = ROSTER_EDITORS;

export function canSetShiftSwaps(access: Access): boolean {
  return hasAnyPack(access, SHIFT_SWAP_SETTERS) && canSeeArea(access, "roster");
}

/** The database's refusals in its own plain sentences; the rest as the rota words them. */
export function fromSwapDbError(error: PostgrestError): never {
  if (/^MLSH[0-9]$/.test(error.code)) throw new MutationError("invalid", error.message);
  if (error.code === "MLPOW" || error.code === "MLAR1" || error.code === "MLSU1") {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "42501") throw new MutationError("forbidden", error.message);
  return fromRosterDbError(error);
}

function mustParse<T>(
  schema: { safeParse: (v: unknown) => { success: boolean; data?: T } },
  value: unknown,
  what: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`Unexpected ${what} from the database`);
  return parsed.data as T;
}

export async function loadMySwaps(supabase: Client, organisationId: string): Promise<MySwaps> {
  const { data, error } = await supabase.rpc("my_shift_swaps", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not load shift swaps (${error.code})`);
  return mustParse<MySwaps>(mySwapsSchema, data, "shift swaps");
}

export async function loadSwapChoices(
  supabase: Client,
  organisationId: string,
  offerId: string,
): Promise<SwapChoice[]> {
  const { data, error } = await supabase.rpc("shift_swap_choices", {
    p_organisation_id: organisationId,
    p_offer_id: offerId,
  });
  if (error) throw new Error(`Could not load your shifts (${error.code})`);
  return mustParse<SwapChoice[]>(swapChoicesSchema, data, "swap choices");
}

export async function loadSwapBoard(supabase: Client, organisationId: string): Promise<SwapBoard> {
  const { data, error } = await supabase.rpc("shift_swap_board", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not load shift requests (${error.code})`);
  return mustParse<SwapBoard>(boardSchema, data, "shift requests");
}

/** Requests waiting for this person. Null when it couldn't be checked. */
export async function countSwapClaimsWaiting(
  supabase: Client,
  organisationId: string,
): Promise<number> {
  const { data, error } = await supabase.rpc("shift_claims_waiting", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not count shift requests (${error.code})`);
  return data ?? 0;
}

/**
 * What one extra (sixth) shift adds for each person named, for someone who may see pay: the engine's
 * own off-day rate (the pay version and payroll rules in force that week). Keyed `worker:week`.
 * Anyone else, and any read that fails, gets nothing: the screen then says only that it costs more.
 */
export async function extraShiftCosts(
  supabase: Client,
  organisationId: string,
  access: Access,
  extras: readonly ExtraShift[],
): Promise<Record<string, string>> {
  if (extras.length === 0 || !canReadPay(access) || !canSeeArea(access, "payroll")) return {};
  try {
    const org = await supabase
      .from("organisations")
      .select("standard_shift_minutes, hourly_rate_divisor_days, work_days_per_week")
      .eq("id", organisationId)
      .single();
    if (org.error) return {};
    const out: Record<string, string> = {};
    for (const e of extras) {
      const on = addDays(e.week, 6);
      const [rates, rules] = await Promise.all([
        supabase
          .from("pay_rates")
          .select("pay_type, basic_kobo, housing_kobo, transport_kobo, other_allowances_kobo")
          .eq("organisation_id", organisationId)
          .eq("worker_id", e.w)
          .lte("effective_from", on)
          .order("effective_from", { ascending: false })
          .limit(1),
        loadPayrollRules(supabase, organisationId, on),
      ]);
      const r = rates.data?.[0];
      if (!r || r.pay_type !== "monthly") continue;
      const policy = payPolicyFor(
        {
          organisation: {
            standardShiftMinutes: org.data.standard_shift_minutes,
            hourlyRateDivisorDays: org.data.hourly_rate_divisor_days,
            workDaysPerWeek: org.data.work_days_per_week,
          } as never,
        },
        rules.inForce.ruleSet.policy,
      );
      const value = overtimeValue(
        {
          payType: "monthly",
          basic: BigInt(r.basic_kobo ?? 0),
          housing: BigInt(r.housing_kobo ?? 0),
          transport: BigInt(r.transport_kobo ?? 0),
          otherAllowances: BigInt(r.other_allowances_kobo ?? 0),
        } as never,
        policy.offDayPaidMinutes,
        policy,
      );
      out[`${e.w}:${e.week}`] = formatNaira(roundFraction(value));
    }
    return out;
  } catch (error) {
    console.error(
      "shift_swaps.cost_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return {};
  }
}

export const swapSettingsSpec: MutationSpec<typeof swapSettingsSchema, { enabled: boolean }> = {
  area: "roster",
  module: "shifts",
  schema: swapSettingsSchema,
  roles: SHIFT_SWAP_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_shift_swap_settings", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled === "on",
      p_notice_hours: data.noticeHours,
    });
    if (error) fromSwapDbError(error);
    return { enabled: data.enabled === "on" };
  },
};

export const postOpenShiftSpec: MutationSpec<
  typeof postOpenShiftSchema,
  { offerId: string; organisationId: string }
> = {
  area: "roster",
  module: "shifts",
  schema: postOpenShiftSchema,
  roles: ROSTER_SITE_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("post_open_shift", {
      p_organisation_id: organisationId,
      p_post_id: data.postId,
      p_date: data.date,
    });
    if (error) fromSwapDbError(error);
    return { offerId: String(id), organisationId };
  },
};

export const takeDownOfferSpec: MutationSpec<
  typeof offerIdSchema,
  { offerId: string; organisationId: string }
> = {
  area: "roster",
  module: "shifts",
  schema: offerIdSchema,
  roles: ROSTER_SITE_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("withdraw_shift_offer", {
      p_organisation_id: organisationId,
      p_offer_id: data.offerId,
    });
    if (error) fromSwapDbError(error);
    return { offerId: data.offerId, organisationId };
  },
};

export const decideShiftClaimSpec: MutationSpec<
  typeof decideClaimSchema,
  {
    claimId: string;
    organisationId: string;
    approved: boolean;
    publications: Record<string, string>;
  }
> = {
  area: "roster",
  module: "shifts",
  schema: decideClaimSchema,
  roles: ROSTER_SITE_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const approved = data.decision === "approve";
    const { data: result, error } = await supabase.rpc("decide_shift_claim", {
      p_organisation_id: organisationId,
      p_claim_id: data.claimId,
      p_approve: approved,
      ...(data.reason ? { p_reason: data.reason } : {}),
    });
    if (error) fromSwapDbError(error);
    const publications = (result as { publications?: Record<string, string> } | null)?.publications;
    return { claimId: data.claimId, organisationId, approved, publications: publications ?? {} };
  },
};
