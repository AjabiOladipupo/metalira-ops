"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { formatNaira, toKobo } from "@/lib/money";
import { PAY_REVIEW_LEFT_OUT } from "@/lib/pay-review";
import {
  decidePayReviewAction,
  previewPayReviewAction,
  proposePayReviewAction,
} from "@/server/payroll/pay-review-actions";
import type { PayReviewLine } from "@/server/payroll/pay-reviews";

type Option = { value: string; label: string };

const OFFLINE = "That did not work. Check your connection and try again.";

const money = (v: string | null) => (v === null ? "Not set" : formatNaira(toKobo(v)));
const per = { monthly: "a month", daily: "a day", hourly: "an hour" } as const;

/** Now and after for each person, and why somebody is left as they are. */
export function ReviewLines({ lines }: { lines: readonly PayReviewLine[] }) {
  return (
    <ul
      className="m-0 flex max-h-96 list-none flex-col overflow-y-auto p-0"
      data-testid="pay-lines"
    >
      {lines.map((l) => (
        <li
          key={l.workerId}
          className="flex flex-wrap justify-between gap-x-3 border-b border-line py-2 text-sm"
        >
          <span className="font-medium break-words">
            {l.name} <span className="text-fg-muted">{l.staffId}</span>
          </span>
          {l.state === "raise" ? (
            <span className="tabular-nums">
              {money(l.now)} to <strong>{money(l.next)}</strong> {l.payType ? per[l.payType] : ""}
              {l.changed ? (
                <span className="block font-medium">Pay changed since this was proposed.</span>
              ) : null}
            </span>
          ) : (
            <span className="text-fg-muted">{PAY_REVIEW_LEFT_OUT[l.state]}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What the raise adds to gross monthly pay, over the people paid by the month. */
function Cost({ lines }: { lines: readonly PayReviewLine[] }) {
  const raised = lines.filter((l) => l.state === "raise");
  const monthly = raised.filter((l) => l.payType === "monthly");
  const added = monthly.reduce((sum, l) => sum + toKobo(l.next ?? "0") - toKobo(l.now ?? "0"), 0n);
  const other = raised.length - monthly.length;
  return (
    <p className="m-0 text-lg font-bold" data-testid="pay-cost">
      {formatNaira(added)} more gross pay a month for {monthly.length}{" "}
      {monthly.length === 1 ? "person" : "people"}
      {other > 0 ? `, and ${other} paid by the day or hour (not in that figure)` : ""}.
    </p>
  );
}

export function NewReviewForm({
  people,
  groups,
  today,
}: {
  people: readonly Option[];
  groups: readonly Option[];
  today: string;
}) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState(today);
  const [method, setMethod] = useState<"percent" | "amount">("percent");
  const [value, setValue] = useState("");
  const [who, setWho] = useState<"pick" | "group">("pick");
  const [group, setGroup] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const [lines, setLines] = useState<PayReviewLine[]>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const changed = () => {
    setLines(undefined);
    setError(undefined);
  };
  const change = { effectiveFrom: from, method, value };
  const needle = search.trim().toLowerCase();
  const shown = needle ? people.filter((p) => p.label.toLowerCase().includes(needle)) : people;
  const raised = lines?.filter((l) => l.state === "raise") ?? [];

  function see() {
    changed();
    if (who === "group" && !group) return setError("Choose a group.");
    if (who === "pick" && picked.size === 0) return setError("Choose at least one person.");
    start(async () => {
      try {
        const r = await previewPayReviewAction({
          change,
          workerIds: who === "pick" ? [...picked] : [],
          groupId: who === "group" ? group : null,
        });
        if (!r.ok) return setError(r.message);
        setLines(r.lines);
      } catch {
        setError(OFFLINE);
      }
    });
  }

  function send() {
    setError(undefined);
    start(async () => {
      try {
        const r = await proposePayReviewAction({
          title,
          change,
          workerIds: raised.map((l) => l.workerId),
        });
        if (!r.ok) return setError(r.message);
        router.push(`/app/payroll/reviews/${r.id}`);
      } catch {
        setError(OFFLINE);
      }
    });
  }

  return (
    <form
      noValidate
      aria-label="New pay review"
      className="flex w-full max-w-3xl flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        see();
      }}
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-4">
        <Field
          label="Name of the review"
          value={title}
          maxLength={80}
          autoComplete="off"
          onChange={(e) => setTitle(e.target.value)}
        />
        <Field
          label="New pay starts"
          type="date"
          min={today}
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            changed();
          }}
        />
        <SelectField
          label="Raise by"
          value={method}
          options={[
            { value: "percent", label: "A percent" },
            { value: "amount", label: "An amount a month" },
          ]}
          onChange={(e) => {
            setMethod(e.target.value === "amount" ? "amount" : "percent");
            changed();
          }}
        />
        <Field
          label={method === "percent" ? "Percent" : "Amount added to basic (₦)"}
          inputMode="decimal"
          value={value}
          hint={
            method === "percent"
              ? "Raises basic, housing, transport and other allowances. Named allowances stay."
              : "Monthly pay only."
          }
          onChange={(e) => {
            setValue(e.target.value);
            changed();
          }}
        />
        <SelectField
          label="Who"
          value={who}
          options={[
            { value: "pick", label: "People I choose" },
            ...(groups.length ? [{ value: "group", label: "A saved group" }] : []),
          ]}
          onChange={(e) => {
            setWho(e.target.value === "group" ? "group" : "pick");
            changed();
          }}
        />
        {who === "group" ? (
          <SelectField
            label="Group"
            value={group}
            placeholder="Choose a group"
            options={[...groups]}
            onChange={(e) => {
              setGroup(e.target.value);
              changed();
            }}
          />
        ) : null}
      </div>
      {who === "pick" ? (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="text-[13px] font-medium">People ({picked.size} chosen)</legend>
          <Field
            label="Search by name or staff ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPicked(new Set([...picked, ...shown.map((p) => p.value)]));
                changed();
              }}
            >
              Choose all shown
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPicked(new Set());
                changed();
              }}
            >
              Clear
            </Button>
          </div>
          <div className="flex max-h-72 flex-col overflow-y-auto rounded-lg border border-line px-3">
            {shown.map((p) => (
              <label
                key={p.value}
                className="flex min-h-11 items-center gap-3 border-b border-line text-sm"
              >
                <input
                  type="checkbox"
                  data-kept=""
                  className="size-5 shrink-0"
                  checked={picked.has(p.value)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(p.value);
                    else next.delete(p.value);
                    setPicked(next);
                    changed();
                  }}
                />
                <span className="break-words">{p.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <FormAlert message={error} />
      <Button type="submit" variant="outline" disabled={pending} className="self-start px-5">
        {pending && !lines ? "Working it out…" : "See the cost"}
      </Button>
      {lines ? (
        <>
          <Cost lines={lines} />
          <ReviewLines lines={lines} />
          <p className="m-0 text-sm text-fg-muted">
            A second person (an owner, super admin or Finance) approves before anybody&apos;s pay
            changes. Past pay and payslips stay as they are.
          </p>
          <Button
            type="button"
            disabled={pending || raised.length === 0}
            className="self-start px-5"
            onClick={send}
          >
            Send for approval
          </Button>
        </>
      ) : null}
    </form>
  );
}

export function DecideReview({
  reviewId,
  canApprove,
  canWithdraw,
}: {
  reviewId: string;
  canApprove: boolean;
  canWithdraw: boolean;
}) {
  const router = useRouter();
  const [known, setKnown] = useState(false);
  const [askKnown, setAskKnown] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  function decide(decision: "approved" | "rejected" | "withdrawn") {
    setError(undefined);
    start(async () => {
      try {
        const r = await decidePayReviewAction({ reviewId, decision, noApproverKnown: known });
        if (!r.ok) {
          if (r.message.includes("Tick to say you know")) setAskKnown(true);
          return setError(r.message);
        }
        router.refresh();
      } catch {
        setError(OFFLINE);
      }
    });
  }

  return (
    <div className="flex flex-col items-start gap-3">
      <FormAlert message={error} />
      {askKnown ? (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            data-kept=""
            className="size-5"
            checked={known}
            onChange={(e) => setKnown(e.target.checked)}
          />
          I know nobody could approve the next pay run after this.
        </label>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canApprove ? (
          <>
            <Button type="button" disabled={pending} onClick={() => decide("approved")}>
              Approve and set new pay
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => decide("rejected")}
            >
              Reject
            </Button>
          </>
        ) : null}
        {canWithdraw ? (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => decide("withdrawn")}
          >
            Withdraw
          </Button>
        ) : null}
      </div>
      <Link href="/app/payroll/reviews" className="text-sm underline">
        All pay reviews
      </Link>
    </div>
  );
}
