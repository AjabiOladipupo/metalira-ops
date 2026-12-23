"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import { WEEKDAYS, WEEKDAY_SHORT } from "@/lib/headcount";
import { fieldRefusal } from "@/lib/field-refusal";
import { keepForm } from "@/lib/keep-form";
import { startRotaAction } from "@/server/business/rates-waiting-actions";
import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice 13.7: the one form that starts a client's rota before rates are agreed: the site, the shift
 * times and how many people. It makes the contract, its posts and its shifts, and opens the week.
 */

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MAX_SHIFTS = 10;

export interface StartClient {
  id: string;
  name: string;
  sites: { id: string; name: string; hasGeofence: boolean }[];
}

interface Shift {
  role: string;
  band: string;
  days: number[];
  start: string;
  end: string;
  count: string;
}

const PAY_WAYS = [
  {
    value: "month",
    label: "A fixed amount a month",
    hint: "One price for the whole month, whoever works.",
  },
  { value: "shift", label: "Per shift", hint: "A price for each person's shift worked." },
  { value: "hour", label: "Per hour", hint: "A price for each hour worked." },
  {
    value: "visit",
    label: "Per visit",
    hint: "A price each time someone comes, such as a cleaner.",
  },
  {
    value: "unknown",
    label: "I don't know yet",
    hint: "Usually a fixed amount a month. We'll treat it as a fixed monthly amount until you change it.",
  },
] as const;

const blank = (): Shift => ({
  role: "",
  band: "",
  days: [...WEEKDAYS],
  start: "",
  end: "",
  count: "",
});

export function StartRotaForm({ clients, today }: { clients: StartClient[]; today: string }) {
  const say = useSay();
  const [state, action] = useActionState<CompanyFormState, FormData>(startRotaAction, null);
  const only = clients.length === 1 ? clients[0] : undefined;
  const [clientId, setClientId] = useState(only?.id ?? "");
  const [siteId, setSiteId] = useState(only?.sites.length === 1 ? only.sites[0]!.id : "");
  const [shifts, setShifts] = useState<Shift[]>([blank()]);
  const [startDate, setStartDate] = useState(today);
  const [payWay, setPayWay] = useState("");
  const sent = JSON.stringify(
    shifts.map((s) => ({ ...s, role: s.role.trim(), band: s.band.trim() })),
  );
  const shiftsError = fieldRefusal(state, "shifts", sent);
  const payWayError = fieldRefusal(state, "payWay", payWay);
  // A refusal about a field is said at the field; the box is for the rest.
  const formError =
    state && !state.ok && Object.keys(state.fieldErrors ?? {}).length === 0
      ? state.formError
      : undefined;
  const client = clients.find((c) => c.id === clientId);
  const site = client?.sites.find((s) => s.id === siteId);
  const change = (i: number, part: Partial<Shift>) =>
    setShifts(shifts.map((s, at) => (at === i ? { ...s, ...part } : s)));

  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Start a client's rota"
      className="flex max-w-[960px] flex-col gap-6"
    >
      <input type="hidden" name="shifts" value={sent} />
      <section aria-labelledby="start-where" className="flex flex-col gap-4">
        <h2 id="start-where" className="m-0 type-h3">
          Where
        </h2>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-4">
          <div className="flex flex-col gap-1.5">
            <SelectField
              label="Client"
              name="clientId"
              value={clientId}
              onChange={(e) => {
                const id = e.currentTarget.value;
                const sites = clients.find((c) => c.id === id)?.sites ?? [];
                setClientId(id);
                setSiteId(sites.length === 1 ? sites[0]!.id : "");
              }}
              placeholder="Choose a client"
              options={clients.map((c) => ({ value: c.id, label: c.name }))}
              error={fieldRefusal(state, "clientId", clientId)}
            />
            <Link href="/app/clients/new" className="text-sm">
              Add a new client
            </Link>
          </div>
          <div className="flex flex-col gap-1.5">
            <SelectField
              label={say("{Site}")}
              name="siteId"
              value={siteId}
              onChange={(e) => setSiteId(e.currentTarget.value)}
              placeholder={client ? say("Choose {a site}") : "Choose the client first"}
              disabled={!client}
              options={(client?.sites ?? []).map((s) => ({ value: s.id, label: s.name }))}
              error={fieldRefusal(state, "siteId", siteId)}
            />
            {client ? (
              <Link href={`/app/clients/${client.id}/sites/new`} className="text-sm">
                {say("Add {a site} for")} {client.name}
              </Link>
            ) : null}
          </div>
        </div>
        {client && site && !site.hasGeofence ? (
          <p className="m-0 text-sm font-medium">
            {site.name} has no circle on the map yet, and clocking in needs one.{" "}
            <Link href={`/app/clients/${client.id}/sites/${site.id}`}>Set it first</Link>
          </p>
        ) : null}
      </section>

      <section aria-labelledby="start-who" className="flex flex-col gap-4">
        <h2 id="start-who" className="m-0 type-h3">
          Who and when
        </h2>
        <ol className="m-0 flex list-none flex-col gap-4 p-0">
          {shifts.map((s, i) => (
            <li
              key={i}
              aria-label={`Shift ${i + 1}`}
              className="flex flex-col gap-4 rounded-xl border border-line p-4"
            >
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3">
                <Field
                  label="Who is needed"
                  placeholder="Guard"
                  value={s.role}
                  onChange={(e) => change(i, { role: e.currentTarget.value })}
                />
                <Field
                  label="Name this shift (optional)"
                  placeholder="Night"
                  value={s.band}
                  onChange={(e) => change(i, { band: e.currentTarget.value })}
                />
                <Field
                  label="Starts"
                  type="time"
                  step={900}
                  value={s.start}
                  onChange={(e) => change(i, { start: e.currentTarget.value })}
                />
                <Field
                  label="Ends"
                  type="time"
                  step={900}
                  value={s.end}
                  hint={s.start && s.end && s.end <= s.start ? "The next day." : undefined}
                  onChange={(e) => change(i, { end: e.currentTarget.value })}
                />
                <Field
                  label="How many people"
                  inputMode="numeric"
                  value={s.count}
                  hint="At once."
                  onChange={(e) => change(i, { count: e.currentTarget.value })}
                />
              </div>
              <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                <legend className="mb-2 p-0 text-[13px] font-medium">Days</legend>
                <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(82px,1fr))] gap-2 p-0">
                  {WEEKDAYS.map((day) => (
                    <li key={day}>
                      <label className="flex min-h-11 items-center gap-2 rounded-lg border border-line px-3 text-[15px]">
                        <input
                          data-kept
                          type="checkbox"
                          aria-label={DAY_NAMES[day - 1]}
                          checked={s.days.includes(day)}
                          onChange={(e) =>
                            change(i, {
                              days: e.currentTarget.checked
                                ? [...s.days, day].sort()
                                : s.days.filter((d) => d !== day),
                            })
                          }
                          className="size-4 accent-[var(--fg)]"
                        />
                        {WEEKDAY_SHORT[day - 1]}
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
              {shifts.length > 1 ? (
                <div>
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="px-0 text-sm"
                    aria-label={`Remove shift ${i + 1}`}
                    onClick={() => setShifts(shifts.filter((_, at) => at !== i))}
                  >
                    Remove
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
        {shiftsError ? <p className="m-0 text-xs font-medium">{shiftsError}</p> : null}
        {shifts.length < MAX_SHIFTS ? (
          <div>
            <Button
              type="button"
              variant="outline"
              className="h-11 px-4"
              onClick={() =>
                setShifts([...shifts, { ...blank(), role: shifts.at(-1)?.role ?? "" }])
              }
            >
              Add another shift
            </Button>
          </div>
        ) : null}
        <Field
          label="First day"
          name="startDate"
          type="date"
          min={today}
          value={startDate}
          onChange={(e) => setStartDate(e.currentTarget.value)}
          hint="Today or later."
          error={fieldRefusal(state, "startDate", startDate)}
          className="max-w-[15rem]"
        />
      </section>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-3 p-0 type-h3">How the client will pay</legend>
        <p className="m-0 text-sm text-fg-muted">
          No price is needed now. You can change this until you agree one.
        </p>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {PAY_WAYS.map((w) => (
            <li key={w.value}>
              <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-line p-3">
                <input
                  data-kept
                  type="radio"
                  name="payWay"
                  value={w.value}
                  checked={payWay === w.value}
                  onChange={() => setPayWay(w.value)}
                  className="mt-1 size-4 shrink-0 accent-[var(--fg)]"
                />
                <span className="flex flex-col">
                  <span className="text-[15px] font-medium">{w.label}</span>
                  <span className="text-sm text-fg-muted">{w.hint}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {payWayError ? <p className="m-0 text-xs font-medium">{payWayError}</p> : null}
      </fieldset>

      <p className="m-0 text-sm text-fg-muted">
        {say(
          "Nothing is published yet: the next page is the week, ready to put {workers} on the shifts. The days they work are kept off invoices until you agree the rates.",
        )}
      </p>
      <FormAlert message={formError} />
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <SubmitButton pendingLabel="Making the shifts…" className="w-auto px-5">
          Make the shifts
        </SubmitButton>
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href="/app/roster">Cancel</Link>
        </Button>
      </div>
    </form>
  );
}
