import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { addDays, formatDate } from "@/lib/dates";
import {
  LEAVER_CATEGORIES,
  LEAVER_CATEGORY_LABELS,
  inLieuByDefault,
  isLeaverCategory,
} from "@/lib/offboarding/presets";
import { noticeInLieuWarning } from "@/lib/offboarding/probation-ending";
import { offboardPin } from "@/server/capabilities/offboarding-previews";
import { loadOwnWorkerIds } from "@/server/capabilities/hr-card-data";
import { organisationToday } from "@/server/business/contracts-data";
import type { MutationContext } from "@/server/identity/mutate";
import {
  endEmploymentWithNoticeSchema,
  endEmploymentWithNoticeSpec,
  loadOffboardingNotices,
  loadProbationEndedIds,
  loadUndecidedProbationIds,
  planOffboard,
  probationRefusal,
  type EmploymentEnded,
  type EndEmploymentWithNoticeInput,
} from "@/server/people/offboarding";
import { loadStandingNoticeItemWorkerIds } from "@/server/payroll/final-pay";
import { createOffCycleRunSpec } from "@/server/payroll/runs";
import { readAllById } from "@/server/supabase/read-all";

import type { CardConfig, CardContext } from "./cards";
import { WHO, WHO_FIELDS, key, loadIndex, selectionIds, shownWho, text } from "./onboarding-cards";

/**
 * Slice L2.14 (docs/LIRA.md "What L2.14 built"): the offboarding card and the final-pay run card.
 *
 * - `people.end_employment`: "end the 14 cleaners at Victoria Island on 31 January, season over"
 *   gives one card: each person, the shifts that open, preset A's notice (worked or paid in lieu),
 *   when final pay is due and, for the roles that see pay, the payroll engine's estimate. Confirm
 *   runs the employee page's own spec (endEmploymentWithNoticeSpec) as the person through
 *   cards.ts: owner, super admin, admin and HR, the People area, Zod, the database's checks (all
 *   or nothing, never one's own record) and the `lira` audit channel.
 * - `payroll.create_off_cycle_run`, final pay only (owner, 3 Dec 2026, answer 9): "prepare the
 *   final pay for them" prepares the final-pay off-cycle draft for leavers named by name or staff
 *   ID, in one pay period, paid by default on their last day (or today once that has passed). It
 *   runs the payroll screen's own spec (createOffCycleRunSpec) as the person (owner, super admin,
 *   HR). Lira never approves, returns or releases it, makes its bank file or marks it paid; a
 *   different person approves it (rule 10).
 *
 * Names and staff IDs from the model, never ids: the prepare steps find people as the person.
 * The model gets the card's sentence (counts and dates; pay totals only for roles that see pay on
 * screen), never personal numbers or contact details.
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** A card's reason row is at most 200 characters (cards.ts shows every value in full). */
const CARD_REASON_MAX = 200;

const END_INPUT = z.object({
  ...WHO,
  endDate: z.string().describe("The last working day, YYYY-MM-DD, as the person said it."),
  category: z
    .enum(LEAVER_CATEGORIES)
    .describe(
      "Why they leave: resigned, dismissed, redundancy, contract_ended, end_of_season or other. Ask the person when they didn't say.",
    ),
  reason: z
    .string()
    .describe(
      "Why they leave, in the person's own words, 3 to 200 characters. No phone, account or ID numbers.",
    ),
  noticeDays: z
    .number()
    .int()
    .optional()
    .describe(
      "Only when the person asks to change preset A's notice: the working days of notice for everyone on this card (0 to 260). Needs noticeReason. Leave it out to use the preset.",
    ),
  noticeReason: z
    .string()
    .optional()
    .describe(
      "Why the notice or the pay in lieu differs from the preset, in the person's own words.",
    ),
  noticeOn: z
    .string()
    .optional()
    .describe(
      "The day notice was given, YYYY-MM-DD, only when the person says it; never after today or the last day. Leave it out for today.",
    ),
  noticeInLieu: z
    .enum(["yes", "no"])
    .optional()
    .describe(
      "Only when the person asks: yes or no, whether the notice days not worked by the last day are paid in lieu. Leave it out to follow the reason (not paid for a resignation or a contract or season ending, paid otherwise). Needs noticeReason.",
    ),
});

/** For the tests: the probation read lives with the spec (src/server/people/offboarding.ts). */
export { loadUndecidedProbationIds };

/** A number or a numeric string from the model, as text ("" when absent). */
function numberText(raw: Raw, field: string): string {
  const value = Object.hasOwn(raw, field) ? raw[field] : undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? value.trim().slice(0, 10) : "";
}

/** At most this many refusals are named in a card's refusal message. */
const NAMED_REFUSALS = 5;

async function prepareEnd(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const category = text(raw, "category", 40);
  if (!isLeaverCategory(category)) {
    return "Say why they are leaving: resigned, dismissed, redundancy, contract ended, end of season or other.";
  }
  const reason = text(raw, "reason", 600);
  if (reason.length < 3) return "Say why they are leaving, in the person's own words.";
  if (reason.length > CARD_REASON_MAX) {
    return `Keep the reason under ${CARD_REASON_MAX} characters on a card, or end their employment on the employee's page.`;
  }
  const endDate = text(raw, "endDate", 20);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return "Say the last working day as a date.";
  const noticeDays = numberText(raw, "noticeDays");
  const noticeReason = text(raw, "noticeReason", 600);
  const noticeOn = text(raw, "noticeOn", 20);
  if (noticeOn && !/^\d{4}-\d{2}-\d{2}$/.test(noticeOn))
    return "Say the day notice was given as a date.";
  // "yes" or "no" (text, so that "no" survives the card's form-style values).
  const inLieuText = text(raw, "noticeInLieu", 10).toLowerCase();
  if (inLieuText && inLieuText !== "yes" && inLieuText !== "no") {
    return "Say whether the notice after the last day is paid in lieu: yes or no.";
  }
  const inLieu = inLieuText ? inLieuText === "yes" : null;
  // Only a choice that differs from the leaving reason's default is a change (needing a reason).
  const noticeInLieu = inLieu !== null && inLieu !== inLieuByDefault(category) ? inLieu : null;
  const changed = Boolean(noticeDays) || noticeInLieu !== null;
  if (changed && !noticeReason) {
    return "Say why the notice or the pay in lieu differs from preset A, in the person's own words.";
  }
  if (noticeReason && !changed) return "Say the notice days or the pay in lieu that reason is for.";
  if (noticeReason.length > CARD_REASON_MAX) {
    return `Keep the notice reason under ${CARD_REASON_MAX} characters on a card.`;
  }
  const index = await loadIndex(ctx);
  const ids = selectionIds(index, raw);
  if (typeof ids === "string") return ids;
  const own = await loadOwnWorkerIds(ctx);
  if (ids.some((id) => own.has(id))) return "Someone else ends your own employment.";
  const onProbation = await loadUndecidedProbationIds(ctx, ids);
  if (onProbation.size > 0) {
    return `${probationRefusal(onProbation.size)} Preset A gives the notice during probation there.`;
  }
  const prepared: Raw = {
    workerIds: ids,
    endDate,
    category,
    reason,
    ...(noticeDays ? { noticeDays } : {}),
    ...(changed ? { noticeReason } : {}),
    ...(noticeOn ? { noticeOn } : {}),
    ...(noticeInLieu !== null ? { noticeInLieu: noticeInLieu ? "yes" : "no" } : {}),
    // A redundancy's Labour Act s.20 points are on the card; pressing Confirm confirms them.
    ...(category === "redundancy" ? { redundancyConfirmed: "on" } : {}),
  };
  // Security review L2: when anyone can't be ended, no card (the ending is all or nothing).
  const parsed = endEmploymentWithNoticeSchema.safeParse(prepared);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "That ending isn't valid.";
  const plan = await planOffboard(ctx, parsed.data, { pay: false });
  const refused = plan.people.filter((p) => p.refusal);
  if (refused.length > 0) {
    const named = refused
      .slice(0, NAMED_REFUSALS)
      .map((p) => `${p.name ?? "Someone"}: ${p.refusal}`)
      .join("; ");
    const more =
      refused.length > NAMED_REFUSALS ? `; and ${refused.length - NAMED_REFUSALS} more` : "";
    return `Nobody can be ended on this card: ${refused.length} of ${plan.people.length} can't be (${named}${more}). Ask again without them, or end them on their page.`;
  }
  return { ...prepared, ...shownWho(index, raw) };
}

// ---------------------------------------------------------------------------------------------
// The final-pay run
// ---------------------------------------------------------------------------------------------

/** Leavers on one final-pay card: each is a row, beside the run's totals. */
const MAX_LEAVERS = 20;

const FINAL_PAY_INPUT = z.object({
  people: z
    .string()
    .describe(
      "The leavers, by full name or staff ID, comma-separated: employees whose employment has ended or ends, with their last day in one pay period.",
    ),
  payDate: z
    .string()
    .optional()
    .describe(
      "The pay date, YYYY-MM-DD. Leave it out to pay on their last working day, when final pay is due (today once that has passed). Leavers with different last days still ahead need one card each.",
    ),
});

export interface Leaver {
  id: string;
  name: string;
  staffId: string;
  endDate: string;
  /** The current employment's start (L2.20: a probation ending of this employment only). */
  startDate: string | null;
}

/** Employees with a last working day set, as the person reads them (RLS). */
export async function loadLeavers(ctx: ReadCtx): Promise<Leaver[]> {
  const { data, error } = await readAllById(() =>
    ctx.supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id, start_date, end_date")
      .eq("organisation_id", ctx.organisationId)
      .not("end_date", "is", null),
  );
  // Latest first.
  data.sort((a, b) => (b.end_date ?? "").localeCompare(a.end_date ?? ""));
  if (error) throw new Error(`Could not read the leavers (${error.code})`);
  return (data ?? []).flatMap((w) =>
    w.end_date
      ? [
          {
            id: w.id,
            name: `${w.first_name} ${w.last_name}`.trim(),
            staffId: w.staff_id,
            endDate: w.end_date,
            startDate: w.start_date ?? null,
          },
        ]
      : [],
  );
}

function findLeaver(leavers: readonly Leaver[], value: string): Leaver | string {
  const k = key(value);
  const byStaffId = leavers.filter((p) => key(p.staffId) === k);
  if (byStaffId.length === 1) return byStaffId[0]!;
  const byName = leavers.filter((p) => key(p.name) === k);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1)
    return `${byName.length} leavers are called ${value}. Name them by staff ID.`;
  return `${value} has no last working day set. End their employment first.`;
}

function names(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,;\n]+/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

async function prepareFinalPay(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const listed = names(text(raw, "people", 4000));
  if (listed.length === 0) return "Name the leavers whose final pay to prepare.";
  if (listed.length > MAX_LEAVERS) {
    return `A card prepares final pay for up to ${MAX_LEAVERS} leavers. Use the payroll screen for more.`;
  }
  const leavers = await loadLeavers(ctx);
  const chosen: Leaver[] = [];
  for (const one of listed) {
    const found = findLeaver(leavers, one);
    if (typeof found === "string") return found;
    if (!chosen.some((c) => c.id === found.id)) chosen.push(found);
  }
  const own = await loadOwnWorkerIds(ctx);
  if (chosen.some((c) => own.has(c.id))) return "Someone else prepares your own final pay.";
  const periods = new Map<string, { start: string; end: string }>();
  for (const endDate of new Set(chosen.map((c) => c.endDate))) {
    const { data, error } = await ctx.supabase.rpc("payroll_period", {
      p_organisation_id: ctx.organisationId,
      p_date: endDate,
    });
    const p = data?.[0];
    if (error || !p) return "The pay period couldn't be read just now. Try again in a minute.";
    periods.set(p.period_start, { start: p.period_start, end: p.period_end });
  }
  if (periods.size !== 1) {
    return "Their last days fall in different pay periods. Prepare one card per pay period.";
  }
  const period = [...periods.values()][0]!;
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const lastDays = [...new Set(chosen.map((c) => c.endDate))].sort();
  // Money review M3: final pay is due on each leaver's last day, so leavers whose last days differ
  // while some are still ahead get one card per last day (one run would pay someone late).
  if (lastDays.length > 1 && lastDays.some((d) => d > today)) {
    return "Their last days differ and some are still ahead. Prepare one card per last day, so each is paid when final pay is due.";
  }
  const asked = text(raw, "payDate", 20);
  if (asked && !/^\d{4}-\d{2}-\d{2}$/.test(asked)) return "Say the pay date as a date.";
  // The earliest due date not before today, else today.
  const payDate = asked || (lastDays.find((d) => d >= today) ?? today);
  if (payDate < period.start) return "The pay date can't be before the pay period starts.";
  if (payDate > addDays(period.end, 45)) {
    return "That pay date is more than 45 days after the period. Prepare this final pay on the payroll screen.";
  }
  return {
    periodStart: period.start,
    payDate,
    reason: "final_pay",
    note: "Final pay for leavers, prepared with Lira",
    workerIds: chosen.map((c) => c.id).sort(),
  };
}

/** Each leaver's last day and when their final pay is due, before the run's totals. */
async function finalPayContext(
  ctx: ReadCtx,
  data: { workerIds: string[]; payDate: string },
): Promise<CardContext> {
  const leavers = (await loadLeavers(ctx)).filter((l) => data.workerIds.includes(l.id));
  const late = leavers.filter((l) => data.payDate > l.endDate).length;
  // Slice L2.20 (money review L1 and re-review): with no notice recorded for this ending the
  // run's Earnings step can't pre-fill notice in lieu; the card says so (warn only) unless pay in
  // lieu of notice already stands for the current employment. Reads fail toward the warning.
  const startDates = new Map(leavers.map((l) => [l.id, l.startDate] as const));
  const [notices, probationEnded, noticeItems] = await Promise.all([
    loadOffboardingNotices(
      ctx.supabase,
      ctx.organisationId,
      new Map(leavers.map((l) => [l.id, l.endDate])),
    ),
    loadProbationEndedIds(ctx.supabase, ctx.organisationId, startDates),
    loadStandingNoticeItemWorkerIds(ctx.supabase, ctx.organisationId, startDates),
  ]);
  return {
    rows: leavers
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
      .map((l) => {
        const warning = noticeInLieuWarning({
          endedInProbation: probationEnded.has(l.id),
          noticeRecorded: notices.has(l.id),
          hasNoticeItem: noticeItems.has(l.id),
        });
        return {
          label: `${l.name} · ${l.staffId}`,
          after: `Last day ${formatDate(l.endDate)}; final pay due ${formatDate(l.endDate)}${data.payDate > l.endDate ? "; this run pays later" : ""}${warning ? `. ${warning}` : ""}`,
        };
      }),
    note:
      late > 0
        ? `${late} ${late === 1 ? "leaver's" : "leavers'"} final pay is due before ${formatDate(data.payDate)}.`
        : undefined,
  };
}

/**
 * The leavers' last days and statuses, the pay-rate versions in force on each last day and their
 * payroll adjustments (money review L3): Confirm refuses if any moved since the card's figures.
 */
async function finalPayPin(ctx: ReadCtx, data: { workerIds: string[] }): Promise<string> {
  const { data: rows, error } = await ctx.supabase
    .from("workers")
    .select("id, status, start_date, end_date")
    .eq("organisation_id", ctx.organisationId)
    .in("id", data.workerIds)
    .order("id");
  if (error) throw new Error(`Could not read the leavers (${error.code})`);
  const endOf = new Map((rows ?? []).map((w) => [w.id, w.end_date]));
  const [{ data: rates, error: ratesError }, { data: adjustments, error: adjError }] =
    await Promise.all([
      readAllById(() =>
        ctx.supabase
          .from("pay_rates")
          .select("id, worker_id, pay_type, effective_from, effective_to, created_at")
          .eq("organisation_id", ctx.organisationId)
          .in("worker_id", data.workerIds),
      ),
      readAllById(() =>
        ctx.supabase
          .from("payroll_adjustments")
          .select("id, run_id, worker_id, kind, amount_kobo::text, created_at")
          .eq("organisation_id", ctx.organisationId)
          .in("worker_id", data.workerIds),
      ),
    ]);
  if (ratesError) throw new Error(`Could not read the pay rates (${ratesError.code})`);
  if (adjError) throw new Error(`Could not read the adjustments (${adjError.code})`);
  const inForce = (rates ?? []).filter((r) => {
    const end = endOf.get(r.worker_id);
    return !!end && r.effective_from <= end && (r.effective_to === null || r.effective_to >= end);
  });
  return sha256Hex(
    JSON.stringify({ workers: rows ?? [], rates: inForce, adjustments: adjustments ?? [] }),
  );
}

const runLink = (result: unknown) => {
  const id =
    typeof result === "object" && result !== null ? (result as { runId?: unknown }).runId : null;
  return typeof id === "string" && /^[0-9a-f-]{36}$/.test(id)
    ? { href: `/app/payroll/${id}`, label: "Open the final-pay run" }
    : { href: "/app/payroll", label: "Open payroll" };
};

export const OFFBOARDING_CARDS: Readonly<Record<string, CardConfig>> = {
  "people.end_employment": {
    spec: endEmploymentWithNoticeSpec,
    title: "End employment",
    toolInput: END_INPUT,
    fields: {
      ...WHO_FIELDS,
      endDate: null,
      category: null,
      reason: "Reason",
      noticeDays: null,
      noticeReason: "Why the notice differs",
      noticeOn: null,
      noticeInLieu: null,
    },
    refuse: {
      workerIds: "Name the employees; Lira finds them.",
      redundancyConfirmed:
        "The person confirms the Labour Act s.20 points themselves, by pressing Confirm on the card.",
    },
    prepare: prepareEnd,
    pin: (ctx, data: EndEmploymentWithNoticeInput) => offboardPin(ctx, data),
    pinMessage:
      "These people, their notice or the preset changed since the card was made. Ask Lira again.",
    // Up to 30 people, plus the reason, the preset, notice, s.20 points and the pay rows.
    maxRows: 40,
    toolDescription:
      "Ends employment for named employees (or everyone in a department or at a site) on one last working day, with the leaving reason. Offboarding preset A pre-fills each person's notice from the day it was given; the card shows shifts that open, notice worked or paid in lieu, and when final pay is due. Never one's own record or an undecided probation: someone on probation with no decision (who \"failed probation\", say) is refused whatever the date or reason, as their employment ends on their page, under Probation, so say so without asking for details. The final-pay run is a separate card.",
    done: (result) => {
      const r = result as EmploymentEnded;
      const n = r.ended;
      return {
        message: `Employment ended for ${n} ${n === 1 ? "person" : "people"} on ${formatDate(r.endDate)}. Final pay is due by ${formatDate(r.endDate)}: ask Lira to prepare the final-pay run, or open Payroll.`,
        link: { href: "/app/people", label: "Open People" },
      };
    },
    revalidate: [{ path: "/app/people", type: "layout" }],
  },
  "payroll.create_off_cycle_run": {
    spec: createOffCycleRunSpec,
    title: "Prepare final pay",
    toolInput: FINAL_PAY_INPUT,
    fields: { people: null, payDate: null },
    refuse: {
      workerIds: "Name the leavers; Lira finds them.",
      reason:
        "Lira prepares only a final-pay run. Other off-cycle runs are made on the payroll screen.",
      note: "Lira writes the run's note.",
      periodStart: "Lira works out the pay period from their last day.",
    },
    prepare: prepareFinalPay,
    context: finalPayContext,
    pin: finalPayPin,
    pinMessage: "A leaver's last day changed since the card was made. Ask Lira again.",
    toolDescription:
      "Prepares the final-pay off-cycle draft for leavers named by name or staff ID, in one pay period, worked out by the payroll engine. Pay in lieu of leave and notice are added on the run's Earnings step. Lira never approves, releases or pays it: a different person approves it.",
    done: (result) => ({
      message:
        "Final-pay run prepared as a draft. Add pay in lieu of leave and notice on its Earnings step (notice days come from the ending); a different person approves it.",
      link: runLink(result),
    }),
    revalidate: [{ path: "/app/payroll", type: "layout" }],
  },
};

/** For the tests and the docs: the leaving reasons the card accepts. */
export const LEAVER_CATEGORY_TEXT = LEAVER_CATEGORIES.map((c) => LEAVER_CATEGORY_LABELS[c]);
