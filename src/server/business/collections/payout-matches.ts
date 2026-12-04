import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { describeCandidate, type ConfirmableBasis } from "@/lib/billing/payout-matching";
import { formatNaira } from "@/lib/money";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { ManagerRole } from "@/lib/roles";

import { loadDebitLine, loadPayoutCandidates, loadPayoutMatchGroup } from "./payout-matches-data";

/**
 * Payroll payout debits (slice 6.9; docs/PHASE_6.md decision 26). A bank statement's salary debit
 * is matched to the payroll bank file it paid; Metalira never moves the money (CLAUDE.md rule 6).
 *
 * - `autoMatchPayoutDebits`: the server's step right after an import commits (the secret key):
 *   `auto_match_payout_debits` matches every exact debit with nobody touching it, re-checking the
 *   rule in SQL.
 * - `confirmPayoutMatchSpec`: the owner or Finance accepts a suggestion (a file total, a worker's
 *   item), with a reason.
 * - `reversePayoutMatchSpec`: a match is reversed by new rows, with a reason.
 * - `markPaidOutsideSpec`: a payslip a released run's bank file left out, paid by the company's
 *   own transfer (5.4 money review L7), with its statement debit or the day it was paid, so a
 *   supplementary file can't pay it again.
 *
 * Personal data (rule 9): narrations name workers and may hold account numbers. They never reach
 * a log, an error message, a preview or audit_log; previews say amounts, dates and file names.
 */

/** Owner and Finance confirm, reverse and record payout matches (as they import statements). */
export const PAYOUT_MATCHERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

const reload = "Reload the page and try again";

const reason = z
  .string("Say why")
  .trim()
  .min(1, "Say why")
  .max(500, "Say why in up to 500 characters")
  .refine((v) => !/[\u0000-\u001f\u007f-\u009f<>]/.test(v), "Use letters, numbers and spaces")
  .refine(
    (v) => !/[0-9]{10}/.test(v.replace(/[\s.\-/]/g, "")),
    "Leave account numbers out of the reason",
  );

export const CONFIRMABLE_BASES = [
  "batch_total",
  "supplement_total",
  "item",
  "supplement_item",
] as const satisfies readonly ConfirmableBasis[];

export const confirmPayoutMatchSchema = z.object({
  lineId: z.uuid(reload),
  basis: z.enum(CONFIRMABLE_BASES, reload),
  targetId: z.uuid(reload),
  reason,
});

export const reversePayoutMatchSchema = z.object({ groupId: z.uuid(reload), reason });

const optionalUuid = z
  .union([z.uuid(reload), z.literal("")])
  .optional()
  .transform((v) => (v ? v : null));

export const markPaidOutsideSchema = z
  .object({
    itemId: z.uuid(reload),
    lineId: optionalUuid,
    paidOn: z
      .union([z.iso.date("Give the day it was paid"), z.literal("")])
      .optional()
      .transform((v) => (v ? v : null)),
    reason,
  })
  .refine((v) => v.lineId !== null || v.paidOn !== null, {
    message: "Give the day it was paid",
    path: ["paidOn"],
  });

/** Database refusals in plain English (the messages carry no narration or number). */
export function fromPayoutMatchDbError(error: Pick<PostgrestError, "code" | "message">): never {
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Your role can't match payroll payouts. The owner or Finance does.",
    );
  }
  if (error.code === "P0002") throw new MutationError("invalid", `${error.message} ${reload}.`);
  if (/^MLPM[1-9]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message, { code: error.code });
  }
  throw new Error(`Database refused the change (${error.code})`);
}

/**
 * The server's step after an import commits. Never fails the import: a refusal leaves the debits
 * for a person, and only the error's name is logged.
 */
export async function autoMatchPayoutDebits(
  organisationId: string,
  importId: string,
): Promise<{ checked: number; matched: number }> {
  try {
    const { data, error } = await createAdminSupabase().rpc("auto_match_payout_debits", {
      p_organisation_id: organisationId,
      p_import_id: importId,
    });
    if (error) {
      console.error("payout_matching.auto_failed:", error.code);
      return { checked: 0, matched: 0 };
    }
    const r = (data ?? {}) as { checked?: number; matched?: number };
    return { checked: Number(r.checked ?? 0), matched: Number(r.matched ?? 0) };
  } catch (error) {
    console.error("payout_matching.auto_failed:", error instanceof Error ? error.name : "unknown");
    return { checked: 0, matched: 0 };
  }
}

type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

async function debitOrRefuse(ctx: Ctx, lineId: string) {
  const line = await loadDebitLine(ctx.supabase, ctx.organisationId, lineId);
  if (!line) throw new MutationError("invalid", `That debit wasn't found. ${reload}.`);
  return line;
}

export async function previewConfirmPayoutMatch(
  ctx: Ctx,
  data: z.output<typeof confirmPayoutMatchSchema>,
): Promise<CapabilityPreview> {
  const line = await debitOrRefuse(ctx, data.lineId);
  const candidates = await loadPayoutCandidates(ctx.supabase, ctx.organisationId);
  const target = candidates.find((c) => c.basis === data.basis && c.targetId === data.targetId);
  if (!target) {
    throw new MutationError(
      "invalid",
      `That payment isn't waiting for a match any more. ${reload}.`,
    );
  }
  if (target.amountKobo !== line.amountKobo) {
    throw new MutationError(
      "invalid",
      "The debit is a different amount from what that file or worker was paid.",
    );
  }
  const workers = `${target.itemCount} ${target.itemCount === 1 ? "worker" : "workers"}`;
  return {
    summary: `Matches the ${formatNaira(line.amountKobo)} debit of ${formatDate(line.valueDate)} to ${describeCandidate(target)}: ${workers} marked paid.`,
    changes: [
      { label: "Debit", before: "Not matched", after: "Matched" },
      { label: "Paid by the statement", after: workers },
    ],
  };
}

export async function previewReversePayoutMatch(
  ctx: Ctx,
  data: z.output<typeof reversePayoutMatchSchema>,
): Promise<CapabilityPreview> {
  const { group, reversed } = await loadPayoutMatchGroup(
    ctx.supabase,
    ctx.organisationId,
    data.groupId,
  );
  if (!group || reversed) {
    throw new MutationError("invalid", `That match isn't standing any more. ${reload}.`);
  }
  const workers = `${group.items} ${group.items === 1 ? "worker" : "workers"}`;
  return {
    summary: `Reverses the ${formatNaira(group.totalKobo)} match of ${formatDate(group.valueDate)}: ${workers} back to waiting${group.statementLineId ? ", the debit back to not matched" : ""}.`,
    changes: [
      {
        label: group.basis === "outside_file" ? "Paid outside the file" : "Matched",
        before: workers,
        after: group.basis === "outside_file" ? "Owed again" : "Waiting for the statement",
      },
    ],
  };
}

export async function previewMarkPaidOutside(
  ctx: Ctx,
  data: z.output<typeof markPaidOutsideSchema>,
): Promise<CapabilityPreview> {
  const candidates = await loadPayoutCandidates(ctx.supabase, ctx.organisationId);
  const item = candidates.find((c) => c.basis === "outside_file" && c.targetId === data.itemId);
  if (!item) {
    throw new MutationError(
      "invalid",
      "Only a payslip a released run's bank file left out, still owed, can be paid outside the file.",
    );
  }
  let on = data.paidOn ? formatDate(data.paidOn) : "";
  if (data.lineId) {
    const line = await debitOrRefuse(ctx, data.lineId);
    if (line.amountKobo !== item.amountKobo) {
      throw new MutationError(
        "invalid",
        "The debit is a different amount from the payslip's net pay.",
      );
    }
    on = formatDate(line.valueDate);
  }
  return {
    summary: `Records ${describeCandidate(item)} (${formatNaira(item.amountKobo)}) as paid outside the file on ${on}: no supplementary file will pay it.`,
    changes: [{ label: "Payslip", before: "Outstanding", after: "Paid outside the file" }],
  };
}

export const confirmPayoutMatchSpec: MutationSpec<
  typeof confirmPayoutMatchSchema,
  { groupId: string }
> = {
  area: ["collections", "payroll"],
  schema: confirmPayoutMatchSchema,
  roles: PAYOUT_MATCHERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: groupId, error } = await supabase.rpc("confirm_payout_match", {
      p_organisation_id: organisationId,
      p_line_id: data.lineId,
      p_basis: data.basis,
      p_target_id: data.targetId,
      p_reason: data.reason,
    });
    if (error) fromPayoutMatchDbError(error);
    return { groupId: groupId! };
  },
};

export const reversePayoutMatchSpec: MutationSpec<
  typeof reversePayoutMatchSchema,
  { groupId: string }
> = {
  area: ["collections", "payroll"],
  schema: reversePayoutMatchSchema,
  roles: PAYOUT_MATCHERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("reverse_payout_match", {
      p_organisation_id: organisationId,
      p_group_id: data.groupId,
      p_reason: data.reason,
    });
    if (error) fromPayoutMatchDbError(error);
    return { groupId: data.groupId };
  },
};

export const markPaidOutsideSpec: MutationSpec<typeof markPaidOutsideSchema, { groupId: string }> =
  {
    area: ["collections", "payroll"],
    schema: markPaidOutsideSchema,
    roles: PAYOUT_MATCHERS,
    run: async ({ supabase, organisationId, data }) => {
      const { data: groupId, error } = await supabase.rpc("mark_paid_outside_file", {
        p_organisation_id: organisationId,
        p_item_id: data.itemId,
        p_reason: data.reason,
        ...(data.lineId ? { p_line_id: data.lineId } : {}),
        ...(data.paidOn ? { p_paid_on: data.paidOn } : {}),
      });
      if (error) fromPayoutMatchDbError(error);
      return { groupId: groupId! };
    },
  };
