import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { addDays, formatDate } from "@/lib/dates";
import {
  LEAVER_CATEGORIES,
  LEAVER_CATEGORY_LABELS,
  isLeaverCategory,
} from "@/lib/offboarding/presets";
import { offboardPin } from "@/server/capabilities/offboarding-previews";
import { loadOwnWorkerIds } from "@/server/capabilities/hr-card-data";
import { organisationToday } from "@/server/business/contracts-data";
import type { MutationContext } from "@/server/identity/mutate";
import {
  endEmploymentWithNoticeSpec,
  type EmploymentEnded,
  type EndEmploymentWithNoticeInput,
} from "@/server/people/offboarding";
import { createOffCycleRunSpec } from "@/server/payroll/runs";

import type { CardConfig, CardContext } from "./cards";
import { WHO, WHO_FIELDS, key, loadIndex, selectionIds, text } from "./onboarding-cards";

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
    .describe("Why the notice differs from the preset, in the person's own words."),
});

/**
 * Who among `ids` is on an undecided probation (slice L2.18), as the person reads them: ending
 * their employment is the probation's own decision, made on the employee's page so the decision
 * is recorded (end_probation_employment). Claude default under the owner's delegation, 5 Dec 2026.
 */
export async function loadUndecidedProbationIds(
  ctx: ReadCtx,
  ids: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (ids.length === 0) return out;
  const { data: probations, error } = await ctx.supabase
    .from("worker_probations")
    .select("id, worker_id")
    .eq("organisation_id", ctx.organisationId)
    .in("worker_id", [...ids]);
  if (error) throw new Error(`Could not read the probations (${error.code})`);
  if (!probations || probations.length === 0) return out;
  const { data: decided, error: decidedError } = await ctx.supabase
    .from("probation_decisions")
    .select("probation_id")
    .eq("organisation_id", ctx.organisationId)
    .in(
      "probation_id",
      probations.map((p) => p.id),
    );
  if (decidedError)
    throw new Error(`Could not read the probation decisions (${decidedError.code})`);
  const done = new Set((decided ?? []).map((d) => d.probation_id));
  for (const p of probations) if (!done.has(p.id)) out.add(p.worker_id);
  return out;
}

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
  const noticeDays = text(raw, "noticeDays", 10);
  const noticeReason = text(raw, "noticeReason", 600);
  if (noticeDays && !noticeReason) {
    return "Say why the notice differs from preset A, in the person's own words.";
  }
  if (noticeReason && !noticeDays) return "Say the notice days that reason is for.";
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
    const n = onProbation.size;
    return `${n} of these people ${n === 1 ? "is" : "are"} on probation with no decision yet. End their employment on their page, under Probation, so the decision is recorded; preset A gives the notice during probation there.`;
  }
  return {
    workerIds: ids,
    endDate,
    category,
    reason,
    ...(noticeDays ? { noticeDays, noticeReason } : {}),
    // A redundancy's Labour Act s.20 points are on the card; pressing Confirm confirms them.
    ...(category === "redundancy" ? { redundancyConfirmed: "on" } : {}),
  };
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
      "The pay date, YYYY-MM-DD. Leave it out to pay on their last working day, when final pay is due (today once that has passed).",
    ),
});

export interface Leaver {
  id: string;
  name: string;
  staffId: string;
  endDate: string;
}

/** Employees with a last working day set, as the person reads them (RLS). */
export async function loadLeavers(ctx: ReadCtx): Promise<Leaver[]> {
  const { data, error } = await ctx.supabase
    .from("workers")
    .select("id, first_name, last_name, staff_id, end_date")
    .eq("organisation_id", ctx.organisationId)
    .not("end_date", "is", null)
    .order("end_date", { ascending: false })
    .limit(2000);
  if (error) throw new Error(`Could not read the leavers (${error.code})`);
  return (data ?? []).flatMap((w) =>
    w.end_date
      ? [
          {
            id: w.id,
            name: `${w.first_name} ${w.last_name}`.trim(),
            staffId: w.staff_id,
            endDate: w.end_date,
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
  const lastDay = chosen
    .map((c) => c.endDate)
    .sort()
    .at(-1)!;
  const asked = text(raw, "payDate", 20);
  if (asked && !/^\d{4}-\d{2}-\d{2}$/.test(asked)) return "Say the pay date as a date.";
  const payDate = asked || (lastDay > today ? lastDay : today);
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
  return {
    rows: leavers
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
      .map((l) => ({
        label: `${l.name} · ${l.staffId}`,
        after: `Last day ${formatDate(l.endDate)}; final pay due ${formatDate(l.endDate)}${data.payDate > l.endDate ? "; this run pays later" : ""}`,
      })),
    note:
      late > 0
        ? `${late} ${late === 1 ? "leaver's" : "leavers'"} final pay is due before ${formatDate(data.payDate)}.`
        : undefined,
  };
}

/** The leavers' last days and statuses: Confirm refuses if any moved. */
async function finalPayPin(ctx: ReadCtx, data: { workerIds: string[] }): Promise<string> {
  const { data: rows, error } = await ctx.supabase
    .from("workers")
    .select("id, status, start_date, end_date")
    .eq("organisation_id", ctx.organisationId)
    .in("id", data.workerIds)
    .order("id");
  if (error) throw new Error(`Could not read the leavers (${error.code})`);
  return sha256Hex(JSON.stringify(rows ?? []));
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
      "Ends employment for named employees (or everyone in a department or at a site) on one last working day, with the leaving reason. Offboarding preset A pre-fills each person's notice; the card shows shifts that open, notice worked or paid in lieu, and when final pay is due. Never one's own record. The final-pay run is a separate card.",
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
