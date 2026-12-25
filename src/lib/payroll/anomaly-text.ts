/**
 * What each payroll anomaly says on the run's Problems step (slice 5.2). Pure. Sentence case,
 * numbers first, no personal numbers: the detail holds ids, dates, counts and percentages.
 */

import { addDays, formatDate } from "@/lib/dates";
import { LATE_PART_HOW } from "@/lib/leave/no-shift-text";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira } from "@/lib/money";
import {
  cyclesText,
  leftOutDaysText,
  missedText,
  owedHereText,
  backTitle,
  oldDaysText,
  outsideText,
} from "@/lib/payroll/left-out";

export interface AnomalyText {
  title: string;
  body: string;
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

function num(detail: Record<string, unknown>, key: string): number {
  const v = detail[key];
  return typeof v === "number" ? v : 0;
}

/** Pay cycles an anomaly names: "2026-10-20/2026-11-19", with the days worked in them or not. */
function cycleList(detail: Record<string, unknown>, key: string) {
  const v = detail[key];
  return (Array.isArray(v) ? v : []).flatMap((x: unknown) => {
    const m =
      typeof x === "string"
        ? /^(\d{4}-\d\d-\d\d)\/(\d{4}-\d\d-\d\d)(?:\/(\d+))?(\/late)?$/.exec(x)
        : null;
    return m ? [{ start: m[1]!, end: m[2]!, days: Number(m[3] ?? 0), canRun: !m[4] }] : [];
  });
}

function str(detail: Record<string, unknown>, key: string): string | null {
  const v = detail[key];
  return typeof v === "string" ? v : null;
}

/**
 * The title and one-line body of an anomaly. `who` is the worker's name (or null for a run-level
 * one); `names` resolves worker ids in a shared-account group.
 */
export function describeAnomaly(
  code: string,
  detail: Record<string, unknown>,
  who: string | null,
  names: (workerId: string) => string = () => "A worker",
): AnomalyText {
  const name = who ?? "A worker";
  switch (code) {
    case "no_pay_rate":
      return {
        title: `No pay rate for part of the cycle · ${name}`,
        body: "Add a pay rate on their page, then recalculate. If you don't pay them here, a volunteer for example, choose Stop paying them here on the same page. This blocks the run.",
      };
    case "no_rostered_days":
      return {
        title: `No working days on the rota · ${name}`,
        body:
          detail.on_leave === true
            ? "They have approved leave in this cycle, but no shifts are planned on their other days either, so nothing counts as a working day. Shifts can't be added to days that have passed. Plan the days still to come, or remove the shifts planned after this cycle so their usual days count, then recalculate. This blocks the run."
            : "Nothing in the rota, their usual days or the company's days counts as a working day. Fix the working week, then recalculate. This blocks the run.",
      };
    case "no_tax_state":
      return {
        title: `No tax state · ${name}`,
        body: "PAYE goes to the worker's tax state. Add it on their page, then recalculate. This blocks the run.",
      };
    case "weekly_left_off":
      return {
        title: `Left off this week's run · ${name}`,
        body: `${str(detail, "reason") ?? "Their pay couldn't be worked out."} Nothing is paid to them on this run, and their approved days still show as unpaid. The others can be paid.`,
      };
    case "calculation_failed":
      if (detail.deduction_cut === true && detail.carry_settled_later === true) {
        // Slice 5.8: a later posted run already carried this worker on, so a new carry is lost.
        const later = str(detail, "period_start");
        return {
          title: `Deduction larger than the payment · ${name}`,
          body: `A later run${later ? ` (from ${formatDate(later)})` : ""} already settled this worker's carried deductions, so nothing this run cuts can carry forward. Lower or remove the deduction so it fits what the run pays. This blocks the run.`,
        };
      }
      if (detail.deduction_cut === true && (detail.capped === true || detail.clawback === true)) {
        // Slice 5.10 (money review round 2, L6): the one exception to "never block": a correction
        // or one-off run has no later run of its own to carry to.
        if (detail.no_cap_base === true) {
          return {
            title: `Deduction can't carry from this run · ${name}`,
            body: "This run pays nothing a deduction can come from (the one-third cap is ₦0), and a correction or one-off run can't carry anything to a later run. Remove the deduction here and move it to the next regular run, which carries what doesn't fit. This blocks the run.",
          };
        }
        const why =
          detail.taxable_limit === true
            ? "The clawback is more than the corrected payslip's taxable pay (less earlier clawbacks of it), so part of it would carry forward"
            : detail.capped === true
              ? "Clawbacks and deductions together are over a third of earned pay (Labour Act s.5(7)), so part of them would carry forward"
              : "The clawback is more than this run's pay can bear before tax, so part of it would carry forward";
        return {
          title: `Deduction can't carry from this run · ${name}`,
          body: `${why}, and a correction or one-off run can't carry anything to a later run. Lower the deduction to what fits (Explain shows the limit), or remove it here and add it to the next regular run, which carries the rest. This blocks the run.`,
        };
      }
      if (detail.deduction_cut === true) {
        // Slice 5.7b: a correction or one-off run can't carry a deduction to a later run.
        return {
          title: `Deduction larger than the payment · ${name}`,
          body: "On a correction or one-off run, deductions must fit what the run pays: nothing is carried to a later run. Lower or remove the deduction, or take it in the regular run. This blocks the run.",
        };
      }
      return {
        title: `Pay can't be worked out · ${name}`,
        body: "A leave deduction or a statutory deduction is larger than their pay. Check their leave and pay rate, then recalculate. This blocks the run.",
      };
    case "roster_pattern_unknown":
      return {
        title: `Working week guessed · ${name}`,
        body: "Days outside their employment were counted on the company's working days, because their own pattern isn't clear from the rota. Check the proration.",
      };
    case "leave_pay_missing":
      return {
        title: `Leave without a pay record · ${name}`,
        body: "An approved leave request has no pay percentage, so nothing was deducted for it. Check it with HR.",
      };
    case "open_timesheet_days": {
      const days = num(detail, "days");
      const reasons = Array.isArray(detail.reasons)
        ? (detail.reasons as unknown[]).filter((r): r is string => typeof r === "string")
        : [];
      return {
        title: `${plural(days, "timesheet day")} still open · ${str(detail, "site_name") ?? (str(detail, "site_id") ? "A site" : "No site")}`,
        body: `Pending or disputed days aren't paid in this run.${reasons.length > 0 ? ` Flags: ${reasons.join(", ").replace(/_/g, " ")}.` : ""} Mark this as checked to pay them next run.`,
      };
    }
    case "no_show_days":
      return {
        title: `${plural(num(detail, "days"), "no-show day")} · ${name}`,
        body: "No pay is docked automatically. Add a deduction with a reason if the company docks pay.",
      };
    case "rotation_days_not_deducted":
      return {
        title: `${plural(num(detail, "days"), "unapproved day")} off not deducted · ${name}`,
        body: `Rotation days not worked and not approved as off days or leave: ${shownDates(detail)}. Not deducted: confirm the contract clause in Settings > Payroll rules.`,
      };
    case "rotation_day_worked_later":
      return {
        title: `Deducted day now worked · ${name}`,
        body: `Deducted as an unapproved day off but now worked: add a refund adjustment. ${shownDates(detail)}.`,
      };
    case "leave_no_shift": {
      const days = num(detail, "days");
      const late = dateList(detail, "late");
      const part = dateList(detail, "late_part");
      const ask =
        days + late.length > 0
          ? "Say which were working days under Leave days with no shift on this run; or acknowledge to leave it as it is."
          : "Then acknowledge.";
      const parts: string[] = [];
      if (detail.whole_cycle === true) {
        parts.push(
          `They're on approved leave the whole cycle and no shifts were planned, so this run pays no salary, even for paid leave: ${rangeText(dateList(detail, "dates"))}.`,
        );
      } else if (days > 0) {
        parts.push(
          `Approved leave on days with no shift planned, counted as days off${detail.usual === true ? ", or on their usual working days after their last shift" : ""}: ${rangeText(dateList(detail, "dates"))}. Leave pay and the days worked may be wrong.`,
        );
      }
      if (detail.unclear === true) parts.push("Their week changes, so the app doesn't guess.");
      if (late.length > 0) {
        parts.push(
          `Leave approved after its cycle was paid, on days with no shift: ${rangeText(late)}. Nothing is taken back for those days.`,
        );
      }
      if (part.length > 0) {
        parts.push(
          `Leave approved after its cycle was paid, for someone who joined or left in that cycle: ${rangeText(part)}. Payroll can't work those days out again, so nothing changes by itself. ${LATE_PART_HOW}`,
        );
      }
      const total = days + late.length + part.length;
      return {
        title: `${plural(total, "leave day")} with no shift · ${name}`,
        body: `${parts.join(" ")} ${ask}`,
      };
    }
    case "leave_over_taken": {
      const amount = formatNaira(BigInt(str(detail, "amount_kobo") ?? "0"));
      const start = str(detail, "period_start");
      const end = str(detail, "period_end");
      const cycle = start && end ? ` in ${formatLeaveRange(start, end)}` : "";
      const pension =
        detail.after_tax === true
          ? ""
          : " Tick Counts toward pension if it came off basic, housing or transport.";
      return {
        title: `${amount} too much taken back for leave · ${name}`,
        body: `Leave${cycle} was taken back before other leave in that cycle was approved, so more came off than the pay for those days. To put it right, add an earning adjustment of ${amount} for them on this run, then acknowledge. First check it isn't already in this person's adjustments on this run (a reversed run's adjustments are copied across).${pension} Nothing is paid back by itself, and later runs won't ask about this amount again.`,
      };
    }
    // Slice 12.8c.
    case "leave_by_hand": {
      const range = (from: string, to: string) => {
        const [a, b] = [str(detail, from), str(detail, to)];
        return a && b ? formatLeaveRange(a, b) : "an earlier cycle";
      };
      const kobo = str(detail, "correction_kobo");
      const runs = (Array.isArray(detail.correction_runs) ? detail.correction_runs : [])
        .map(String)
        .map((r) => formatLeaveRange(r.slice(0, 10), r.slice(11)));
      const fixed = `${kobo ? `a deduction of ${formatNaira(BigInt(kobo))}` : "a deduction"} correcting that payslip${runs.length > 0 ? `, on the run for ${runs.join(" and ")}` : ""}`;
      const what = `Leave on ${range("from", "to")} was approved after a missed-worker or final-pay run had paid ${range("period_start", "period_end")} in full.`;
      return {
        title: `Late leave to check · ${name}`,
        body:
          detail.older === true
            ? `${what} Payroll doesn't take this one back by itself: it may have been settled by hand already. ${detail.corrected === true ? "There is ${fixed}: check it covers these days. " : ""}If it wasn't settled, add a deduction that corrects that payslip, or settle it outside payroll. Then acknowledge; it isn't asked again once this run is approved.`
            : `${what} Payroll takes it back by itself, and someone also added ${fixed}. If both are for this leave, remove the deduction where the run is still a draft, or give the difference back as an earning adjustment. Then acknowledge.`,
      };
    }
    case "rotation_leave_refused":
      return {
        title: `Leave over a deducted day · ${name}`,
        body: `Leave refused over a deducted day: settle with an adjustment. ${shownDates(detail)}.`,
      };
    // Slice 12.7. A shift can't be added once its day has passed, so each says what still works.
    case "rota_ends_early": {
      const n = num(detail, "days");
      return {
        title: `Days with no shift planned · ${name}`,
        body: `${plural(n, "working day")} with no shift planned, after the rota stops or around a move between places, ${n === 1 ? "is" : "are"} counted on the usual days: ${shownDates(detail)}. Plan any that haven't passed, and the start of the next cycle, then recalculate. Acknowledge if the usual days are right.`,
      };
    }
    case "rota_nothing_planned":
      return {
        title: `No shifts this cycle · ${name}`,
        body: `They have been on the rota, but nothing was planned for them in this pay cycle, so their usual days count. Acknowledge if that is right.`,
      };
    case "rota_short_with_leave":
      return {
        title: `Under two weeks, with leave · ${name}`,
        body: "They were employed for less than two weeks of this pay cycle, with leave in it. That can be too short to tell which days they normally work, so their pay can depend on whether the rota or the leave came first. Check their pay for the part cycle, and add an adjustment if it is wrong. Then acknowledge.",
      };
    case "rota_days_unrostered":
      return {
        title: `${plural(num(detail, "days"), "day")} worked without a shift · ${name}`,
        body: `The rota has them off on ${shownDates(detail)}, so each day is paid as an off day on top of salary. If the rota was never planned for them, choose "Use usual days" for them on this run. Acknowledge if they really came in on days off.`,
      };
    case "rotation_days_deducted": {
      const dates = Array.isArray(detail.dates)
        ? (detail.dates as unknown[]).filter((d): d is string => typeof d === "string")
        : [];
      const shown = dates
        .slice(0, 6)
        .map((d) => formatDate(d))
        .join(", ");
      const more = dates.length > 6 ? ` and ${dates.length - 6} more` : "";
      const open = num(detail, "open_days");
      return {
        title: `${plural(num(detail, "days"), "unapproved day")} off deducted · ${name}`,
        body: `Rotation days not worked and not approved as off days or leave: ${shown}${more}. Deducted at monthly gross × days ÷ working days on the rota in the cycle (owner's rule; confirm with an adviser).${open > 0 ? ` ${plural(open, "more day")} still open, not deducted.` : ""} Approve the day on the timesheet or as leave and recalculate to pay it.`,
      };
    }
    case "bank_missing":
      return {
        title: `No bank details · ${name}`,
        body: "Their pay can't go in the bank file until details are added and approved.",
      };
    case "bank_in_hold": {
      const ends = str(detail, "ends_at");
      return {
        title: `Bank details changing · ${name}`,
        body: ends
          ? `A new account is inside the 72-hour hold until ${formatDate(ends.slice(0, 10))}. Their pay uses the account on file until then.`
          : "A change to their bank details is waiting for a second approver.",
      };
    }
    case "bank_not_checked":
      return {
        title: `Bank details not checked · ${name}`,
        body: "The account came from the first import and was never checked with the bank. Check it on their page before the bank file.",
      };
    case "bank_unreadable":
      return {
        title: `Bank details can't be read · ${name}`,
        body: "The stored account number didn't pass its integrity check, so it was left out of the shared-account check. Ask HR to enter it again.",
      };
    case "bank_shared": {
      const ids = Array.isArray(detail.worker_ids)
        ? (detail.worker_ids as unknown[]).filter((r): r is string => typeof r === "string")
        : [];
      const count = Math.max(num(detail, "workers"), ids.length);
      const who2 = ids.map(names);
      const more = count > ids.length ? ` and ${count - ids.length} more` : "";
      return {
        title: `Shared bank account · ${plural(count, "worker")}`,
        body: `${who2.join(more ? ", " : " and ")}${more} share one account number. Check before approving.`,
      };
    }
    case "bank_shared_unchecked":
      return {
        title: "Shared accounts not checked",
        body: "The encryption key isn't set on this server, so account numbers couldn't be compared. Check for shared accounts another way.",
      };
    case "first_pay": {
      const start = str(detail, "start_date");
      return {
        title: `First pay · ${name}`,
        body: start
          ? `Joined ${formatDate(start)}. Pay is prorated by rota days.`
          : "Their first payslip.",
      };
    }
    case "final_pay": {
      const end = str(detail, "end_date");
      return {
        title: `Final pay · ${name}`,
        body: end
          ? `Leaves ${formatDate(end)}. Pay is prorated to their last day.`
          : "Their last payslip.",
      };
    }
    case "net_change": {
      const pct = num(detail, "percent");
      return {
        title: `${pct >= 0 ? "Up" : "Down"} ${Math.abs(pct)}% on last month · ${name}`,
        body: "Net pay moved more than 10% from their last posted payslip. Explain shows why.",
      };
    }
    case "deduction_cut":
      return {
        title: `Net pay cut to ₦0 · ${name}`,
        body: "Deductions were cut so net pay isn't negative; the rest carries to the next run.",
      };
    case "no_pension_details": {
      const missing = [detail.no_pfa ? "PFA" : null, detail.no_rsa_pin ? "RSA PIN" : null].filter(
        Boolean,
      );
      return {
        title: `No ${missing.join(" or ") || "pension details"} · ${name}`,
        body: "Pension is due this month. Add the details on their page before the pension schedule.",
      };
    }
    case "previous_not_posted": {
      const start = str(detail, "period_start");
      return {
        title: "The period before isn't posted",
        body: `The run${start ? ` from ${formatDate(start)}` : ""} isn't approved yet, so carried deductions and the 10% check can't be known. Approve it first, then recalculate. This blocks the run.`,
      };
    }
    case "recurring_not_carried":
      return {
        title: `Recurring item not carried · ${name}`,
        body: `Instalment ${num(detail, "next")} of ${num(detail, "of")} from the period before isn't on this run, because that run wasn't posted when this one was prepared. Use Carry next instalment below if it's due: it continues the same series, so it is never deducted twice.`,
      };
    case "on_off_cycle_run":
      // Slice 5.7b, money review L4.
      return {
        title: `On an off-cycle run not yet approved · ${name}`,
        body: "Left out of this run because a final-pay or missed-worker run for this period pays them, and that run isn't approved yet. Approve it, or discard it and recalculate this run, so they're paid once.",
      };
    case "leave_correction_pending":
      // Slice 5.7c, money review M4.
      return {
        title: `Leave correction waiting, not in this run · ${name}`,
        // Slice 12.8c: a run that only takes money off can't be approved, so it isn't offered here.
        body:
          detail.final_pay === true
            ? `${plural(num(detail, "arrears"), "unpaid or part-paid leave")} approved after their final pay is waiting, and no later payslip can take it. Agree it with them and settle it outside payroll, then acknowledge; it isn't asked again once this run is approved.`
            : `${num(detail, "arrears")} leave arrears and ${num(detail, "refunds")} leave refunds are waiting for this worker, who isn't in this run (they left, or a final-pay or missed-worker run pays them). Settle it with a correction run, or on their final pay.`,
      };
    case "not_paid_here_has_days": {
      // Slice 12.4: people paid outside Metalira are listed, never hidden.
      const has = leftOutDaysText({
        approvedDays: num(detail, "approved_days"),
        openDays: 0,
        leaveDays: num(detail, "leave_days"),
      });
      const owed = owedHereText(num(detail, "earlier_days"));
      return {
        title: `Not paid here, but has days or leave · ${name}`,
        body: [
          "The company pays them outside Metalira this pay cycle.",
          has
            ? `In it they have ${has}. This run pays none of that: pay it yourself, or say on their page that they're paid here again and recalculate.`
            : null,
          owed || null,
        ]
          .filter((x) => x !== null)
          .join(" "),
      };
    }
    case "paid_here_again": {
      // 12.4 review: a return is never quiet, and an unpaid returned cycle is said on every run.
      const since = str(detail, "since");
      const out = detail.excluded === true;
      const open = [missedText(cycleList(detail, "missed")), oldDaysText(num(detail, "old_days"))]
        .filter((x) => x !== "")
        .join(" ");
      const settled = num(detail, "settled");
      return {
        title: `${backTitle({ excluded: out, outside: null })} · ${name}`,
        body: [
          out
            ? "The company pays them outside Metalira in this pay cycle."
            : `The company paid them outside Metalira before. They're paid here again${since ? ` from ${formatDate(since)}` : ""}.`,
          open ? `${open} You see this on every run until then.` : null,
          settled > 0
            ? "Pay was marked as settled outside, or that was undone, since the last approved run: see the list on this run."
            : null,
        ]
          .filter((x) => x !== null)
          .join(" "),
      };
    }
    case "was_paid_outside": {
      const [c] = cycleList(detail, "cycle");
      return {
        title: `Was paid outside in this cycle · ${name}`,
        body: `${
          c
            ? outsideText({
                start: c.start,
                end: c.end,
                reason: str(detail, "reason") ?? "no reason kept",
                setAt: str(detail, "set_on") ?? c.start,
                setBy: str(detail, "set_by"),
              })
            : "The approved run left them out as paid outside Metalira. Check they weren't already paid."
        }${num(detail, "settled") > 0 ? " It was marked as settled outside, then undone: see the list on this run." : ""}`,
      };
    }
    case "paye_gap_outside": {
      const gap = cycleList(detail, "gap");
      return {
        title: `Paid elsewhere in the middle of the tax year: check PAYE · ${name}`,
        body: `They were paid here, then outside Metalira${gap.length > 0 ? ` (${cyclesText(gap)})` : ""}, then here again. The pay and PAYE from outside can't be recorded here yet, so those months count as months with no pay and this run may take too little PAYE. Work out what is due with your accountant.`,
      };
    }
    case "carry_settled_later": {
      // Slice 5.8: a full-pay off-cycle run for an earlier period than a posted run.
      const later = str(detail, "period_start");
      return {
        title: `Carried deduction already taken · ${name}`,
        body: `The run${later ? ` for the period from ${formatDate(later)}` : " of a later period"} already took this worker's carried deductions, so this run takes none.`,
      };
    }
    case "refund_uncollected_carry": {
      // Slice 5.8 (owner decision): a leave refund pays back arrears never recovered.
      // Whole naira in thousands groups ("20,000"), and kobo.
      const naira = str(detail, "naira")?.replace(/,/g, "") ?? null;
      const amount =
        naira !== null && /^\d{1,15}$/.test(naira)
          ? BigInt(naira) * 100n + BigInt(Math.trunc(num(detail, "kobo")))
          : null;
      return {
        title: `Refund includes ${amount === null ? "an amount" : formatNaira(amount)} not yet recovered from carried deductions · ${name}`,
        body: "The leave refund pays back the arrears in full, but part of them is still in this worker's carried deductions. Check it before submitting.",
      };
    }
    // Slice 5.9a: the tax adviser's answers of 24 Nov 2026.
    case "deduction_capped":
      return {
        title: `Other deductions capped at a third of earned pay · ${name}`,
        body: "Other deductions capped at a third of the period's earned pay (gross before recoveries, less unpaid leave arrears of this tax year); the rest carries forward (Labour Act s.5(7)). PAYE, pension and NHF came off in full.",
      };
    case "paye_overwithheld":
      return {
        title: `More PAYE withheld this year than is due · ${name}`,
        body: "PAYE already withheld this tax year is more than the tax due to date, so this payslip withholds ₦0. Explain shows the amount over; settle it with your tax adviser.",
      };
    case "nhf_not_deducted": {
      const why =
        detail.no_number === true
          ? "no NHF number is on file. Add it on their page, then recalculate"
          : detail.below_minimum_wage === true
            ? "their regular monthly pay is below the minimum wage"
            : "the NHF conditions aren't met";
      return {
        title: `NHF not taken · ${name}`,
        body: `Opted in to NHF, but ${why}.`,
      };
    }
    case "paye_not_withheld": {
      const amount =
        typeof detail.naira === "string"
          ? `₦${detail.naira}${typeof detail.kobo === "number" && detail.kobo > 0 ? `.${String(detail.kobo).padStart(2, "0")}` : ""}`
          : "Some PAYE";
      return {
        title: `PAYE ${amount} couldn't be withheld this month · ${name}`,
        body:
          detail.year_end === true
            ? "This payslip can't pay all the PAYE due to date, and it is their last payslip of the tax year, so it needs settling at year end."
            : "This payslip can't pay all the PAYE due to date; it will be caught up next month by the year-to-date maths.",
      };
    }
    case "no_opening_balance":
      return {
        title: `No opening balance: year to date starts at this worker's first payslip in Metalira · ${name}`,
        body: "PAYE counts the tax year from their first payslip here, not from 1 January or their start date. If they were paid earlier this year outside Metalira, record an opening balance on their page, then recalculate.",
      };
    case "paid_after_leaving": {
      const [to, last] = [str(detail, "paid_to"), str(detail, "last_day")];
      const naira = str(detail, "naira")?.replace(/,/g, "") ?? "";
      const corrected = /^\d{1,15}$/.test(naira)
        ? `${formatNaira(BigInt(naira) * 100n + BigInt(Math.trunc(num(detail, "kobo"))))} already corrected on these payslips. `
        : "";
      return {
        title: `${to && last ? `Paid to ${formatDate(to)}, last day ${formatDate(last)}` : "Paid past their last day"} · ${name}`,
        body: `Their salary covers days after they left. ${corrected}This run takes nothing back. An overpayment can come off wages only within the rules: use Correct a released payslip on a run that pays them, within 3 months; after that, recover it outside payroll. Check the last day is right, then mark this once you've decided. It comes back only if the last day or the paid period changes.`,
      };
    }
    case "overpayment_window_passed": {
      const naira = str(detail, "naira")?.replace(/,/g, "") ?? null;
      const amount =
        naira !== null && /^\d{1,15}$/.test(naira)
          ? BigInt(naira) * 100n + BigInt(Math.trunc(num(detail, "kobo")))
          : null;
      const months = Math.trunc(num(detail, "months")) || 3;
      return {
        title: `${amount === null ? "Part of an earlier overpayment" : `${formatNaira(amount)} of an earlier overpayment`} not deducted: over ${months} months old · ${name}`,
        body: `This was carried from an earlier run, and the overpayment was paid more than ${months} months before this run's pay date, so it can't be deducted from wages without the worker's agreement (Labour Act s.5(5)). It is no longer carried. Recover it another way, outside payroll.`,
      };
    }
    case "leaver_carry_unrecoverable": {
      const naira = str(detail, "naira")?.replace(/,/g, "") ?? null;
      const amount =
        naira !== null && /^\d{1,15}$/.test(naira)
          ? BigInt(naira) * 100n + BigInt(Math.trunc(num(detail, "kobo")))
          : null;
      return {
        title: `${amount === null ? "An amount" : formatNaira(amount)} can't be recovered through payroll: the worker is leaving · ${name}`,
        body: "This is their last payslip and net pay can't go below ₦0, so part of a deduction or clawback is left over (the one-third cap doesn't apply to a final payslip). Recover the rest another way, outside payroll, or lower it here.",
      };
    }
    case "recovery_carried":
      if (detail.capped === true) {
        return {
          title: `Clawback over the one-third cap · ${name}`,
          body: "Clawbacks and other deductions are at most a third of the period's earned pay: gross before recoveries, less unpaid leave arrears of this tax year (Labour Act s.5(7)). What fits came off before tax; the rest is carried forward and comes off after tax in later runs.",
        };
      }
      return {
        title: `Clawback larger than this month's pay · ${name}`,
        body: "What this month's pay could bear came off before tax; the rest is carried forward and comes off after tax in later runs.",
      };
    case "rent_relief_unverified":
      return {
        title: `Rent relief not applied: proof not verified · ${name}`,
        body: "Rent is declared, but no tenancy agreement, receipts and payment record are verified for this tax year. Add and verify them on their page, then recalculate.",
      };
    default:
      return {
        title: `${code.replace(/_/g, " ")} · ${name}`,
        body: "Check this before submitting.",
      };
  }
}

function dateList(detail: Record<string, unknown>, key: string): string[] {
  const v = detail[key];
  return (Array.isArray(v) ? (v as unknown[]) : []).filter(
    (d): d is string => typeof d === "string" && /^\d{4}-\d\d-\d\d$/.test(d),
  );
}

/** "5 to 9 Oct, 12 Oct": at most six ranges (slice 12.10). */
function rangeText(dates: readonly string[]): string {
  const runs: { from: string; to: string }[] = [];
  for (const d of dates) {
    const last = runs.at(-1);
    if (last && addDays(last.to, 1) === d) last.to = d;
    else runs.push({ from: d, to: d });
  }
  const shown = runs.slice(0, 6).map((r) => formatLeaveRange(r.from, r.to, false));
  return `${shown.join(", ")}${runs.length > 6 ? ` and ${runs.length - 6} more` : ""}`;
}

/** Up to six of an anomaly's dates, then "and N more" (slice L2.19). */
function shownDates(detail: Record<string, unknown>): string {
  const dates = Array.isArray(detail.dates)
    ? (detail.dates as unknown[]).filter((d): d is string => typeof d === "string")
    : [];
  const shown = dates
    .slice(0, 6)
    .map((d) => formatDate(d))
    .join(", ");
  return dates.length > 6 ? `${shown} and ${dates.length - 6} more` : shown;
}
