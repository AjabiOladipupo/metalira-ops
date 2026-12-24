import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Field, SelectField } from "@/components/form";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { hasAnyPack, hasOnlyPacks } from "@/lib/access";
import {
  CHECKLISTS_PAGE_SIZE,
  CHECKLIST_KEEPERS,
  CHECKLIST_KINDS,
  CHECKLIST_KIND_LABELS,
  CHECKLIST_LISTS,
  CHECKLIST_LIST_LABELS,
  endedWords,
  neverShown,
  nothingLeft,
  type ChecklistListId,
  type ChecklistRow,
} from "@/lib/checklists";
import { formatDate } from "@/lib/dates";
import { pageWindow, parsePage } from "@/lib/pagination";
import { personHref } from "@/lib/person-tabs";
import { loadChecklistsPage } from "@/server/people/checklists-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";

export const metadata: Metadata = { title: "Joining and leaving" };

const PATH = "/app/people/checklists";
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

const NONE: Record<ChecklistListId, string> = {
  late: "Nothing is late.",
  mine: "Nothing here is yours to do.",
  open: "Nobody has anything left to do that you can see.",
  done: "No open list is finished yet.",
  ended: "No list has closed yet.",
};

/**
 * People > Joining and leaving (slice 2.3): whose list has something left, whose is late, and what is mine.
 * Somebody without the whole company sees their team, or the tasks given to them; the database leaves out
 * the rest.
 */
async function Checklists({
  searchParams,
}: {
  searchParams: PageProps<typeof PATH>["searchParams"];
}) {
  const [query, ctx] = await Promise.all([searchParams, peoplePageContext()]);
  const list = CHECKLIST_LISTS.find((l) => l === first(query.list)) ?? "open";
  const kind = CHECKLIST_KINDS.find((k) => k === first(query.kind)) ?? null;
  const q = first(query.q).slice(0, 80);
  const page = parsePage(first(query.page));
  const keeper = hasAnyPack(ctx.access, CHECKLIST_KEEPERS);
  const shown = await loadChecklistsPage(ctx.supabase, ctx.organisationId, list, { kind, q, page });
  const hrefFor = (over: Partial<Record<"list" | "page" | "kind" | "q", string>>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ list, kind: kind ?? "", q, ...over })) if (v) p.set(k, v);
    return `${PATH}?${p}`;
  };
  const none = nothingLeft(ctx.access);
  const nothing = shown.counts.open + shown.counts.done === 0 && list !== "ended" && !q && !kind;
  return (
    <>
      <PageHeader
        back={
          hasOnlyPacks(ctx.access, ["line_manager"])
            ? { href: "/app/team", label: "My team" }
            : { href: "/app/people", label: "People" }
        }
        eyebrow="People"
        title="Joining and leaving"
        description="What is left to do for each person. Nothing here holds up work, pay or final pay."
        actions={
          keeper ? (
            <Button asChild variant="outline">
              <Link href="/app/settings/checklists">Change the lists</Link>
            </Button>
          ) : undefined
        }
      />
      <nav aria-label="Which lists" className="flex flex-wrap gap-2">
        {CHECKLIST_LISTS.map((l) => (
          <Button
            key={l}
            asChild
            variant={l === list ? "default" : "outline"}
            className="h-11 rounded-lg"
          >
            <Link href={hrefFor({ list: l })} aria-current={l === list ? "page" : undefined}>
              {l === "done" ? none : CHECKLIST_LIST_LABELS[l]}
              {l !== "ended" && list !== "ended" ? (
                <span className="tabular-nums">{shown.counts[l].toLocaleString("en-NG")}</span>
              ) : null}
            </Link>
          </Button>
        ))}
      </nav>
      {nothing ? null : (
        <form
          method="get"
          action={PATH}
          aria-label="Filter lists"
          className="flex flex-wrap items-end gap-3"
        >
          <input type="hidden" name="list" value={list} />
          <Field label="Name or staff ID" name="q" defaultValue={q} maxLength={80} />
          <SelectField
            label="Joining or leaving"
            name="kind"
            defaultValue={kind ?? ""}
            placeholder="Both"
            options={CHECKLIST_KINDS.map((k) => ({ value: k, label: CHECKLIST_KIND_LABELS[k] }))}
            className="min-w-[160px]"
          />
          <Button type="submit" variant="outline" className="h-11 rounded-lg">
            Show
          </Button>
          {q || kind ? (
            <Button asChild variant="ghost" className="h-11 rounded-lg">
              <Link href={hrefFor({ q: "", kind: "" })}>Clear</Link>
            </Button>
          ) : null}
        </form>
      )}
      {shown.rows.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={
            nothing
              ? "No lists yet. One starts by itself when you add somebody who is just starting, or when somebody leaves."
              : list === "open" && neverShown(ctx.access) === null
                ? "Nobody has anything left to do."
                : NONE[list]
          }
          action={
            nothing && keeper ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/settings/checklists">See what is on the lists</Link>
              </Button>
            ) : undefined
          }
          noAction="Nothing is waiting in this list."
        />
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="checklists">
            {shown.rows.map((r) => (
              <Row key={r.id} row={r} none={none} />
            ))}
          </ul>
          <Pagination
            pages={pageWindow(shown.total, page, CHECKLISTS_PAGE_SIZE as 50)}
            label="Pages of lists"
            hrefFor={(n) => hrefFor({ page: String(n) })}
          />
        </>
      )}
      {neverShown(ctx.access) ? (
        <p className="m-0 max-w-2xl text-xs text-fg-muted">{neverShown(ctx.access)}</p>
      ) : null}
    </>
  );
}

function Row({ row, none }: { row: ChecklistRow; none: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3">
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          href={personHref(row.worker_id, "checklists")}
          className="text-[15px] font-semibold break-words text-foreground"
        >
          {row.person}
        </Link>
        <span className="text-sm break-words text-fg-muted">
          {row.staff_id} · {CHECKLIST_KIND_LABELS[row.kind]} {formatDate(row.counts_from)}
          {row.name === CHECKLIST_KIND_LABELS[row.kind] ? "" : ` · ${row.name}`}
        </span>
        {row.status === "open" ? (
          <Status tone={row.late > 0 ? "action" : row.left > 0 ? "pending" : "done"}>
            {row.left === 0 ? none : `${row.left} left${row.late > 0 ? `, ${row.late} late` : ""}`}
          </Status>
        ) : (
          <Status tone="partial">
            {row.ended_why ? endedWords[row.ended_why] : "Closed"}
            {row.left > 0 ? `, ${row.left} left undone` : ""}
          </Status>
        )}
      </div>
      {row.status === "open" && row.next ? (
        <span className="flex min-w-0 flex-col gap-0.5 text-sm sm:items-end">
          <span className="break-words">Next: {row.next}</span>
          {row.next_due ? (
            <span className="text-fg-muted">due {formatDate(row.next_due)}</span>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/checklists">) {
  return (
    <RouteGate href={PATH}>
      <Checklists searchParams={searchParams} />
    </RouteGate>
  );
}
