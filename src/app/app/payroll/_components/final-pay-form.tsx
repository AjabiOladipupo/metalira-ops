"use client";

import { useSay } from "@/components/words";
import { useState } from "react";

import { Field, SelectField } from "@/components/form";
import { koboToMajorString, parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import {
  FINAL_PAY_ITEMS,
  FINAL_PAY_ITEM_TYPES,
  basicDailyRateText,
  borrowedLeaveText,
  finalPayDaysAmount,
  isFinalPayItemType,
  leavePrefillText,
  type FinalPayItemType,
  type LeaveInLieuPrefill,
  type FinalPayPrefill,
} from "@/lib/payroll/final-pay";
import { addFinalPayItemAction } from "@/server/payroll/leavers-actions";
import type { RunFormState } from "@/server/payroll/run-actions";

import { TwoStepForm, valueOf } from "./run-forms";

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4";

/** A worker's pre-fill figures, kobo as digit strings (they cross to the browser). */
export interface FinalPayWorker {
  id: string;
  name: string;
  staffId: string;
  startDate: string;
  endDate: string;
  basicMonthlyKobo: string | null;
  divisorDays: number;
  annualWorkingDays: number;
  leave: LeaveInLieuPrefill | null;
  exemptCapKobo: string;
  exemptUsedKobo: string;
  /** Slice 5.10 (M1): item types already on another standing run for this worker. */
  otherRunItemTypes: FinalPayItemType[];
  /**
   * Slice L2.14: the notice days not worked by the last day recorded when their employment
   * ended, when they are paid in lieu (money review H1); null when worked, not owed or not
   * recorded.
   */
  noticeInLieuDays: number | null;
  /**
   * Slice L2.20 (money review L1 and re-review): "Notice in lieu not pre-filled. Check the notice
   * days." (with "Ended during probation:" first when a probation decision ended it) when no
   * notice was recorded for this ending and no pay in lieu of notice stands for the current
   * employment; null otherwise. A warning, never a block.
   */
  noticeWarning: string | null;
}

function prefillOf(w: FinalPayWorker): FinalPayPrefill {
  return {
    workerId: w.id,
    startDate: w.startDate,
    endDate: w.endDate,
    basicMonthlyKobo: w.basicMonthlyKobo === null ? null : toKobo(w.basicMonthlyKobo),
    divisorDays: w.divisorDays,
    annualWorkingDays: w.annualWorkingDays,
    leave: w.leave,
    exemptCapKobo: toKobo(w.exemptCapKobo),
    exemptUsedKobo: toKobo(w.exemptUsedKobo),
    otherRunItemTypes: w.otherRunItemTypes,
  };
}

/** "12000.00" → kobo, or null while the field doesn't hold an amount. */
function koboOf(text: string): Kobo | null {
  try {
    return parseNairaToKobo(text);
  } catch {
    return null;
  }
}

function computed(type: FinalPayItemType, days: string, p: FinalPayPrefill | null): Kobo | null {
  if (!p || !FINAL_PAY_ITEMS[type].byDays || p.basicMonthlyKobo === null) return null;
  const n = Number(days);
  // Slice 3.3: untaken leave can end in half a day; notice is whole days.
  const step = type === "leave_in_lieu" ? 2 : 1;
  if (!Number.isInteger(n * step) || n <= 0 || n > 366) return null;
  return finalPayDaysAmount(type, n, p);
}

// The selects and the tick box are uncontrolled (defaultValue, tracked on change): React resets a
// form after its action to the inputs' default attributes, and a controlled select has none, so
// it would fall back to its first option and the confirm press would send a different worker.
function Fields({ state, workers }: { state: RunFormState; workers: FinalPayWorker[] }) {
  const say = useSay();
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const [workerId, setWorkerId] = useState(
    valueOf(state, "workerId", workers.length === 1 ? (workers[0]?.id ?? "") : ""),
  );
  const startType = valueOf(state, "itemType", "leave_in_lieu");
  const [type, setType] = useState<FinalPayItemType>(
    isFinalPayItemType(startType) ? startType : "leave_in_lieu",
  );
  const worker = workers.find((w) => w.id === workerId) ?? null;
  const prefill = worker ? prefillOf(worker) : null;
  const noticeDaysOf = (id: string) => {
    const n = workers.find((w) => w.id === id)?.noticeInLieuDays ?? null;
    return n !== null && n > 0 ? String(n) : "";
  };
  const defaultDays = (t: FinalPayItemType, p: FinalPayPrefill | null) =>
    t === "leave_in_lieu" && p?.leave && p.leave.days > 0
      ? String(p.leave.days)
      : t === "notice_in_lieu" && p
        ? noticeDaysOf(p.workerId)
        : "";
  const [days, setDays] = useState(valueOf(state, "days", defaultDays(type, prefill)));
  const firstAmount = computed(type, days, prefill);
  const [amount, setAmount] = useState(
    valueOf(state, "amount", firstAmount === null ? "" : koboToMajorString(firstAmount)),
  );
  const [amountEdited, setAmountEdited] = useState(state?.values?.amount !== undefined);
  const [settlement, setSettlement] = useState(valueOf(state, "partOfSettlement") === "on");

  const rule = FINAL_PAY_ITEMS[type];
  const prefilled = computed(type, days, prefill);
  const refill = (t: FinalPayItemType, d: string, p: FinalPayPrefill | null) => {
    if (amountEdited) return;
    const c = computed(t, d, p);
    setAmount(c === null ? "" : koboToMajorString(c));
  };
  const amountKobo = koboOf(amount);
  const daysChanged =
    type === "leave_in_lieu" && (!prefill?.leave || Number(days) !== prefill.leave.days);
  const amountChanged = rule.byDays && (prefilled === null || amountKobo !== prefilled);
  const needsChange = rule.byDays && (daysChanged || amountChanged);
  const rate = prefill ? basicDailyRateText(prefill, type) : null;
  const borrowed = prefill ? borrowedLeaveText(prefill) : null;

  const warned = workers.filter((w) => w.noticeWarning !== null);

  return (
    <>
      {warned.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-1 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm"
          data-testid="final-pay-notice-warning"
        >
          {warned.map((w) => (
            <li key={w.id}>
              <span className="font-medium">{w.name}</span>: {w.noticeWarning}
            </li>
          ))}
        </ul>
      ) : null}
      <div className={GRID}>
        <SelectField
          label={say("{Worker}")}
          name="workerId"
          required
          placeholder={say("Choose {a worker}")}
          value={workerId}
          onChange={(e) => {
            const id = e.target.value;
            setWorkerId(id);
            const w = workers.find((x) => x.id === id);
            const p = w ? prefillOf(w) : null;
            const d = defaultDays(type, p);
            setDays(d);
            refill(type, d, p);
          }}
          options={workers.map((w) => ({
            value: w.id,
            label: w.staffId ? `${w.name} · ${w.staffId}` : w.name,
          }))}
          error={errors?.workerId}
        />
        <SelectField
          label="Item"
          name="itemType"
          required
          value={type}
          onChange={(e) => {
            const t = isFinalPayItemType(e.target.value) ? e.target.value : "leave_in_lieu";
            setType(t);
            const d = defaultDays(t, prefill);
            setDays(d);
            setAmountEdited(false);
            const c = computed(t, d, prefill);
            setAmount(c === null ? "" : koboToMajorString(c));
          }}
          options={FINAL_PAY_ITEM_TYPES.map((t) => ({ value: t, label: FINAL_PAY_ITEMS[t].label }))}
          error={errors?.itemType}
        />
        {borrowed ? (
          <p role="note" className="col-span-full m-0 rounded-lg bg-surface px-3 py-2.5 text-sm">
            {borrowed}
          </p>
        ) : null}
        {rule.byDays ? (
          <Field
            label={type === "leave_in_lieu" ? "Untaken leave days" : "Notice days"}
            name="days"
            type="number"
            min={type === "leave_in_lieu" ? 0.5 : 1}
            step={type === "leave_in_lieu" ? 0.5 : 1}
            max={366}
            inputMode={type === "leave_in_lieu" ? "decimal" : "numeric"}
            required
            value={days}
            onChange={(e) => {
              setDays(e.target.value);
              refill(type, e.target.value, prefill);
            }}
            hint={
              type === "leave_in_lieu"
                ? prefill
                  ? `Pre-filled: ${leavePrefillText(prefill.leave)}`
                  : say("Choose the {worker} first.")
                : "Working days: 1 week is 5, 1 month is 20."
            }
            error={errors?.days}
          />
        ) : null}
        <Field
          label="Amount (₦)"
          name="amount"
          inputMode="decimal"
          required
          placeholder="50,000"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setAmountEdited(true);
          }}
          hint={
            rule.byDays
              ? prefilled !== null
                ? `Pre-filled: days × ${rate ?? "basic daily rate"}.`
                : "No pre-fill for a daily or hourly pay rate: enter the amount."
              : rule.calculation
          }
          error={errors?.amount}
        />
      </div>
      <div
        className="flex flex-col gap-1 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm"
        data-testid="final-pay-rule"
      >
        <p className="m-0 font-medium">{rule.owed}</p>
        <p className="m-0 text-fg-muted">
          {rule.calculation} {rule.tax}
        </p>
      </div>
      {type === "notice_in_lieu" ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="partOfSettlement"
            data-kept
            checked={settlement}
            onChange={(e) => setSettlement(e.target.checked)}
            className="size-4 accent-foreground"
          />
          Part of a redundancy or loss-of-office settlement (shares the exemption)
        </label>
      ) : null}
      {needsChange ? (
        <Field
          label="Reason for the change"
          name="changeReason"
          required
          maxLength={500}
          placeholder="Two leave days taken in October, not yet on the ledger"
          defaultValue={valueOf(state, "changeReason")}
          hint="The days or amount differ from the pre-filled figure."
          error={errors?.changeReason}
        />
      ) : null}
      {prefill && (prefill.otherRunItemTypes ?? []).includes(type) ? (
        <Field
          label="Why this is a further item"
          name="furtherReason"
          required
          maxLength={500}
          placeholder="Notice extended by agreement after the first final pay"
          defaultValue={valueOf(state, "furtherReason")}
          hint={say`This {worker} already has ${rule.label.toLowerCase()} on another final-pay run. Add it again only if it isn't the same item.`}
          error={errors?.furtherReason}
        />
      ) : null}
      <Field
        label="Reason"
        name="reason"
        required
        maxLength={500}
        placeholder="Resigned; last day 5 October"
        defaultValue={valueOf(state, "reason")}
        error={errors?.reason}
      />
    </>
  );
}

/** A final-pay run's typed items (slice 5.9c, adviser answer 19). */
export function AddFinalPayItemForm({
  runId,
  workers,
}: {
  runId: string;
  workers: FinalPayWorker[];
}) {
  return (
    <TwoStepForm
      action={addFinalPayItemAction}
      hidden={{ runId }}
      label="Add a final-pay item"
      previewLabel="Preview"
      confirmLabel="Add and recalculate"
      pendingLabel="Working it out…"
    >
      {(state) => <Fields state={state} workers={workers} />}
    </TwoStepForm>
  );
}
