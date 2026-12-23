"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { MoreFields } from "@/components/more-fields";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import { formatDate } from "@/lib/dates";
import { keepForm } from "@/lib/keep-form";
import { formatNaira } from "@/lib/money";
import type { BusinessType } from "@/lib/modules";
import {
  DEFAULT_WHT_BPS,
  SERVICE_TYPE_LABELS,
  defaultServiceType,
  formatPercentBps,
  formatRateKey,
  serviceTypesFor,
  type RateLineInput,
  type ServiceType,
} from "@/lib/rate-cards";
import {
  agreeRatesAction,
  changePayWayAction,
  startWithoutRatesAction,
  takeBackRatesAction,
  undoWriteOffAction,
  writeOffDaysAction,
  type AgreeFormState,
} from "@/server/business/rates-waiting-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice 13.7's forms on a contract: agreeing rates on days already worked, how the client pays
 * meanwhile, days that won't be billed, and taking back a price typed wrongly. The server prices the
 * preview with the billing engine and the database checks every save again.
 */

const naira = (kobo: string) => {
  const value = BigInt(kobo);
  return value % 100n === 0n ? formatNaira(value, { whole: true }) : formatNaira(value);
};

function Said({ state }: { state: CompanyFormState }) {
  if (!state) return null;
  if (state.ok) {
    return state.message ? (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    ) : null;
  }
  return <FormAlert message={state.formError} />;
}

/** One price a contract needs: a post's role and how it is charged, or the monthly amount. */
export interface PriceRow {
  role: string;
  band: string;
  unit: "shift" | "hour" | "visit" | "month";
}

const PER: Record<PriceRow["unit"], string> = {
  shift: "a shift",
  hour: "an hour",
  visit: "a visit",
  month: "a month",
};

interface PriceDate {
  from: string;
  prices: { rate: string; otRate: string }[];
}

const rowName = (row: PriceRow) =>
  row.unit === "month" ? "Monthly amount" : formatRateKey({ ...row, unit: row.unit });

export function AgreeRatesForm({
  clientId,
  contractId,
  goLiveDate,
  rows,
  businessType,
  canWriteOff,
}: {
  clientId: string;
  contractId: string;
  goLiveDate: string;
  rows: PriceRow[];
  businessType: BusinessType;
  /** Owner, super admin or Finance: may settle the days before the first price in the same go. */
  canWriteOff: boolean;
}) {
  const [state, action] = useActionState<AgreeFormState, FormData>(agreeRatesAction, null);
  const blank = () => rows.map(() => ({ rate: "", otRate: "" }));
  const [dates, setDates] = useState<PriceDate[]>([{ from: goLiveDate, prices: blank() }]);
  const [serviceType, setServiceType] = useState<ServiceType>(defaultServiceType(businessType));
  const [wht, setWht] = useState("");
  const [reason, setReason] = useState("");

  const versions = JSON.stringify(
    dates.map((d) => ({
      from: d.from,
      lines: rows.map((row, i): RateLineInput => ({
        role: row.role,
        band: row.band === "standard" ? "" : row.band,
        unit: row.unit,
        rate: d.prices[i]?.rate ?? "",
        otRate: d.prices[i]?.otRate ?? "",
        otMultiplier: "",
        serviceType,
        whtRate: wht,
      })),
    })),
  );
  // A preview stands for the prices it was made for: any change asks for a new one.
  const preview =
    state?.ok &&
    state.values?.versions === versions &&
    (state.values.writeOffReason ?? "") === reason
      ? state.preview
      : undefined;
  const settled = preview?.gap ? canWriteOff && reason.trim().length >= 3 : true;
  const change = (i: number, next: PriceDate) =>
    setDates(dates.map((d, at) => (at === i ? next : d)));
  const usualWht = formatPercentBps(DEFAULT_WHT_BPS[serviceType]);

  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Agree rates"
      className="flex max-w-[960px] flex-col gap-6"
    >
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="contractId" value={contractId} />
      <input type="hidden" name="versions" value={versions} />
      <input type="hidden" name="expected" value={preview?.digest ?? ""} />
      <input type="hidden" name="intent" value={preview && settled ? "save" : "preview"} />
      <ol className="m-0 flex list-none flex-col gap-4 p-0">
        {dates.map((d, i) => (
          <li
            key={i}
            aria-label={`Price ${i + 1}`}
            className="flex flex-col gap-4 rounded-xl border border-line p-4"
          >
            <div className="flex flex-wrap items-end gap-4">
              <Field
                label={i === 0 ? "Price from" : "New price from"}
                type="date"
                min={goLiveDate}
                value={d.from}
                onChange={(e) => change(i, { ...d, from: e.currentTarget.value })}
                hint={
                  i === 0
                    ? `Work started on ${formatDate(goLiveDate)}.`
                    : "The price above ends the day before."
                }
                className="flex-[0_1_15rem]"
              />
              {i > 0 ? (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="px-0 text-sm"
                  onClick={() => setDates(dates.filter((_, at) => at !== i))}
                >
                  Remove this price
                </Button>
              ) : null}
            </div>
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {rows.map((row, r) => {
                const price = d.prices[r] ?? { rate: "", otRate: "" };
                const set = (part: Partial<typeof price>) =>
                  change(i, {
                    ...d,
                    prices: rows.map((_, at) =>
                      at === r ? { ...price, ...part } : (d.prices[at] ?? { rate: "", otRate: "" }),
                    ),
                  });
                return (
                  <li key={rowName(row)} className="flex flex-col gap-2">
                    {rows.length > 1 ? (
                      <span className="text-sm font-semibold">{rowName(row)}</span>
                    ) : null}
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
                      <Field
                        label={
                          row.unit === "month"
                            ? "Amount a month (₦), without VAT"
                            : `${rows.length > 1 ? "Price" : `${row.role}: price`} ${PER[row.unit]} (₦), without VAT`
                        }
                        aria-label={`${rowName(row)}${row.unit === "month" ? "" : ` ${PER[row.unit]}`}, from ${d.from || "the first day"}`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={price.rate}
                        onChange={(e) => set({ rate: e.currentTarget.value })}
                        hint={
                          row.unit === "month"
                            ? "The whole amount, not for each person."
                            : row.unit === "shift"
                              ? "For one person for one shift."
                              : undefined
                        }
                      />
                      {row.unit === "month" ? null : (
                        <Field
                          label="Overtime an hour (₦)"
                          aria-label={`Overtime an hour for ${rowName(row)}, from ${d.from || "the first day"}`}
                          inputMode="decimal"
                          autoComplete="off"
                          value={price.otRate}
                          onChange={(e) => set({ otRate: e.currentTarget.value })}
                          hint="Blank: overtime isn't billed."
                        />
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ol>
      {dates.length < 12 ? (
        <div>
          <Button
            type="button"
            variant="outline"
            className="h-11 px-4"
            onClick={() => setDates([...dates, { from: "", prices: blank() }])}
          >
            Add a price from another date
          </Button>
        </div>
      ) : null}
      <MoreFields
        open={serviceType !== defaultServiceType(businessType) || wht !== ""}
        summary={`${SERVICE_TYPE_LABELS[serviceType]}, WHT ${wht.trim() === "" ? `${usualWht} (usual)` : `${wht.trim().replace(/%$/, "")}%`}`}
      >
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
          <SelectField
            label="Service type"
            value={serviceType}
            onChange={(e) => setServiceType(e.currentTarget.value as ServiceType)}
            options={serviceTypesFor(businessType, serviceType).map((t) => ({
              value: t,
              label: SERVICE_TYPE_LABELS[t],
            }))}
          />
          <Field
            label="WHT (%)"
            inputMode="decimal"
            value={wht}
            onChange={(e) => setWht(e.currentTarget.value)}
            hint={`Blank uses the usual rate, ${usualWht}. Withheld by the client, before VAT.`}
          />
        </div>
      </MoreFields>

      {preview ? <PreviewCard preview={preview} /> : null}
      {preview?.gap ? (
        canWriteOff ? (
          <Field
            label={`Why ${formatDate(preview.gap.from)} to ${formatDate(preview.gap.to)} won't be billed`}
            name="writeOffReason"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
            hint="Those days come before the first price. Start the price earlier, or give a reason here: free trial agreed by phone."
          />
        ) : (
          <p className="m-0 text-sm font-medium">
            {formatDate(preview.gap.from)} to {formatDate(preview.gap.to)} would have no price.
            Start the price earlier, or ask an owner or Finance to mark those days &quot;Won&apos;t
            be billed&quot; first.
          </p>
        )
      ) : null}
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <SubmitButton pendingLabel="Working it out…" className="w-auto px-5">
          {preview && settled ? "Confirm these rates" : "See what it comes to"}
        </SubmitButton>
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href={`/app/clients/${clientId}/contracts/${contractId}?tab=rates`}>Cancel</Link>
        </Button>
      </div>
    </form>
  );
}

function PreviewCard({
  preview,
}: {
  preview: NonNullable<NonNullable<AgreeFormState>["preview"]>;
}) {
  const say = useSay();
  const nothing = preview.drafts.length === 0;
  return (
    <section
      aria-labelledby="agree-preview"
      data-testid="agree-preview"
      className="flex flex-col gap-4 rounded-xl border border-foreground bg-surface p-4 sm:p-5"
    >
      <h2 id="agree-preview" className="m-0 type-h3">
        {nothing
          ? "Nothing worked so far takes a price yet"
          : preview.subtotalKobo
            ? `The work so far comes to ${naira(preview.subtotalKobo)}`
            : "The work so far, by post"}
      </h2>
      {preview.showsMoney || nothing ? null : (
        <p className="m-0 text-sm">
          What it comes to isn&apos;t shown: your role doesn&apos;t see Ready to bill or Invoices.
          Check each price you typed before you confirm.
        </p>
      )}
      {preview.drafts.map((d) => (
        <div key={d.period} className="flex flex-col gap-1">
          <h3 className="m-0 text-sm font-semibold">{d.period}</h3>
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {d.lines.map((l, i) => (
              <li
                key={i}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm"
              >
                <span className="flex min-w-0 flex-[1_1_16rem] flex-col">
                  <span className="break-words">{l.description}</span>
                  <span className="text-fg-muted">{l.source}</span>
                </span>
                <span className="tabular-nums">
                  {l.quantity}
                  {l.rateKobo ? ` × ${naira(l.rateKobo)}` : ""}
                </span>
                <span className="min-w-24 text-right font-semibold tabular-nums">
                  {l.amountKobo ? naira(l.amountKobo) : "Not shown"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {preview.subtotalKobo && preview.vatKobo && preview.totalKobo && !nothing ? (
        <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-line pt-3 text-sm">
          <dt>Before VAT</dt>
          <dd className="m-0 text-right tabular-nums">{naira(preview.subtotalKobo)}</dd>
          <dt>VAT</dt>
          <dd className="m-0 text-right tabular-nums">{naira(preview.vatKobo)}</dd>
          <dt className="font-semibold">Total</dt>
          <dd className="m-0 text-right font-semibold tabular-nums" data-testid="agree-total">
            {naira(preview.totalKobo)}
          </dd>
        </dl>
      ) : null}
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-fg-muted">
        {preview.overtimeNotBilled.length > 0 ? (
          <li>
            Overtime for {preview.overtimeNotBilled.join(", ")} won&apos;t be billed: it has no
            overtime price.
          </li>
        ) : null}
        {preview.pendingDays > 0 ? (
          <li>
            {preview.pendingDays} more {preview.pendingDays === 1 ? "day waits" : "days wait"} for
            approval
            {preview.pendingKobo ? `, worth about ${naira(preview.pendingKobo)} (an estimate)` : ""}
            .
          </li>
        ) : null}
        <li>
          {say(
            "No invoice is made now. The days move to Ready to bill. What {workers} are paid stays the same.",
          )}
        </li>
        <li>
          You can take these prices back until a draft or an invoice uses them. After that, a change
          starts from a later day.
        </li>
      </ul>
    </section>
  );
}

const WAYS = [
  { value: "month", label: "A fixed amount a month" },
  { value: "shift", label: "Per shift" },
  { value: "hour", label: "Per hour" },
  { value: "visit", label: "Per visit" },
] as const;

/** How the client pays, while no price is agreed ("I don't know yet" ends here). */
export function PayWayForm({
  clientId,
  contractId,
  current,
}: {
  clientId: string;
  contractId: string;
  current: (typeof WAYS)[number]["value"] | "mixed";
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(changePayWayAction, null);
  const say = useSay();
  const now = WAYS.find((w) => w.value === current)?.label.toLowerCase() ?? "more than one way";
  return (
    <details className="max-w-[960px] rounded-xl border border-line" data-testid="pay-way">
      <summary className="cursor-pointer px-4 py-3.5 text-sm font-semibold">
        This client pays {now}. Change it
      </summary>
      <form
        action={action}
        onReset={keepForm(state)}
        aria-label="How the client pays"
        className="flex flex-col gap-3 border-t border-line p-4"
      >
        <input type="hidden" name="clientId" value={clientId} />
        <input type="hidden" name="contractId" value={contractId} />
        <SelectField
          label="The client pays"
          name="payWay"
          defaultValue={current === "mixed" ? "" : current}
          placeholder={current === "mixed" ? "Choose one" : undefined}
          options={WAYS}
          error={state && !state.ok ? state.fieldErrors?.payWay : undefined}
          hint={say(
            "The days already worked follow it. You can change this until a price is agreed. What {workers} are paid stays the same.",
          )}
        />
        <Said state={state} />
        <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
          Change how they pay
        </SubmitButton>
      </form>
    </details>
  );
}

export interface WrittenOff {
  id: string;
  what: string;
  from: string;
  to: string;
  reason: string;
}

function UndoForm({ row }: { row: WrittenOff }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(undoWriteOffAction, null);
  return (
    <details>
      <summary className="cursor-pointer text-sm font-semibold">Put these days back</summary>
      <form
        action={action}
        onReset={keepForm(state)}
        aria-label={`Put back ${formatDate(row.from)} to ${formatDate(row.to)}`}
        className="flex flex-col gap-3 pt-2"
      >
        <input type="hidden" name="writeOffId" value={row.id} />
        <Field
          label="Why they are billed after all"
          name="reason"
          required
          maxLength={500}
          error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        />
        <Said state={state} />
        <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
          Put back
        </SubmitButton>
      </form>
    </details>
  );
}

/** "Won't be billed": days with no agreed price, for owners, super admins and Finance. */
export function WriteOffSection({
  contractId,
  posts,
  monthly,
  from,
  to,
  writtenOff,
  canChange,
  waiting,
}: {
  contractId: string;
  posts: { id: string; name: string }[];
  monthly: boolean;
  /** The days that may be chosen. */
  from: string;
  to: string;
  writtenOff: WrittenOff[];
  canChange: boolean;
  /** No price is agreed yet, so more days may be marked. */
  waiting: boolean;
}) {
  const say = useSay();
  const [state, action] = useActionState<CompanyFormState, FormData>(writeOffDaysAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  if (writtenOff.length === 0 && !(canChange && waiting)) return null;
  return (
    <section
      aria-labelledby="written-off"
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
      data-testid="write-offs"
    >
      <h2 id="written-off" className="m-0 type-h3">
        Days that won&apos;t be billed
      </h2>
      {writtenOff.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {writtenOff.map((w) => (
            <li key={w.id} className="flex flex-col gap-1 text-sm">
              <span className="font-medium">
                {w.what},{" "}
                {w.from === w.to
                  ? formatDate(w.from)
                  : `${formatDate(w.from)} to ${formatDate(w.to)}`}
              </span>
              <span className="break-words text-fg-muted">{w.reason}</span>
              {canChange ? <UndoForm row={w} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {canChange && waiting ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">
            Mark days &quot;Won&apos;t be billed&quot;
          </summary>
          <form
            action={action}
            onReset={keepForm(state)}
            aria-label="Mark days won't be billed"
            className="flex flex-col gap-3 pt-3"
          >
            <input type="hidden" name="contractId" value={contractId} />
            {monthly || posts.length < 2 ? null : (
              <SelectField
                label="Post"
                name="postId"
                defaultValue=""
                options={[
                  { value: "", label: "Every post" },
                  ...posts.map((p) => ({ value: p.id, label: p.name })),
                ]}
                error={errors?.postId}
              />
            )}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
              <Field
                label="First day"
                name="from"
                type="date"
                min={from}
                max={to}
                defaultValue={from}
                required
                error={errors?.from}
              />
              <Field
                label="Last day"
                name="to"
                type="date"
                min={from}
                max={to}
                required
                error={errors?.to}
              />
            </div>
            <Field
              label="Why"
              name="reason"
              required
              maxLength={500}
              hint={say("Kept with the contract. {Workers} are still paid for these days.")}
              error={errors?.reason}
            />
            <Said state={state} />
            <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
              Won&apos;t be billed
            </SubmitButton>
          </form>
        </details>
      ) : null}
    </section>
  );
}

/** A price typed wrongly, until a draft or an invoice has used it. */
export function TakeBackRatesForm({
  clientId,
  contractId,
}: {
  clientId: string;
  contractId: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(takeBackRatesAction, null);
  return (
    <details className="rounded-xl border border-line" data-testid="take-back">
      <summary className="cursor-pointer px-4 py-3.5 text-sm font-semibold">
        A price is wrong? Take these rates back
      </summary>
      <form
        action={action}
        onReset={keepForm(state)}
        aria-label="Take back these rates"
        className="flex flex-col gap-3 border-t border-line p-4"
      >
        <input type="hidden" name="clientId" value={clientId} />
        <input type="hidden" name="contractId" value={contractId} />
        <p className="m-0 text-sm text-fg-muted">
          No draft or invoice has used them yet, so you can. Every price on this contract goes, the
          days wait again, and you agree the right one.
        </p>
        <Field
          label="What was wrong"
          name="reason"
          required
          maxLength={500}
          error={state && !state.ok ? state.fieldErrors?.reason : undefined}
        />
        <Said state={state} />
        <SubmitButton pendingLabel="Taking back…" className="sm:w-auto sm:self-start sm:px-5">
          Take back these rates
        </SubmitButton>
      </form>
    </details>
  );
}

/** On a draft contract with no rate card: go live now, agree the price later. */
export function StartWithoutRatesForm({
  clientId,
  contractId,
  goLiveDate,
  blockers,
}: {
  clientId: string;
  contractId: string;
  goLiveDate: string;
  /** What else is missing; a price and a billing contact aren't. */
  blockers: string[];
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(startWithoutRatesAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Start without rates"
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
      data-testid="start-without-rates"
    >
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="contractId" value={contractId} />
      <input type="hidden" name="goLiveDate" value={goLiveDate} />
      <h2 className="m-0 type-h3">No price agreed yet?</h2>
      <p className="m-0 text-sm text-fg-muted">
        Start anyway: fill the rota, clock people in and pay them. The days are kept off invoices
        until you agree the rates, then each takes the price for its own date.
      </p>
      {blockers.length > 0 ? (
        <p className="m-0 text-sm font-medium">First: {blockers.join(" ")}</p>
      ) : (
        <>
          <label className="flex min-h-11 items-center gap-3 text-[15px]">
            <input type="checkbox" name="sendWelcome" className="size-4 accent-[var(--fg)]" />
            Send a welcome email to the client&apos;s ops and billing contacts. It names no price.
          </label>
          <Said state={state} />
          <SubmitButton pendingLabel="Starting…" className="sm:w-auto sm:self-start sm:px-5">
            Start without rates
          </SubmitButton>
        </>
      )}
    </form>
  );
}
