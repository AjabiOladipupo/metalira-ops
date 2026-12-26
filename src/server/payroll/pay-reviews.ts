import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import {
  PAY_REVIEW_PROPOSERS,
  PAY_REVIEW_READERS,
  percentToBps,
  type PayReviewState,
  type PayReviewStatus,
} from "@/lib/pay-review";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { isoDateSchema } from "@/server/people/schemas";
import type { Database } from "@/types/db";

/**
 * Pay reviews (slice 5.3b). The database works out every amount, checks who and writes the new pay
 * rates through `add_pay_rate`; this turns its answers into kobo and words. Nothing reaches Lira.
 */
type Client = SupabaseClient<Database>;

const change = z
  .object({
    effectiveFrom: isoDateSchema,
    method: z.enum(["percent", "amount"]),
    value: z.string().trim().max(30),
  })
  .transform((v, ctx) => {
    if (v.method === "percent") {
      const bps = percentToBps(v.value);
      if (bps === null) {
        ctx.addIssue({
          code: "custom",
          path: ["value"],
          message: "Type a percent from 0.01 to 100.",
        });
        return z.NEVER;
      }
      return {
        effectiveFrom: v.effectiveFrom,
        method: v.method,
        percentBps: bps,
        amountKobo: null,
      };
    }
    let kobo: Kobo = 0n;
    try {
      kobo = parseNairaToKobo(v.value);
    } catch {
      kobo = 0n;
    }
    // At most ₦100m, so the number passes to the database exactly.
    if (kobo <= 0n || kobo > 10_000_000_000n) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Type an amount above ₦0." });
      return z.NEVER;
    }
    return {
      effectiveFrom: v.effectiveFrom,
      method: v.method,
      percentBps: null,
      amountKobo: Number(kobo),
    };
  });

const ids = z.array(z.uuid()).max(2000, "Choose 2,000 people at most.");

export const previewPayReviewSchema = z.object({
  change,
  workerIds: ids.default([]),
  groupId: z.uuid().nullable().default(null),
});

export const proposePayReviewSchema = z.object({
  title: z.string().trim().min(1, "Give the review a name.").max(80, "Keep it to 80 characters."),
  change,
  workerIds: ids.min(1, "Nobody chosen gets a raise."),
});

export const decidePayReviewSchema = z.object({
  reviewId: z.uuid(),
  decision: z.enum(["approved", "rejected", "withdrawn"]),
  noApproverKnown: z.boolean().default(false),
});

export function fromPayReviewDbError(error: PostgrestError): never {
  if (["42501", "MLAR1", "MLPV0", "MLPV4", "MLCR8"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  // Our own sentences, and add_pay_rate's and the own-pay guard's, are safe to show.
  if (/^(MLPV\d|MLPR\d|MLPOW|MLSU1|MLFK1|22023|P0002)$/.test(error.code)) {
    throw new MutationError("invalid", error.message, {}, { cause: error });
  }
  const words = refusalText(error.code);
  if (words) throw new MutationError("invalid", words, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

const rate = z.object({
  basic_kobo: z.string().nullable(),
  housing_kobo: z.string().nullable(),
  transport_kobo: z.string().nullable(),
  other_allowances_kobo: z.string().nullable(),
  daily_rate_kobo: z.string().nullable(),
  hourly_rate_kobo: z.string().nullable(),
});

const line = z.object({
  worker_id: z.string(),
  staff_id: z.string(),
  name: z.string(),
  pay_type: z.enum(["monthly", "daily", "hourly"]).nullable(),
  state: z.string().optional(),
  now_rate: rate.nullable(),
  new_rate: rate.nullable(),
  now_monthly_kobo: z.string().nullable(),
  new_monthly_kobo: z.string().nullable(),
  changed: z.boolean().optional(),
});

export interface PayReviewLine {
  workerId: string;
  staffId: string;
  name: string;
  payType: "monthly" | "daily" | "hourly" | null;
  state: PayReviewState;
  /** Kobo as digits: the month's pay for monthly people, else the daily or hourly rate. */
  now: string | null;
  next: string | null;
  /** Their pay is no longer as it was when this was proposed. */
  changed: boolean;
}

function toLine(l: z.infer<typeof line>): PayReviewLine {
  const unit = (r: z.infer<typeof rate> | null) =>
    l.pay_type === "daily"
      ? (r?.daily_rate_kobo ?? null)
      : l.pay_type === "hourly"
        ? (r?.hourly_rate_kobo ?? null)
        : null;
  return {
    workerId: l.worker_id,
    staffId: l.staff_id,
    name: l.name,
    payType: l.pay_type,
    state: (l.state ?? "raise") as PayReviewState,
    now: l.pay_type === "monthly" ? l.now_monthly_kobo : unit(l.now_rate),
    next: l.pay_type === "monthly" ? l.new_monthly_kobo : unit(l.new_rate),
    changed: l.changed ?? false,
  };
}

export const previewPayReviewSpec: MutationSpec<
  typeof previewPayReviewSchema,
  { lines: PayReviewLine[] }
> = {
  area: "payroll",
  module: "payroll",
  schema: previewPayReviewSchema,
  roles: PAY_REVIEW_PROPOSERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: rows, error } = await supabase.rpc("preview_pay_review", {
      p_organisation_id: organisationId,
      p_from: data.change.effectiveFrom,
      p_method: data.change.method,
      p_percent_bps: data.change.percentBps ?? undefined,
      p_amount_kobo: data.change.amountKobo ?? undefined,
      p_worker_ids: data.groupId ? undefined : data.workerIds,
      p_group_id: data.groupId ?? undefined,
    });
    if (error) fromPayReviewDbError(error);
    return { lines: z.array(line).parse(rows).map(toLine) };
  },
};

export const proposePayReviewSpec: MutationSpec<typeof proposePayReviewSchema, { id: string }> = {
  area: "payroll",
  module: "payroll",
  schema: proposePayReviewSchema,
  roles: PAY_REVIEW_PROPOSERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("propose_pay_review", {
      p_organisation_id: organisationId,
      p_title: data.title,
      p_from: data.change.effectiveFrom,
      p_method: data.change.method,
      p_percent_bps: data.change.percentBps ?? undefined,
      p_amount_kobo: data.change.amountKobo ?? undefined,
      p_worker_ids: data.workerIds,
    });
    if (error) fromPayReviewDbError(error);
    return { id: id as string };
  },
};

export const decidePayReviewSpec: MutationSpec<typeof decidePayReviewSchema, { people: number }> = {
  area: "payroll",
  module: "payroll",
  schema: decidePayReviewSchema,
  // The proposer withdraws; the database says who may do what.
  roles: PAY_REVIEW_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: people, error } = await supabase.rpc("decide_pay_review", {
      p_organisation_id: organisationId,
      p_review_id: data.reviewId,
      p_decision: data.decision,
      p_no_approver_known: data.noApproverKnown,
    });
    if (error) fromPayReviewDbError(error);
    return { people: people as number };
  },
};

export interface PayReview {
  id: string;
  title: string;
  effectiveFrom: string;
  method: "percent" | "amount";
  percentBps: number | null;
  amount: Kobo | null;
  people: number;
  monthlyNow: Kobo;
  monthlyNew: Kobo;
  /** People paid by the day or hour, not in the monthly figures. */
  unpriced: number;
  status: PayReviewStatus;
  proposedBy: string;
  createdAt: string;
}

/** Money columns are read as text, so no kobo value passes through a JavaScript number. */
const COLUMNS =
  "id, title, effective_from, method, percent_bps, amount:amount_kobo::text, people_count, now:monthly_now_kobo::text, next:monthly_new_kobo::text, unpriced_count, status, proposed_by, created_at";

function toReview(r: {
  id: string;
  title: string;
  effective_from: string;
  method: string;
  percent_bps: number | null;
  amount: string | null;
  people_count: number;
  now: string;
  next: string;
  unpriced_count: number;
  status: string;
  proposed_by: string;
  created_at: string;
}): PayReview {
  return {
    id: r.id,
    title: r.title,
    effectiveFrom: r.effective_from,
    method: r.method as PayReview["method"],
    percentBps: r.percent_bps,
    amount: r.amount === null ? null : toKobo(r.amount),
    people: r.people_count,
    monthlyNow: toKobo(r.now),
    monthlyNew: toKobo(r.next),
    unpriced: r.unpriced_count,
    status: r.status as PayReviewStatus,
    proposedBy: r.proposed_by,
    createdAt: r.created_at,
  };
}

/** The newest 100 (20 at most are waiting at once). */
export async function listPayReviews(
  supabase: Client,
  organisationId: string,
): Promise<PayReview[]> {
  const { data, error } = await supabase
    .from("pay_reviews")
    .select(COLUMNS)
    .eq("organisation_id", organisationId)
    .order("created_at", { ascending: false })
    .order("id")
    .limit(100);
  if (error) throw new Error(`Could not read pay reviews (${error.code})`);
  return data.map(toReview);
}

export async function loadPayReview(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<{ review: PayReview; lines: PayReviewLine[] } | null> {
  const { data, error } = await supabase
    .from("pay_reviews")
    .select(COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Could not read the pay review (${error.code})`);
  if (!data) return null;
  const people = await supabase.rpc("pay_review_people_view", {
    p_organisation_id: organisationId,
    p_review_id: id,
  });
  if (people.error) throw new Error(`Could not read the people (${people.error.code})`);
  return { review: toReview(data), lines: z.array(line).parse(people.data).map(toLine) };
}

export async function payReviewsOn(supabase: Client, organisationId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("organisations")
    .select("pay_reviews_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the pay reviews switch (${error.code})`);
  return data?.pay_reviews_enabled ?? false;
}
