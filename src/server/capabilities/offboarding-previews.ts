import "server-only";

import { createHash } from "node:crypto";

import { formatDate } from "@/lib/dates";
import {
  LEAVER_CATEGORY_LABELS,
  OFFBOARDING_PRESET,
  REDUNDANCY_CHECKS,
  daysText,
} from "@/lib/offboarding/presets";
import type { MutationContext } from "@/server/identity/mutate";
import {
  money,
  noticeText,
  planOffboard,
  type EndEmploymentWithNoticeInput,
  type OffboardPerson,
  type OffboardPlan,
  type endEmploymentWithNoticeSchema,
} from "@/server/people/offboarding";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * The End employment preview (slice L2.14): the employee page's confirm and Lira's
 * `people.end_employment` card. Per person: the last day, preset A's notice (worked or paid in
 * lieu), the shifts and leave left, the final-pay due date and, for the roles that see pay, the
 * payroll engine's estimate. Names and staff IDs only; no personal data.
 */

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

/** Card values are at most 200 characters (cards.ts); a person's row drops detail to fit. */
const MAX_VALUE = 200;

function personAfter(p: OffboardPerson, plan: OffboardPlan): string {
  if (p.refusal) return p.refusal;
  const pay = p.pay
    ? `final pay ${money(p.pay.netKobo)} net (est.)${p.pay.leaveInLieuDays > 0 ? `, ${daysText(p.pay.leaveInLieuDays)} leave in lieu` : ""}`
    : null;
  const leave =
    p.leaveApproved + p.leavePending > 0
      ? `leave after it: ${p.leaveApproved} approved, ${p.leavePending} pending`
      : null;
  const shifts = count(p.futureShifts, "shift opens", "shifts open");
  const full = [
    `Leaves ${formatDate(plan.endDate)}`,
    noticeText(p),
    shifts,
    leave,
    `final pay due ${formatDate(p.finalPayDueOn)}`,
    pay,
  ].filter((x): x is string => Boolean(x));
  const text = full.join("; ");
  if (text.length <= MAX_VALUE) return text;
  // Drop the detail the person can open on the employee's page, never the notice or the pay.
  const short = [
    `Leaves ${formatDate(plan.endDate)}`,
    noticeText(p),
    shifts,
    `pay due ${formatDate(p.finalPayDueOn)}`,
    p.pay ? `${money(p.pay.netKobo)} net (est.)` : null,
  ].filter((x): x is string => Boolean(x));
  return short.join("; ");
}

export function describeOffboard(
  plan: OffboardPlan,
  data: Pick<EndEmploymentWithNoticeInput, "noticeDays" | "noticeInLieu">,
): CapabilityPreview {
  const refused = plan.people.filter((p) => p.refusal);
  const leaving = plan.people.filter((p) => !p.refusal);
  const inLieu = leaving.filter((p) => p.outcome === "in_lieu").length;
  const worked = leaving.filter((p) => p.outcome === "worked").length;
  const notOwed = leaving.filter((p) => p.outcome === "not_owed" && p.noticeDays > 0).length;
  const category = LEAVER_CATEGORY_LABELS[plan.category];
  let summary: string;
  if (refused.length > 0) {
    summary = `Nobody can be ended yet: ${count(refused.length, "person", "people")} of ${plan.people.length} can't be.`;
  } else {
    const pay =
      plan.showPay && plan.totals
        ? ` Estimated final pay ${money(plan.totals.netKobo)} net in all, from the payroll engine.`
        : plan.showPay && plan.payUnavailable
          ? " The final-pay estimate couldn't be worked out now; the final-pay run works it out."
          : "";
    summary = `Ends employment for ${count(leaving.length, "person", "people")} on ${formatDate(plan.endDate)} (${category.toLowerCase()}). Notice from ${formatDate(plan.noticeOn)}: ${worked} worked, ${inLieu} paid in lieu${notOwed > 0 ? `, ${notOwed} not paid in lieu` : ""}. Final pay is due by ${formatDate(plan.endDate)}.${pay}`;
  }
  const changes: CapabilityPreview["changes"] = [
    { label: "Leaving because", after: category },
    {
      label: "Preset",
      after: `${OFFBOARDING_PRESET.letter}, ${OFFBOARDING_PRESET.label}. Confirm with an adviser.`,
    },
    ...plan.people.map((p) => ({
      label: p.name ? `${p.name} · ${p.staffId ?? ""}` : "Not found",
      before: "Active",
      after: personAfter(p, plan),
    })),
  ];
  changes.splice(1, 0, { label: "Notice given on", after: formatDate(plan.noticeOn) });
  if (data.noticeInLieu !== null) {
    changes.push({
      label: "Pay in lieu of notice",
      after: data.noticeInLieu
        ? "Paid for the working days of notice after the last day, for everyone here"
        : "Not paid, for everyone here",
    });
  }
  if (data.noticeDays !== null) {
    changes.push({
      label: "Notice days",
      after: `${data.noticeDays} for everyone here, in place of the preset`,
    });
  }
  if (plan.category === "redundancy") {
    REDUNDANCY_CHECKS.forEach((check, i) =>
      changes.push({ label: `Labour Act s.20, point ${i + 1}`, after: `You confirm: ${check}` }),
    );
  }
  if (refused.length === 0 && plan.showPay) {
    if (plan.totals) {
      changes.push({
        label: "Final pay, all (estimate)",
        after: `${money(plan.totals.netKobo)} net, ${money(plan.totals.grossKobo)} gross. The final-pay run works it out again.`,
      });
    } else if (plan.payUnavailable) {
      changes.push({
        label: "Final pay, all (estimate)",
        after: "Couldn't be worked out now. The final-pay run works it out.",
      });
    }
    if (plan.regularPayDate && plan.regularPayDate > plan.endDate) {
      changes.push({
        label: "Regular run pays",
        after: `${formatDate(plan.regularPayDate)}, after final pay is due. Prepare a final-pay run instead.`,
      });
    }
  }
  return { summary, changes };
}

export const previewOffboard: PreviewFn<typeof endEmploymentWithNoticeSchema> = async (ctx) =>
  describeOffboard(await planOffboard(ctx, ctx.data), ctx.data);

/**
 * What an ending depends on: each person's state, preset A's notice for them, the day the notice
 * is given (the probation notice in force), the working days of notice after the last day and
 * whether a probation is still undecided (security review M1). Confirm refuses when any of it
 * moved. The pay estimate is left out: it only informs, and the final-pay run works it out again.
 */
export async function offboardPin(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: EndEmploymentWithNoticeInput,
): Promise<string> {
  const plan = await planOffboard(ctx, data, { pay: false });
  const shape = {
    endDate: plan.endDate,
    noticeOn: plan.noticeOn,
    probationNoticeDays: plan.probationNoticeDays,
    policyId: plan.policyId,
    people: plan.people.map((p) => [
      p.workerId,
      p.startDate,
      p.refusal,
      p.futureShifts,
      p.leavePending,
      p.leaveApproved,
      p.presetDays,
      p.noticeDays,
      p.noticeEndsOn,
      p.unworkedDays,
      p.outcome,
      p.probationUndecided,
    ]),
  };
  return createHash("sha256").update(JSON.stringify(shape), "utf8").digest("hex");
}
