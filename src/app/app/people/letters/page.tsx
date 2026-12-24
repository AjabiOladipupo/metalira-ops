import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { SelectField } from "@/components/form";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import {
  LETTERS_PAGE_SIZE,
  LETTER_KEEPERS,
  LETTER_LISTS,
  LETTER_LIST_LABELS,
  canRemindNow,
  letterStatusLabel,
  type LetterList,
  type LetterRow,
  type LetterStatus,
} from "@/lib/letters";
import { OFFERS_PATH } from "@/lib/offers";
import { pageWindow, parsePage } from "@/lib/pagination";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadLetterProgress, loadLetterSends, loadLetters } from "@/server/people/letters-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { RemindButton, StopSendForm } from "./_components/letter-forms";

export const metadata: Metadata = { title: "Letters" };

const PATH = "/app/people/letters";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
const day = (at: string) => formatDate(lagosToday(new Date(at)));
const people = (n: number) => `${n.toLocaleString("en-NG")} ${n === 1 ? "person" : "people"}`;

const NONE: Record<LetterList, string> = {
  waiting: "Nobody has a letter waiting.",
  late: "Nothing is past its date.",
  declined: "Nobody has said they don't agree.",
  answered: "Nothing signed or read yet.",
  all: "No letters sent yet.",
};

const TONE: Record<LetterStatus, "done" | "pending" | "partial" | "action"> = {
  sent: "pending",
  signed: "done",
  confirmed: "done",
  paper: "done",
  declined: "action",
  replaced: "partial",
  withdrawn: "partial",
  cancelled: "partial",
};

/**
 * People > Letters (slice 2.2a): who has signed or read what, who is late, who doesn't agree, and what still
 * goes to people who join. Admins and ops managers see only letters that aren't private; the database
 * leaves the rest out, and one's own but for an owner.
 */
async function Letters({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/letters">["searchParams"];
}) {
  const [query, ctx] = await Promise.all([searchParams, peoplePageContext()]);
  const list = LETTER_LISTS.find((l) => l === first(query.list)) ?? "waiting";
  const letter = UUID.test(first(query.letter)) ? first(query.letter) : "";
  const page = parsePage(first(query.page));
  const keeper = hasAnyPack(ctx.access, LETTER_KEEPERS);
  const [shown, progress, sends, parts] = await Promise.all([
    loadLetters(ctx.supabase, ctx.organisationId, list, { templateId: letter || null, page }),
    loadLetterProgress(ctx.supabase, ctx.organisationId),
    loadLetterSends(ctx.supabase, ctx.organisationId),
    getStaffParts(ctx.organisationId),
  ]);
  const hrefFor = (over: Partial<Record<"list" | "page" | "letter", string>>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ list, letter, ...over })) if (v) p.set(k, v);
    return `${PATH}?${p}`;
  };
  const going = sends.filter((s) => s.new_joiners && !s.stopped);
  const paused = going.filter((s) => s.paused);
  // Told three days ago or more, so they can be reminded now.
  const remindable = shown.rows.filter((r) => r.status === "sent" && canRemindNow(r));

  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title="Letters"
        description="Contracts people sign, and policies they read."
        actions={
          <>
            {keeper ? (
              <>
                <Button asChild variant="outline">
                  <Link href={OFFERS_PATH}>Job offers</Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/app/settings/letter-templates">Letter templates</Link>
                </Button>
              </>
            ) : null}
            <Button asChild>
              <Link href={`${PATH}/send`}>Send a letter</Link>
            </Button>
          </>
        }
      />
      {shown.counts.unfiled > 0 && !parts.documents ? (
        <p className="m-0 rounded-xl border border-line px-4 py-3 text-sm" data-testid="unfiled">
          {shown.counts.unfiled.toLocaleString("en-NG")} signed{" "}
          {shown.counts.unfiled === 1 ? "copy waits" : "copies wait"} here because Documents is off.
          Turn it on in <Link href="/app/settings/app">App and features</Link>, and they go on each
          person&apos;s file within a day.
        </p>
      ) : null}
      {paused.length > 0 ? (
        <p
          className="m-0 rounded-xl border border-foreground px-4 py-3 text-sm"
          data-testid="paused"
        >
          {paused.length === 1
            ? `“${paused[0]!.name}” no longer goes to people who join`
            : `${paused.length} policies no longer go to people who join`}
          : whoever sent {paused.length === 1 ? "it" : "them"} has left or changed role. Send{" "}
          {paused.length === 1 ? "it" : "each"} again in your own name.{" "}
          <Link href="#groups">See which</Link>
        </p>
      ) : null}
      <nav aria-label="Which letters" className="flex flex-wrap gap-2">
        {LETTER_LISTS.map((l) => (
          <Button
            key={l}
            asChild
            variant={l === list ? "default" : "outline"}
            className="h-11 rounded-lg"
          >
            <Link href={hrefFor({ list: l })} aria-current={l === list ? "page" : undefined}>
              {LETTER_LIST_LABELS[l]}
              <span className="tabular-nums">{shown.counts[l].toLocaleString("en-NG")}</span>
            </Link>
          </Button>
        ))}
      </nav>
      {progress.length > 1 || letter ? (
        <form
          method="get"
          action={PATH}
          aria-label="Filter letters"
          className="flex flex-wrap items-end gap-3"
        >
          <input type="hidden" name="list" value={list} />
          <SelectField
            label="Letter"
            name="letter"
            defaultValue={letter}
            placeholder="Any letter"
            options={progress.map((p) => ({ value: p.template_id, label: p.name }))}
            className="min-w-[220px]"
          />
          <Button type="submit" variant="outline" className="h-11 rounded-lg">
            Show
          </Button>
          {letter ? (
            <Button asChild variant="ghost" className="h-11 rounded-lg">
              <Link href={hrefFor({ letter: "" })}>Clear</Link>
            </Button>
          ) : null}
        </form>
      ) : null}

      {shown.rows.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={shown.counts.all === 0 && !letter ? NONE.all : NONE[list]}
          action={
            shown.counts.all === 0 && !letter ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href={`${PATH}/send`}>Send the first one</Link>
              </Button>
            ) : undefined
          }
          noAction="Nothing is waiting in this list."
        />
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="letters-list">
            {shown.rows.map((r) => (
              <Row key={r.id} row={r} />
            ))}
          </ul>
          <Pagination
            pages={pageWindow(shown.total, page, LETTERS_PAGE_SIZE as 50)}
            label="Letters pages"
            hrefFor={(n) => hrefFor({ page: String(n) })}
            sizePicker={
              remindable.length > 1 ? (
                <RemindButton
                  letterIds={remindable.map((r) => r.id)}
                  label={`Remind the ${remindable.length} on this page`}
                />
              ) : undefined
            }
          />
        </>
      )}

      {progress.length > 0 ? (
        <section
          aria-labelledby="by-letter"
          className="flex flex-col gap-3 border-t border-line pt-6"
        >
          <h2 id="by-letter" className="m-0 type-h3">
            How far each letter has got
          </h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="letters-progress">
            {progress.map((p) => (
              <li
                key={p.template_id}
                className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 rounded-xl border border-line px-4 py-3"
              >
                <Link
                  href={`${PATH}?list=all&letter=${p.template_id}`}
                  className="text-[15px] font-semibold text-foreground"
                >
                  {p.name}
                </Link>
                <span className="text-sm text-fg-muted tabular-nums">
                  {p.answered.toLocaleString("en-NG")} of {p.sent.toLocaleString("en-NG")}{" "}
                  {p.kind === "sign" ? "signed" : "read"} · {p.waiting.toLocaleString("en-NG")}{" "}
                  waiting
                  {p.declined > 0 ? ` · ${people(p.declined)} not agreeing` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {sends.length > 0 ? (
        <section aria-labelledby="groups" className="flex flex-col gap-3 border-t border-line pt-6">
          <h2 id="groups" className="m-0 scroll-mt-24 type-h3">
            Sent to a group
          </h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="letter-sends">
            {sends.map((s) => (
              <li
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3"
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-[15px] font-semibold break-words">{s.name}</span>
                  <span className="text-sm text-fg-muted">
                    {people(s.people)}, {formatDateTime(s.sent_at)}, by {s.signer_name}
                  </span>
                  {s.new_joiners && !s.stopped ? (
                    <Status tone={s.paused ? "action" : "done"}>
                      {s.paused
                        ? "Stopped going to people who join: its sender has left or changed role"
                        : "Goes to people who join, on their first day"}
                    </Status>
                  ) : null}
                </span>
                <span className="flex flex-wrap items-start gap-2">
                  {s.paused ? (
                    <Button asChild variant="outline" className="h-11 rounded-lg">
                      <Link href={`${PATH}/send?letter=${s.template_id}`}>Send it again</Link>
                    </Button>
                  ) : null}
                  <StopSendForm
                    policySendId={s.id}
                    name={s.name}
                    joiners={s.new_joiners && !s.stopped}
                  />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function Row({ row }: { row: LetterRow }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3">
      <div className="flex min-w-0 flex-col gap-1">
        <Link href={`${PATH}/${row.id}`} className="text-[15px] font-semibold text-foreground">
          {row.person}
        </Link>
        <span className="text-sm break-words">
          {row.name}
          {row.staff_id ? <span className="text-fg-muted"> · {row.staff_id}</span> : null}
        </span>
        <Status tone={row.late ? "action" : TONE[row.status]}>
          {letterStatusLabel(row.status, row.kind)}
          {row.late && row.due_on ? `, due ${formatDate(row.due_on)}` : ""}
        </Status>
        <span className="text-xs text-fg-muted">
          {row.answered_at
            ? `${day(row.answered_at)}, sent ${day(row.sent_at)}`
            : `Sent ${day(row.sent_at)}`}
          {row.status === "sent" && row.reminded_at ? ` · reminded ${day(row.reminded_at)}` : ""}
          {row.status === "sent" && !row.can_sign_in ? " · no app sign-in, so on paper only" : ""}
        </span>
      </div>
      {row.status === "sent" && row.can_sign_in && canRemindNow(row) ? (
        <RemindButton letterIds={[row.id]} name={`${row.person} of ${row.name}`} />
      ) : null}
    </li>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/letters">) {
  return (
    <RouteGate href={PATH}>
      <Letters searchParams={searchParams} />
    </RouteGate>
  );
}
