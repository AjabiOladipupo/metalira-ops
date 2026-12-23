"use client";

import Link from "next/link";
import { useActionState, useId, useMemo, useState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { MoreFields } from "@/components/more-fields";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { keepForm } from "@/lib/keep-form";
import type { BusinessType } from "@/lib/modules";
import {
  DEFAULT_WHT_BPS,
  RATE_UNIT_LABELS,
  RATE_UNITS,
  SERVICE_TYPE_LABELS,
  defaultServiceType,
  formatPercentBps,
  serviceTypesFor,
  diffRateLines,
  duplicateRateKeys,
  formatLineRate,
  formatOvertime,
  formatRateKey,
  formatRateSummary,
  formatWht,
  parseRateLine,
  previewRateChange,
  type ContractDates,
  type RateCardVersion,
  type RateLine,
  type RateLineInput,
  type ServiceType,
} from "@/lib/rate-cards";
import {
  addRateCardVersionAction,
  saveDraftRateCardAction,
} from "@/server/business/contract-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";

/** A version as the page hands it over: amounts as typed text, so no bigint crosses the wire. */
export interface EditorVersion {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string | null;
  lines: RateLineInput[];
}

/**
 * A new line. A services company's starts as consultancy or professional services at 5% (FP.1);
 * a workforce company's as services at 2%, as before.
 */
function emptyLine(businessType: BusinessType): RateLineInput {
  const serviceType = defaultServiceType(businessType);
  return {
    role: "",
    band: "",
    unit: "shift",
    rate: "",
    otRate: "",
    otMultiplier: "",
    serviceType,
    whtRate: formatPercentBps(DEFAULT_WHT_BPS[serviceType]).replace("%", ""),
  };
}

function parseAll(inputs: readonly RateLineInput[]): {
  lines: RateLine[];
  problem: string | null;
  /** The line whose part under "More" is what is wrong. */
  moreWrong?: number;
} {
  const lines: RateLine[] = [];
  for (const [index, input] of inputs.entries()) {
    const parsed = parseRateLine(input);
    if (!parsed.ok) {
      return {
        lines,
        problem: `Line ${index + 1}: ${parsed.message}`,
        ...(MORE_PARTS.has(parsed.field) ? { moreWrong: index } : {}),
      };
    }
    lines.push(parsed.line);
  }
  if (lines.length === 0) return { lines, problem: "Add at least one rate line" };
  const [duplicate] = duplicateRateKeys(lines);
  if (duplicate) {
    return {
      lines,
      problem: `${formatRateKey(duplicate)} is on the card twice. Give each role and band one rate.`,
    };
  }
  return { lines, problem: null };
}

function toVersion(v: EditorVersion): RateCardVersion {
  return {
    id: v.id,
    effectiveFrom: v.effectiveFrom,
    effectiveTo: v.effectiveTo,
    note: v.note,
    lines: v.lines.flatMap((input) => {
      const parsed = parseRateLine(input);
      return parsed.ok ? [parsed.line] : [];
    }),
  };
}

/** The parts of a line under "More" (slice 13.6), most often left as the service type sets them. */
const MORE_PARTS: ReadonlySet<string> = new Set(["otMultiplier", "serviceType", "whtRate"]);

const usualWht = (serviceType: ServiceType) =>
  formatPercentBps(DEFAULT_WHT_BPS[serviceType]).replace("%", "");

/** Whether anything under "More" differs from what a new line starts with. */
function moreFilled(line: RateLineInput, businessType: BusinessType): boolean {
  const usual = defaultServiceType(businessType);
  return (
    line.otMultiplier.trim() !== "" ||
    (line.serviceType || "services") !== usual ||
    line.whtRate.trim() !== usualWht(usual)
  );
}

/**
 * What it is set to, so a closed line still says how it will be billed and what tax is withheld. A
 * blank WHT box saves the service type's usual rate (`parseRateLine`), so that is what it says.
 */
export function moreSummary(line: RateLineInput): string {
  const type = (line.serviceType || "services") as ServiceType;
  const wht = line.whtRate.trim();
  return `${SERVICE_TYPE_LABELS[type] ?? type}, WHT ${wht === "" ? `${usualWht(type)}% (usual)` : `${wht}%`}${
    line.otMultiplier.trim() ? `, overtime × ${line.otMultiplier.trim()}` : ""
  }`;
}

function LineEditor({
  index,
  line,
  onChange,
  onRemove,
  canRemove,
  businessType,
  wrong,
  attempt,
}: {
  index: number;
  line: RateLineInput;
  onChange: (next: RateLineInput) => void;
  onRemove: () => void;
  canRemove: boolean;
  businessType: BusinessType;
  /** The last check refused something this line keeps under "More". */
  wrong: boolean;
  /** Which press of Review said so. */
  attempt: number;
}) {
  const unitId = useId();
  const serviceId = useId();
  const set = (key: keyof RateLineInput) => (event: { currentTarget: { value: string } }) =>
    onChange({ ...line, [key]: event.currentTarget.value });
  return (
    <li
      aria-label={`Rate line ${index + 1}`}
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3">
        <Field label="Role" placeholder="Guard" value={line.role} onChange={set("role")} />
        <Field
          label="Band"
          placeholder="Day"
          hint="Blank if the role has one rate."
          value={line.band}
          onChange={set("band")}
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={unitId} className="text-[13px] font-medium">
            Per
          </label>
          <select
            data-kept
            id={unitId}
            value={line.unit}
            onChange={set("unit")}
            className="h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-[15px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
          >
            {RATE_UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {RATE_UNIT_LABELS[unit]}
              </option>
            ))}
          </select>
        </div>
        <Field
          label="Rate (₦)"
          inputMode="decimal"
          placeholder="12,500"
          value={line.rate}
          onChange={set("rate")}
        />
        <Field
          label="Overtime rate per hour (₦)"
          inputMode="decimal"
          placeholder="1,600"
          value={line.otRate}
          onChange={set("otRate")}
        />
      </div>
      <MoreFields
        open={wrong || moreFilled(line, businessType)}
        attempt={wrong ? attempt : null}
        summary={moreSummary(line)}
      >
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3">
          <Field
            label="Overtime multiplier"
            inputMode="decimal"
            placeholder="1.5"
            hint="On hourly lines it works out the overtime rate."
            value={line.otMultiplier}
            onChange={set("otMultiplier")}
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={serviceId} className="text-[13px] font-medium">
              Service type
            </label>
            <select
              data-kept
              id={serviceId}
              value={line.serviceType || "services"}
              onChange={(event) => {
                const serviceType = event.currentTarget.value as ServiceType;
                // A new type brings its own WHT rate; the person can still change it.
                onChange({
                  ...line,
                  serviceType,
                  whtRate: formatPercentBps(DEFAULT_WHT_BPS[serviceType]).replace("%", ""),
                });
              }}
              className="h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-[15px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
            >
              {serviceTypesFor(businessType, line.serviceType).map((type) => (
                <option key={type} value={type}>
                  {SERVICE_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </div>
          <Field
            label="WHT (%)"
            inputMode="decimal"
            placeholder="2"
            hint={
              line.serviceType === "consultancy"
                ? "Before VAT. 5% on consultancy and professional fees; change it if your client deducts another rate."
                : "Before VAT. Set from the service type."
            }
            value={line.whtRate}
            onChange={set("whtRate")}
          />
        </div>
      </MoreFields>
      {canRemove ? (
        <div>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="px-0 text-sm"
            onClick={onRemove}
            aria-label={`Remove line ${index + 1}`}
          >
            Remove line
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/**
 * The rate card editor. On a draft contract it saves the card whole ("Save rate card"). On "Change
 * rates from" it adds a dated version: before saving, the review step shows what closes, what
 * starts and which lines change (the same preview the server and the ops agent use).
 * Rates are without VAT.
 */
export function RateCardEditor({
  mode,
  clientId,
  contractId,
  contract,
  versions,
  initialLines,
  defaultFrom,
  minFrom,
  today,
  businessType,
}: {
  mode: "draft" | "change";
  clientId: string;
  contractId: string;
  contract: ContractDates;
  versions: EditorVersion[];
  initialLines: RateLineInput[];
  defaultFrom: string;
  minFrom: string;
  today: string;
  businessType: BusinessType;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    mode === "draft" ? saveDraftRateCardAction : addRateCardVersionAction,
    null,
  );
  const [lines, setLines] = useState<RateLineInput[]>(
    initialLines.length > 0 ? initialLines : [emptyLine(businessType)],
  );
  const [from, setFrom] = useState(
    state && !state.ok ? (state.values?.effectiveFrom ?? defaultFrom) : defaultFrom,
  );
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const parsedVersions = useMemo(() => versions.map(toVersion), [versions]);
  const parsed = useMemo(() => parseAll(lines), [lines]);

  const preview = useMemo(() => {
    if (parsed.problem) return null;
    if (mode === "change") {
      return previewRateChange(parsedVersions, from, today, contract, parsed.lines);
    }
    const current = parsedVersions[0] ?? null;
    const diff = diffRateLines(current?.lines ?? null, parsed.lines);
    return {
      ok: true,
      summary: `${current ? "Replaces" : "Adds"} the rate card from ${formatDate(from)}.`,
      changes: diff.changes.map((change) => ({
        label: formatRateKey(change.key),
        before: change.before ? formatLineRate(change.before) : undefined,
        after: change.after ? formatLineRate(change.after) : "Removed",
      })),
    };
  }, [parsed, parsedVersions, from, today, contract, mode]);

  function review() {
    setAttempt(attempt + 1);
    if (!from) {
      setProblem("Choose the date the rates start");
      return;
    }
    if (parsed.problem) {
      setProblem(parsed.problem);
      return;
    }
    setProblem(null);
    setStep("review");
  }

  const serverError = state && !state.ok ? state.formError : undefined;
  const fieldErrors = state && !state.ok ? state.fieldErrors : undefined;
  const back = `/app/clients/${clientId}/contracts/${contractId}?tab=rates`;

  return (
    <div className="flex max-w-[960px] flex-col gap-6">
      {step === "edit" ? (
        <div className="flex flex-col gap-6" aria-label="Rate lines">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
            <Field
              label={mode === "change" ? "New rates from" : "Rates from"}
              type="date"
              min={minFrom}
              value={from}
              readOnly={mode === "draft"}
              onChange={(event) => setFrom(event.currentTarget.value)}
              hint={
                mode === "change"
                  ? "The current rates end the day before."
                  : "The contract's start date. Change it on the contract to move the rates with it."
              }
              error={fieldErrors?.effectiveFrom}
            />
            <Field
              label="Note"
              placeholder="Rates agreed in the January review"
              value={note}
              onChange={(event) => setNote(event.currentTarget.value)}
              error={fieldErrors?.note}
            />
          </div>
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {lines.map((line, index) => (
              <LineEditor
                key={index}
                index={index}
                line={line}
                canRemove={lines.length > 1}
                businessType={businessType}
                wrong={problem !== null && parsed.moreWrong === index}
                attempt={attempt}
                onChange={(next) => setLines(lines.map((l, i) => (i === index ? next : l)))}
                onRemove={() => setLines(lines.filter((_, i) => i !== index))}
              />
            ))}
          </ol>
          <div>
            <Button
              type="button"
              variant="outline"
              className="h-11 px-4"
              onClick={() => setLines([...lines, emptyLine(businessType)])}
            >
              Add line
            </Button>
          </div>
          <p className="m-0 text-sm text-fg-muted">
            Rates are without VAT. VAT is added on invoices when the contract charges it. Split
            facility management into service lines and a separate management fee line: 2% on
            services, 5% on the management fee.
          </p>
          <FormAlert message={problem ?? fieldErrors?.lines ?? serverError} />
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <Button type="button" className="h-11 px-5 text-sm" onClick={review}>
              Review
            </Button>
            <Button asChild variant="outline" className="h-11 px-4">
              <Link href={back}>Cancel</Link>
            </Button>
          </div>
        </div>
      ) : (
        <form
          action={action}
          onReset={keepForm(state)}
          aria-label={mode === "change" ? "Confirm rate change" : "Confirm rate card"}
          className="flex flex-col gap-5"
        >
          <input type="hidden" name="clientId" value={clientId} />
          <input type="hidden" name="contractId" value={contractId} />
          <input type="hidden" name="effectiveFrom" value={from} />
          <input type="hidden" name="note" value={note} />
          <input type="hidden" name="lines" value={JSON.stringify(lines)} />
          <section
            aria-labelledby="rate-review"
            className="flex flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
          >
            <h2 id="rate-review" className="m-0 type-h3">
              {mode === "change" ? "Check the change" : "Check the rate card"}
            </h2>
            <p className="m-0 text-[15px]" data-testid="rate-preview-summary">
              {preview?.summary}
            </p>
            {preview && preview.changes.length > 0 ? (
              <dl className="m-0 flex flex-col divide-y divide-line">
                {preview.changes.map((change, i) => (
                  <div
                    key={i}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5"
                  >
                    <dt className="text-sm font-medium">{change.label}</dt>
                    <dd className="m-0 text-sm tabular-nums">
                      {change.before ? (
                        <>
                          <span className="text-fg-muted">{change.before}</span> →{" "}
                        </>
                      ) : null}
                      {change.after}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <div className="flex flex-col gap-1 border-t border-line pt-3">
              <span className="type-label text-fg-muted">New card</span>
              <span className="text-sm">{formatRateSummary(parsed.lines)}</span>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
                {parsed.lines.map((line, i) => (
                  <li key={i}>
                    {formatRateKey(line)}: {formatLineRate(line)}, overtime{" "}
                    {formatOvertime(line).toLowerCase()},{" "}
                    {SERVICE_TYPE_LABELS[line.serviceType].toLowerCase()}, {formatWht(line)}
                  </li>
                ))}
              </ul>
            </div>
          </section>
          <FormAlert
            message={preview && !preview.ok ? preview.summary : (fieldErrors?.lines ?? serverError)}
          />
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            {preview?.ok ? (
              <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
                {mode === "change" ? "Save rate change" : "Save rate card"}
              </SubmitButton>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="h-11 px-4"
              onClick={() => setStep("edit")}
            >
              Back to edit
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
