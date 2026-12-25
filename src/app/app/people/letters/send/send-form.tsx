"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { LetterText } from "@/components/letters/letter-text";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import { labelInWords } from "@/lib/label-words";
import {
  LETTER_AUDIENCE_LABELS,
  LETTER_KIND_LABELS,
  MAX_LETTER_PEOPLE,
  figuresNotTheirPay,
  type LetterAudience,
  type LetterKind,
  type LetterPreview,
} from "@/lib/letters";
import { WORKER_CATEGORY_OPTIONS } from "@/lib/people";
import { personHref } from "@/lib/person-tabs";
import { previewLetterAction, sendLetterAction } from "@/server/people/letter-actions";
import type { LetterPerson } from "@/server/people/letter-people";

type Option = { value: string; label: string };
/** A saved group (slice 4.3a) with who is in it now. */
type Group = Option & { members: readonly string[] };
interface Template {
  id: string;
  name: string;
  kind: LetterKind;
  isPrivate: boolean;
}

const people = (n: number) => `${n.toLocaleString("en-NG")} ${n === 1 ? "person" : "people"}`;
const SHOWN = 60;

/**
 * Which letter, to whom, by when; then what one of them will read, who can't get it and why, and who has no
 * sign-in; then Send. The send carries the version that was looked at, so a change in between is refused.
 */
export function SendLetterForm({
  templates,
  startWith,
  people: everyone,
  chosen,
  departments,
  offices,
  groups,
  replaces,
}: {
  templates: readonly Template[];
  startWith: string;
  people: readonly LetterPerson[];
  chosen: readonly string[];
  departments: readonly Option[];
  offices: readonly Option[];
  groups: readonly Group[];
  replaces: { id: string; workerId: string; label: string } | null;
}) {
  const router = useRouter();
  const say = useSay();
  const [templateId, setTemplateId] = useState(startWith || (templates[0]?.id ?? ""));
  const [audience, setAudience] = useState<LetterAudience>("people");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set(chosen));
  const [lists, setLists] = useState<Record<"departments" | "categories" | "offices", string[]>>({
    departments: [],
    categories: [],
    offices: [],
  });
  const [groupId, setGroupId] = useState(groups[0]?.value ?? "");
  const [dueDays, setDueDays] = useState("7");
  const [joiners, setJoiners] = useState(false);
  const [preview, setPreview] = useState<LetterPreview | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [sent, setSent] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const template = templates.find((t) => t.id === templateId);
  // A letter to sign goes to people somebody chose, one by one.
  const audiences: LetterAudience[] =
    template?.kind === "confirm"
      ? [
          "people",
          "everyone",
          "departments",
          "categories",
          ...(offices.length > 0 ? (["offices"] as const) : []),
          ...(groups.length > 0 ? (["group"] as const) : []),
        ]
      : ["people"];
  const to = audiences.includes(audience) ? audience : "people";
  const replacing =
    replaces &&
    to === "people" &&
    picked.size === 1 &&
    picked.has(replaces.workerId) &&
    template?.kind === "sign"
      ? replaces
      : null;

  const who = {
    templateId,
    audience: to,
    workerIds: [...picked],
    departmentIds: lists.departments,
    categories: lists.categories,
    officeIds: lists.offices,
    groupId: to === "group" ? groupId : "",
  };

  function change(run: () => void) {
    // Whatever was looked at is no longer what would go.
    setPreview(null);
    setError(undefined);
    run();
  }

  function look() {
    setError(undefined);
    start(async () => {
      try {
        const result = await previewLetterAction(who);
        if (!result.ok) return setError(result.message);
        setPreview(result.preview);
      } catch {
        setError("That didn't open. Check your connection and try again.");
      }
    });
  }

  function send(leaveOutMissing: boolean) {
    if (!preview) return;
    setError(undefined);
    start(async () => {
      try {
        const result = await sendLetterAction({
          ...who,
          versionId: preview.version_id,
          dueDays,
          newJoiners: joiners,
          leaveOutMissing,
          replaces: replacing?.id ?? "",
        });
        if (!result.ok) return setError(result.message);
        setSent(result.message);
        router.refresh();
      } catch {
        setError(
          "That was not sent. Check your connection, then look at Letters before you try again.",
        );
      }
    });
  }

  if (sent) {
    return (
      <div className="flex flex-col gap-4" data-testid="letter-sent">
        <p role="status" className="m-0 text-[15px] font-medium">
          {sent}
        </p>
        <p className="m-0 max-w-xl text-sm text-fg-muted">
          Each has a notice in the app now. Those with an email address get one too, up to the
          day&apos;s limit. The app reminds them after 3 days, and on the date.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild className="h-11 rounded-lg px-5">
            <Link href="/app/people/letters">See who has answered</Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-lg"
            onClick={() => {
              setSent(null);
              setPreview(null);
              setPicked(new Set());
            }}
          >
            Send another
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] items-start gap-4">
        <SelectField
          label="Letter"
          name="template"
          value={templateId}
          onChange={(e) => change(() => setTemplateId(e.target.value))}
          options={templates.map((t) => ({
            value: t.id,
            label: `${t.name} (${LETTER_KIND_LABELS[t.kind].toLowerCase()})`,
          }))}
          hint={
            template?.isPrivate
              ? "Private: admins and operations managers don't see it."
              : undefined
          }
        />
        <SelectField
          label="Who gets it"
          name="audience"
          value={to}
          onChange={(e) => change(() => setAudience(e.target.value as LetterAudience))}
          options={audiences.map((a) => ({
            value: a,
            label: labelInWords(LETTER_AUDIENCE_LABELS[a], say),
          }))}
          hint={
            template?.kind === "sign" ? "A letter to sign goes to people you choose." : undefined
          }
        />
        <Field
          label="Days to answer"
          name="dueDays"
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          value={dueDays}
          onChange={(e) => setDueDays(e.target.value)}
          hint="Leave it empty for no date."
        />
      </div>

      {to === "people" ? (
        <PeoplePicker
          everyone={everyone}
          departments={departments}
          groups={groups}
          picked={picked}
          onChange={(next) => change(() => setPicked(next))}
        />
      ) : to === "everyone" ? null : to === "group" ? (
        <div className="max-w-sm">
          <SelectField
            label="Saved group"
            name="group"
            value={groupId}
            onChange={(e) => change(() => setGroupId(e.target.value))}
            options={groups}
            hint="Whoever is in it when you send."
          />
        </div>
      ) : (
        <Ticks
          legend={labelInWords(LETTER_AUDIENCE_LABELS[to], say)}
          hint={to === "departments" ? "Each with the departments under it." : undefined}
          options={
            to === "departments"
              ? departments
              : to === "categories"
                ? WORKER_CATEGORY_OPTIONS
                : offices
          }
          values={lists[to]}
          onChange={(values) => change(() => setLists({ ...lists, [to]: values }))}
        />
      )}
      {to !== "people" ? (
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-[15px]">
          <input
            type="checkbox"
            data-kept
            checked={joiners}
            onChange={(e) => setJoiners(e.target.checked)}
            className="mt-1 size-[18px] shrink-0 accent-foreground"
          />
          <span className="flex flex-col">
            <span className="font-medium">People who join later get it too</span>
            <span className="text-sm text-fg-muted">On their first day, in your name.</span>
          </span>
        </label>
      ) : null}
      {replacing ? (
        <p className="m-0 text-sm">
          Once signed, it takes the place of {replacing.label}. Until then the old one stays.
        </p>
      ) : null}

      <FormAlert message={error} />
      {preview ? (
        <Preview
          preview={preview}
          pending={pending}
          onSend={send}
          onBack={() => setPreview(null)}
        />
      ) : (
        <Button
          type="button"
          className="h-11 self-start rounded-lg px-5"
          disabled={pending || (to === "people" && picked.size === 0)}
          onClick={look}
        >
          {pending ? "Filling it in…" : "Look at it first"}
        </Button>
      )}
    </div>
  );
}

function Preview({
  preview: p,
  pending,
  onSend,
  onBack,
}: {
  preview: LetterPreview;
  pending: boolean;
  onSend: (leaveOutMissing: boolean) => void;
  onBack: () => void;
}) {
  const example = p.example;
  const others = [
    p.waiting > 0
      ? `${people(p.waiting)} still ${p.waiting === 1 ? "has" : "have"} it to answer`
      : null,
    p.has > 0 ? `${people(p.has)} read this version already` : null,
    p.left > 0 ? `${people(p.left)} no longer ${p.left === 1 ? "works" : "work"} here` : null,
    p.own > 0 ? "you are left out, because somebody else sends you yours" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const figures =
    p.kind === "sign" && example && example.missing.length === 0
      ? figuresNotTheirPay(example.body, example.pay)
      : [];
  return (
    <section
      aria-labelledby="preview"
      className="flex flex-col gap-5 border-t border-line pt-6"
      data-testid="letter-preview"
    >
      <div className="flex flex-col gap-1">
        <h2 id="preview" className="m-0 type-h3">
          {p.send === 0 ? "Nobody can get it yet" : `${people(p.send)} will get it`}
        </h2>
        {others ? <p className="m-0 text-sm text-fg-muted">{others}</p> : null}
      </div>

      {p.missing > 0 ? (
        <div
          className="flex flex-col gap-2 rounded-xl border border-foreground px-4 py-3"
          data-testid="letter-missing"
        >
          <p className="m-0 text-[15px] font-semibold">
            {people(p.missing)} can&apos;t get it: a detail the letter needs is missing.
          </p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {p.missing_people.map((m) => (
              <li key={m.worker_id}>
                <Link href={personHref(m.worker_id)}>{m.name}</Link>: no {m.missing.join(" or ")}
              </li>
            ))}
            {p.missing > p.missing_people.length ? (
              <li>and {(p.missing - p.missing_people.length).toLocaleString("en-NG")} more</li>
            ) : null}
          </ul>
          <p className="m-0 text-sm text-fg-muted">
            Add it on their page and look again, or send to the others now.
          </p>
        </div>
      ) : null}

      {p.no_login > 0 ? (
        <details className="rounded-xl border border-line px-4 py-3" data-testid="letter-no-login">
          <summary className="cursor-pointer text-[15px] font-medium">
            {people(p.no_login)} {p.no_login === 1 ? "has" : "have"} no app sign-in, so{" "}
            {p.kind === "sign" ? "can't sign" : "can't read it"} in the app
          </summary>
          <p className="m-0 mt-2 text-sm text-fg-muted">
            Invite them to the app, or print the letter from its page and add the signed scan.
          </p>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-sm">
            {p.no_login_people.map((m) => (
              <li key={m.worker_id}>
                <Link href={personHref(m.worker_id)}>{m.name}</Link>
              </li>
            ))}
            {p.no_login > p.no_login_people.length ? (
              <li>and {(p.no_login - p.no_login_people.length).toLocaleString("en-NG")} more</li>
            ) : null}
          </ul>
        </details>
      ) : null}

      {example ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-sm text-fg-muted">
            What {example.name} {p.kind === "sign" ? "signs" : "reads"}
            {example.missing.length > 0 ? `, with ${example.missing.join(" and ")} missing` : ""}:
          </p>
          <article
            className="max-w-2xl rounded-xl border border-line px-4 py-4"
            data-testid="letter-example"
          >
            <p className="m-0 text-sm font-semibold">{example.company_name}</p>
            {example.company_address ? (
              <p className="m-0 text-xs text-fg-muted">{example.company_address}</p>
            ) : null}
            <h3 className="m-0 mt-4 font-display text-lg font-bold">{p.name}</h3>
            <LetterText body={example.body} className="mt-3" />
            <p className="m-0 mt-5 text-sm text-fg-muted">
              {p.kind === "sign" ? "Signed for the company by" : "Sent for the company by"}{" "}
              {p.signer_name}, {p.signer_role}
            </p>
          </article>
        </div>
      ) : null}

      {figures.length > 0 ? (
        <p
          className="m-0 max-w-2xl rounded-xl border border-foreground px-4 py-3 text-sm"
          data-testid="letter-figures"
        >
          Check the {figures.length === 1 ? "amount" : "amounts"} {figures.join(", ")}:{" "}
          {example?.pay
            ? `${example.name}'s pay rate is ${example.pay}.`
            : `${example?.name} has no pay rate.`}
        </p>
      ) : null}
      {p.contains_pay ? (
        <p className="m-0 max-w-2xl text-sm text-fg-muted">
          A letter never changes pay. If this one agrees something new, change the pay rate on the
          person&apos;s page as well.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {p.send > 0 ? (
          <Button
            type="button"
            className="h-11 rounded-lg px-5"
            disabled={pending}
            onClick={() => onSend(p.missing > 0)}
          >
            {pending
              ? "Sending…"
              : p.missing > 0
                ? `Send to the other ${p.send.toLocaleString("en-NG")}`
                : p.kind === "sign"
                  ? `Sign for the company and send to ${people(p.send)}`
                  : `Send to ${people(p.send)}`}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          disabled={pending}
          onClick={onBack}
        >
          Change something
        </Button>
      </div>
    </section>
  );
}

function Ticks({
  legend,
  hint,
  options,
  values,
  onChange,
}: {
  legend: string;
  hint?: string;
  options: readonly Option[];
  values: readonly string[];
  onChange: (values: string[]) => void;
}) {
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[13px] font-medium">{legend}</legend>
      <div className="grid max-h-72 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-x-4 overflow-y-auto">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]"
          >
            <input
              type="checkbox"
              data-kept
              checked={values.includes(o.value)}
              onChange={(e) =>
                onChange(
                  e.target.checked ? [...values, o.value] : values.filter((v) => v !== o.value),
                )
              }
              className="size-[18px] shrink-0 accent-foreground"
            />
            {o.label}
          </label>
        ))}
      </div>
      {hint ? <p className="m-0 mt-1 text-xs text-fg-muted">{hint}</p> : null}
    </fieldset>
  );
}

/** Find people by name, staff ID or department, and tick them. */
function PeoplePicker({
  everyone,
  departments,
  groups,
  picked,
  onChange,
}: {
  everyone: readonly LetterPerson[];
  departments: readonly Option[];
  groups: readonly Group[];
  picked: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
}) {
  const [text, setText] = useState("");
  const [department, setDepartment] = useState("");
  const [group, setGroup] = useState("");
  const found = useMemo(() => {
    const members = group ? new Set(groups.find((g) => g.value === group)?.members) : null;
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    return everyone.filter(
      (p) =>
        (!members || members.has(p.id)) &&
        (!department || p.departmentId === department) &&
        words.every((w) => `${p.name} ${p.staffId}`.toLowerCase().includes(w)),
    );
  }, [everyone, text, department, group, groups]);
  // Those already ticked stay in sight, first.
  const shown = [
    ...found.filter((p) => picked.has(p.id)),
    ...found.filter((p) => !picked.has(p.id)),
  ].slice(0, SHOWN);
  const set = (ids: readonly string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    onChange(next);
  };
  const more = found.filter((p) => !picked.has(p.id)).map((p) => p.id);
  const fits = picked.size + more.length <= MAX_LETTER_PEOPLE;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[13px] font-medium">
        People · {picked.size.toLocaleString("en-NG")} chosen
      </legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
        <Field
          label="Name or staff ID"
          name="find"
          value={text}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
        />
        <SelectField
          label="Department"
          name="department"
          value={department}
          onChange={(e) => setDepartment(e.target.value)}
          placeholder="Any department"
          options={departments}
        />
        {groups.length > 0 ? (
          <SelectField
            label="Saved group"
            name="savedGroup"
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            placeholder="Any group"
            options={groups}
          />
        ) : null}
      </div>
      <div className="max-h-80 overflow-y-auto rounded-xl border border-line px-4 py-1">
        {shown.length === 0 ? (
          <p className="m-0 py-3 text-sm text-fg-muted">Nobody matches.</p>
        ) : (
          shown.map((p) => (
            <label
              key={p.id}
              className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]"
            >
              <input
                type="checkbox"
                data-kept
                checked={picked.has(p.id)}
                disabled={!picked.has(p.id) && picked.size >= MAX_LETTER_PEOPLE}
                onChange={(e) => set([p.id], e.target.checked)}
                className="size-[18px] shrink-0 accent-foreground"
              />
              <span className="min-w-0">
                {p.name} <span className="text-sm text-fg-muted">{p.staffId}</span>
              </span>
            </label>
          ))
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
        {found.length > shown.length ? (
          <span>
            Showing {shown.length} of {found.length.toLocaleString("en-NG")}.
          </span>
        ) : null}
        {more.length > 1 && fits ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-lg"
            onClick={() => set(more, true)}
          >
            Choose all {found.length.toLocaleString("en-NG")}
          </Button>
        ) : null}
        {more.length > 1 && !fits ? (
          <span>At most {MAX_LETTER_PEOPLE} people at a time.</span>
        ) : null}
        {picked.size > 0 ? (
          <Button
            type="button"
            variant="ghost"
            className="h-11 rounded-lg"
            onClick={() => onChange(new Set())}
          >
            Choose nobody
          </Button>
        ) : null}
      </div>
    </fieldset>
  );
}
